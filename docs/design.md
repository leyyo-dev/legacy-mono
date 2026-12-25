# Design

Connections to the legacy systems an enterprise application still talks to (file servers,
shells, directories, SOAP services, mailboxes, Windows shares), in the same shape as the other
leyyo data-source repos (`dsr`): a named connection set up with `.configure(...)`, opened and
closed by the lifecycle, in a pool and in DI, with a health check, metrics and mapped errors.
Decided 2026-11-08.

## Packages

| Folder            | Package              | Class        | Library     | What it does                                   |
| ----------------- | -------------------- | ------------ | ----------- | ---------------------------------------------- |
| `workspaces/base` | `@leyyo/legacy`      | `LegacyBase` | none        | the lifecycle, pool, setup, errors, file types |
| `workspaces/ssh`  | `@leyyo/legacy-ssh`  | `LegacySsh`  | `ssh2`      | commands on a remote shell                     |
| `workspaces/sftp` | `@leyyo/legacy-sftp` | `LegacySftp` | `ssh2`      | files over SFTP, on the SSH driver             |
| `workspaces/ftp`  | `@leyyo/legacy-ftp`  | `LegacyFtp`  | `basic-ftp` | files over FTP and FTPS                        |
| `workspaces/ldap` | `@leyyo/legacy-ldap` | `LegacyLdap` | `ldapts`    | search, authenticate, change entries           |
| `workspaces/soap` | `@leyyo/legacy-soap` | `LegacySoap` | `soap`      | calls of a WSDL's operations                   |
| `workspaces/imap` | `@leyyo/legacy-imap` | `LegacyImap` | `imapflow`  | read and move the messages of a mailbox        |

## The base

- `LegacyBase<N, O, C>` has no operations of its own beyond `connect`, `close` and `ping`: the
  systems have nothing in common to put there. A driver runs each of its operations through
  `run(op, native => ...)`, which checks that the connection is open, maps the library's errors
  and measures the operation (`legacy_operations_total{connection, op, result}`,
  `legacy_operation_duration_seconds{connection, op}`; `op` is a fixed word of the driver, never
  a path, a command or a filter).
- The options every driver shares are `connectTimeoutMs` and `timeoutMs`.
- Errors: `LegacyUnavailableError`, `LegacyAuthenticationError`, `LegacyTimeoutError`,
  `LegacyNotFoundError`, `LegacyConflictError`, `LegacyQuotaError`, `LegacyRequestError` (the
  system refused the request: a wrong command, filter or argument, a client SOAP fault) and
  `LegacySystemError`.
- Only `LegacyUnavailableError` (the system cannot be reached, the connection broke) marks an
  optional connection down (2026-11-14). A refused right is `LegacyAuthenticationError` (500, a
  setup problem), a per-operation timeout or a refusal for now `LegacyTimeoutError` (504), a busy
  or throttled answer `LegacyQuotaError` (429, decision 7); `measure` reports only the package's own errors, never one that came
  from the caller (a stream).
- The file transfer drivers (SFTP, FTP) implement one interface, `LegacyFiles` (`list`,
  `stat`, `exists`, `read`, `readStream`, `write`, `rename`, `remove`, `mkdir`, `rmdir`), with
  `LegacyFileEntry` and the literal `LegacyFileType`, so code moves between them. Paths are POSIX
  paths relative to the connection's `root`, which the driver never creates.
- Every driver has a memory double under its `/testing` entry (`prv.6.8`, `prv.6.11`):
  `LegacySshMemory`, `LegacySftpMemory`, `LegacyFtpMemory`, `LegacyLdapMemory`, `LegacySoapMemory`,
  `LegacyImapMemory`, and `LegacyFilesMemory` of the base for code that takes `LegacyFiles`. The
  systems share nothing one fake could stand in for, so each double covers its own driver; the
  drivers' own tests also run an in-process server where the library has one.

## Decisions

1. **One repo for the legacy systems** (2026-11-08), named by what they are to the platform, not
   by protocol; names follow `dsr.2.2` (`LegacySftp`, `LEGACY_SFTP_*`).
2. **SFTP builds on SSH** (`dsr.5.7`): `LegacySftp extends LegacySsh`, one `ssh2` library, its own
   config and keys with no fallback.
3. **`@leyyo/bucket-sftp` will build on `@leyyo/legacy-sftp`** (bucket-mono, on hold): the bucket
   layout of `@leyyo/bucket-fs` over this package's connection (`dsr.5`: its config falls back to
   `LEGACY_SFTP_*`, and an attached `LegacySftp` with the same parameters is shared).
4. **No SMB** (2026-11-08): not needed, and not planned. A Windows share, should one come up, is
   mounted by the platform and used through `@leyyo/bucket-fs`.
5. **Literals:** `LegacyFileType` (base), `LegacyFtpSecurity`, `LegacyLdapScope`,
   `LegacySoapSecurity`, `LegacySoapPasswordType`.
6. **Hooks** (2026-11-08, `docs/hooks.md` of leyyo/common-mono). `legacies.hook(...)` takes a hook
   of the area (`opened`, `closed`) or a transport (`legacy.opened`, `legacy.closed`); the base
   sends `opened` after a successful `connect()` and `closed` from `close()`, through
   `sourceHookTool` of `@leyyo/core`, so every driver has them. Secrets of the driver's config go
   out as HMAC digests; nothing is built without a hook; a hook never fails the work.
7. **Throttling is a 429** (the user, 2026-11-15). A busy or throttled answer of a legacy system
   is `LegacyQuotaError`, a `TooManyRequestsError` (429), in every leyyo package; never a 504 and
   never a 503: a SOAP service's HTTP 429, LDAP's busy (51), imapflow's `ETHROTTLE`. A timeout
   stays `LegacyTimeoutError` (504), and so do the temporary refusals of one command (FTP 450 and
   451). Neither marks a connection down. Also decided then:
   - FTP: basic-ftp's idle timeout of a socket (`Timeout (control socket)`, `Timeout (data
socket)`) fails that operation only (`LegacyTimeoutError`); basic-ftp closes the client and
     the next operation connects again. Only while connecting or logging in does a timeout mean
     the server cannot be reached (`LegacyUnavailableError`). 421 and a dropped or refused
     connection stay the only ones that mark the connection down.
   - LDAP: unavailable (52: the server is shutting down or a subsystem it needs is offline) marks
     the connection down (`LegacyUnavailableError`). insufficientAccessRights (50) stays
     `LegacyAuthenticationError`: the package has no class of its own for a right refused on one
     entry (no `ForbiddenError` subclass), and the rights are those of the bind DN, a setup
     matter.
8. **Timeouts never wait forever** (the user, 2026-11-15). Every wait on a legacy system has a
   default: a generous ceiling that only stops waiting forever on a system that went silent,
   never one that cuts normal work short. Each is an option and a config key with its unit in the
   name, a tuning field (not sealed), and `0` turns it off. The defaults:
   | Driver    | Default                                                                                                                                                                                                                                             |
   | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | SSH, SFTP | `connectTimeoutMs` 20 s (ssh2's), `timeoutMs` 5 min (a command, a file operation or transfer, the health check), `keepaliveIntervalMs` 15 s with `keepaliveCountMax` 3; `close()` destroys the socket of a server that has not closed it within 5 s |
   | FTP       | `timeoutMs` 30 s of silence (basic-ftp's)                                                                                                                                                                                                           |
   | LDAP      | `connectTimeoutMs` 10 s, `timeoutMs` 30 s per request                                                                                                                                                                                               |
   | SOAP      | `timeoutMs` 60 s; `connectTimeoutMs` (the WSDL, the health check) is `timeoutMs` when missing                                                                                                                                                       |
   | IMAP      | `connectTimeoutMs` 90 s and `timeoutMs` 5 min (imapflow's), `lockTimeoutMs` 30 s, `downloadIdleTimeoutMs` 60 s                                                                                                                                      |
   - The temporary file of a failed write (FTP `.part`, SFTP `.tmp`) that could not be removed
     then, because the connection was gone or did not answer, is kept by path (at most 100) and
     removed after the next connect; one the server refuses is logged and given up, those kept at
     `close()` are logged.
   - SFTP: ssh2 sends nothing for a request on a closed channel and never answers it, so every
     call stops (`LegacyUnavailableError`) when its channel closes.
9. **The transport policy of `@leyyo/core`** (common-1660, 2026-12-03). Every driver reports its
   connection to `transportPolicy.check` when it opens (on its first operation, or at start when
   it is eager), after its defaults and `.native(...)`: off loopback it needs verified TLS unless
   the connection has `insecure: { reason }` (`LEGACY_<DRIVER>_INSECURE_REASON`) or its host is in
   the trusted network (`TRANSPORT_TRUSTED_HOSTS`). No driver reads the environment for it.
   | Driver    | Kind          | Reported as                                                                                                                                                                                                                                       | Default                                              |
   | --------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
   | SSH, SFTP | `ssh`, `sftp` | `verified` with `hostFingerprint`, `unverified` with `isHostKeyUnchecked`                                                                                                                                                                         | `hostFingerprint` required                           |
   | FTP       | `ftp`         | `none` for `security: 'none'`; FTPS `verified`, `unverified` with `secureOptions.rejectUnauthorized: false` of `.native(...)`                                                                                                                     | `explicit` off loopback, `none` on loopback          |
   | LDAP      | `ldap`        | `ldaps://` or StartTLS `verified` (`unverified` with `tlsOptions.rejectUnauthorized: false`); `ldap://` without StartTLS `none`                                                                                                                   | StartTLS on `ldap://` off loopback, none on loopback |
   | IMAP      | `imap`        | IMAPS or the required STARTTLS `verified` (`unverified` with `tls.rejectUnauthorized: false`); `.native({ doSTARTTLS: false })` without `secure` `none`                                                                                           | `secure` (IMAPS)                                     |
   | SOAP      | `soap`        | each `http(s)` address it opens (the WSDL, the endpoint or else every port's address in the WSDL): `http://` `none`, `https://` `verified` (`unverified` with an `httpsAgent` of `rejectUnauthorized: false`); a local WSDL file is no connection | the addresses as given                               |
   - SSH: the host key check is SSH's server authentication, so an unchecked key is `unverified`
     TLS to the policy. It replaces the earlier rule that allowed `isHostKeyUnchecked` only with
     `IS_LOCAL` or `DEPLOY_ENV=development` (`leyyo.legacy.ssh.host-key-unchecked` is gone): now a
     loopback server takes it in every environment, and a remote one needs the exception, in
     development too.
   - An exception lets the plain setting through; it never changes a default (like
     `@leyyo/sql-postgres`): FTP off loopback is still `explicit` without `security: 'none'`, LDAP
     still upgrades without `startTls: false`.
10. **A connection attached after `LegacyHost.connect` ran** (2026-12-23, record-39 of
    leyyo/common-mono; decided by proposal, by the session that works the todo, not by the user yet;
    the same design as `CacheHost` of cache-mono and `SearchHost` of search-mono): the host takes in
    what is attached late, instead of the application declaring `before: [LegacyHost]` on its hook
    (which works, and stays allowed). Before, such a connection was never registered with
    `connections`, had no health check, was never opened when eager, and its first operation failed.
    The pool tells the host of every attach through its own watch, `legacies.$leyyo.watch`
    (`createAttachWatch` of `@leyyo/core` 2.0.269, the floor of the base since; the host watches
    from the moment it took its list until its shutdown hook). The host registers it with
    `connections` in the attach itself, so its first operation opens it whichever hook uses it
    first, and gives it its health check; reading its config and `connections.start` (the open of an
    eager one) run in the background. `LegacyHost.connectLate`, a hook of `ready` and of `verify`
    (after every ready hook), waits for them and throws the first failure, so a wrong config or an
    eager required one that cannot open fails the start with its own error. After `verify` nothing
    waits: the failure is logged as an error (`A legacy connection attached after the start failed`)
    and the operation fails with it; the next one tries again. The shutdown hook closes everything
    attached, late ones included, and ends the watch: one attached after it is not opened
    (legacy-t245 … legacy-t247). Not covered: a host that is itself first loaded inside a hook (a
    plain `import()` with no static import of `@leyyo/legacy` anywhere) has no bootstrap hook in
    that start, so nothing watches. Known limit, kept on purpose: a connection attached while the
    application runs gets no decorated classes.
