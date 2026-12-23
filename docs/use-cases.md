# Use cases

The reasons behind features, written down when they were decided, so the examples, the tutorials
and the getting-started guide (Phase 6 of `common-mono/docs/todo.md`) can tell the story behind
each API. One section per feature: the situation, what NestJS does, what Leyyo offers, what it
brings and why it is shaped this way.

## Legacy systems as first-class connections (2026-11-08)

**Situation.** An enterprise service still picks up bank files from an SFTP server, runs a batch
script over SSH, checks users against Active Directory, calls a government SOAP service and reads
invoices from an IMAP mailbox. Each library opens, reconnects, times out and fails in its own way,
and none of them shows up in health checks or metrics.

**In NestJS.** There is no official module. Community packages cover some systems (`nest-sftp`,
`nestjs-soap`), each with its own module and its own model; LDAP, SSH and IMAP are usually wired
by hand around `ldapts`, `ssh2` or `imapflow`.

**What Leyyo offers.** `@leyyo/legacy` and six drivers (`-ssh`, `-sftp`, `-ftp`, `-ldap`,
`-soap`, `-imap`), set up and injected like every Leyyo data source: a named connection, opened
on its first operation (at bootstrap when it is eager) and closed at shutdown, in the pool
`legacies` and in DI.

```ts
LegacySftp.create('inbox').configure(LEGACY_SFTP_CONFIG).attach(); // LEGACY_SFTP_INBOX_*
LegacyLdap.configure(LEGACY_LDAP_CONFIG); // `main`, LEGACY_LDAP_*

class BankImportService {
  @InjectLegacy(LegacySftp, 'inbox')
  accessor inbox!: LegacySftp;
}
```

**What it brings.**

- Old systems get what new ones have: a health check, the metrics
  `legacy_operations_total` and `legacy_operation_duration_seconds`, hooks on open and close,
  config from the environment.
- A dropped connection is made again by the next operation.
- A connection attached later than the start of `LegacyHost` (inside a bootstrap or a ready hook of
  the application, or while it runs) joins the same way, nothing to declare: its config is checked,
  its first operation opens it, an eager one opens at once, and it closes at shutdown (2026-12-23).
- One team convention for six protocols.

**Why it is shaped this way.** The base has no operations beyond `connect`, `close` and `ping`:
the systems have nothing in common to put there. A driver runs each operation through `run(op,
...)`, which checks the connection, maps the errors and measures it with a fixed operation word,
never a path, a command or a filter.

**legacy-u7**

## One file interface for SFTP and FTP (2026-11-08)

**Situation.** A partner moves its file drop from FTPS to SFTP. The import code was written
against `basic-ftp` and has to be rewritten for `ssh2`.

**In NestJS.** Two community or hand-written wrappers with different method names and different
ideas of a file entry.

**What Leyyo offers.** Both drivers implement `LegacyFiles`: `list`, `stat`, `exists`, `read`,
`readStream`, `write`, `rename`, `remove`, `mkdir`, `rmdir`, with the same `LegacyFileEntry`.
Paths are POSIX paths relative to the connection's `root`.

```ts
for (const entry of await files.list('incoming')) {
  const body = await files.read(`incoming/${entry.name}`);
  await files.write(`archive/${entry.name}`, body, { canOverwrite: false });
  await files.remove(`incoming/${entry.name}`);
}
```

**What it brings.**

- Moving between FTP and SFTP is a change of setup, not of code.
- `write` uploads into a temporary name (`.part`, `.tmp`) and renames it into place, so a reader
  never sees half a file; a temporary file that could not be removed is cleaned after the next
  connect.
- `canOverwrite: false` turns an existing file into a `LegacyConflictError` instead of a silent
  replace.

**legacy-u8**

## SSH with a pinned host key (2026-11-08)

**Situation.** A service runs a script on a batch server over SSH. Most examples set the client
to accept any host key, so anyone on the network path could pose as the server.

**In NestJS.** `ssh2` or `node-ssh` by hand; checking the host key is left to the developer.

**What Leyyo offers.** `LegacySsh` requires `hostFingerprint`, the SHA-256 fingerprint
`ssh-keygen -l` prints; without it the connection does not open
(`leyyo.legacy.ssh.missing-host-fingerprint`). `isHostKeyUnchecked` takes any key on a loopback
server only; a remote one needs an exception of the transport policy of `@leyyo/core`,
`insecure: { reason }` (`LEGACY_SSH_INSECURE_REASON`), listed in the health output. `exec` gives the
output and the exit code.

```ts
LegacySsh.create('batch')
  .configure({ host: 'batch.local', user: 'deploy', privateKey, hostFingerprint: 'SHA256:...' })
  .attach();

const { stdout, code } = await ssh.exec('ls -1 /data/out');
```

**What it brings.**

- The safe setting is the only one that works in production.
- Every command runs on a channel of its own and is bounded by `timeoutMs`; keepalives drop a
  silent server.

**legacy-u9**

## LDAP: a service bind and user checks that do not disturb it (2026-11-08)

**Situation.** An application searches the directory as a service account and checks users'
passwords at login. Binding as the user on the shared client loses the service bind.

**In NestJS.** `ldapts` or Passport's LDAP strategy, with the binds managed by hand.

**What Leyyo offers.** `LegacyLdap` binds as `bindDn` when it opens and binds again after the
server dropped it; `authenticate(dn, password)` checks a password on a client of its own and
answers `true` or `false`. `search`, `findOne`, `add`, `modify`, `delete` and `compare` cover the
rest; off loopback an `ldap://` URL is upgraded with StartTLS unless `startTls: false`, which the
transport policy of `@leyyo/core` lets through only with `insecure: { reason }`.

```ts
const user = await ldap.findOne(`(uid=${uid})`, { attributes: ['mail', 'cn'] });
const isValid = user !== undefined && (await ldap.authenticate(user.dn, password));
```

**What it brings.**

- The service connection keeps its bind; a wrong password is an answer, not an error.
- An empty password is refused before it reaches the server, so it never counts as an anonymous
  bind.

**legacy-u10**

## SOAP calls by operation name (2026-11-08)

**Situation.** A service calls a government web service described by a WSDL. Faults, HTTP
statuses and WS-Security have to be handled, and the call has to be testable without the real
service.

**In NestJS.** `nestjs-soap` registers a `soap` client as a provider; the faults and statuses are
the library's.

**What Leyyo offers.** `LegacySoap` reads the WSDL when it opens, lists its `operations()` and
calls one by name with `call(operation, args)`. A client fault is a `LegacyRequestError`, a server
fault a `LegacySystemError`, a status or a network error one of the other classes.

**What it brings.**

- Faults land in the same error classes as every other legacy system.
- `timeoutMs` (60 s) bounds every call, and the WSDL read uses the same limit by default.

**legacy-u11**

## A test double for every driver (2026-11-08)

**Situation.** Tests of an import job need an SFTP server, an LDAP directory or a SOAP service.
Containers for all of them on every laptop are slow, and some systems have no image.

**In NestJS.** Teams mock the client.

**What Leyyo offers.** Every driver ships a memory double in its `/testing` entry point
(`LegacySshMemory`, `LegacySftpMemory`, `LegacySoapMemory`, ...), a subclass of the driver, so
the pool and `@InjectLegacy` give it; the base ships `LegacyFilesMemory`. The test says what each
call answers and reads what was asked.

```ts
const kps = LegacySoapMemory.create().configure({ wsdlUrl: 'memory' }).attach();
kps.answer('TCKimlikNoDogrula', () => ({ TCKimlikNoDogrulaResult: true }));
kps.fault('Sorgula', { code: 'soap:Client', text: 'Invalid TCKN' }); // LegacyRequestError
```

**What it brings.**

- Service tests run with no socket and no container.
- The double maps faults and limits as the driver does, so error paths are tested too.

**legacy-u12**

## Waits that never last forever (2026-11-15)

**Situation.** A legacy server goes silent mid-transfer. Without a limit, the job waits forever and
holds a worker.

**In NestJS.** Each library's default, some of which never time out.

**What Leyyo offers.** Every wait has a generous default that only stops waiting on a silent
system: SSH and SFTP 20 s to connect and 5 minutes per operation, LDAP 10 s and 30 s, SOAP 60 s,
IMAP imapflow's own, FTP 30 s of silence. Each is an option with its unit in the name, and `0`
turns it off.

**What it brings.**

- A silent system fails one operation with `LegacyTimeoutError`; it never hangs the service.
- A busy or throttled answer is a `LegacyQuotaError` (429), never a 503, so it does not mark the
  connection down; only `LegacyUnavailableError` does.

**legacy-u13**

## Systems not yet tried on real servers (todo [2], `acc`)

LDAP has run on lldap only, not on OpenLDAP or Active Directory, and StartTLS never on a server;
IMAP's STARTTLS and XOAUTH2 and FTP's implicit FTPS have not run on a server; SOAP only on its
in-process server. The drivers are built and tested in process; these runs wait for an account
or a server.

**legacy-u14**
