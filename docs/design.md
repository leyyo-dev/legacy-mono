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
  setup problem), a per-operation timeout or a busy / throttled / unavailable answer
  `LegacyTimeoutError` (504); `measure` reports only the package's own errors, never one that came
  from the caller (a stream).
- The file transfer drivers (SFTP, FTP) implement one interface, `LegacyFiles` (`list`,
  `stat`, `exists`, `read`, `readStream`, `write`, `rename`, `remove`, `mkdir`, `rmdir`), with
  `LegacyFileEntry` and the literal `LegacyFileType`, so code moves between them. Paths are POSIX
  paths relative to the connection's `root`, which the driver never creates.
- There is no memory implementation (`prv.6.8`): the systems share nothing a fake could stand in
  for; each driver's tests run an in-process server where its library has one.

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
