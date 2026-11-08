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
| `workspaces/smb`  | `@leyyo/legacy-smb`  | `LegacySmb`  | (see below) | files on a Windows share                       |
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
- Errors: `LegacyUnavailableError`, `LegacyAuthenticationError`, `LegacyNotFoundError`,
  `LegacyConflictError`, `LegacyQuotaError`, `LegacyRequestError` (the system refused the
  request: a wrong command, filter or argument, a client SOAP fault) and `LegacySystemError`.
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
4. **No SMB package** (2026-11-08). No Node SMB2/3 library works against Samba 4: `@marsaud/smb2`,
   `smb2`, `v9u-smb2` and their forks are unmaintained SMB 2.0 clients; `node-smb2` neither
   overwrites nor renames onto an existing file; `smb3-client` (TypeScript, SMB 2.1-3.1.1, the best
   design) fails `readdir` on Samba (its open issues #9/#11). A Windows share is mounted by the
   platform (Kubernetes: the SMB CSI driver `smb.csi.k8s.io`) and used through
   `@leyyo/bucket-fs`. Revisit when `smb3-client` releases its Samba fixes.
5. **Literals:** `LegacyFileType` (base), `LegacyFtpSecurity`, `LegacyLdapScope`,
   `LegacySoapSecurity`, `LegacySoapPasswordType`.
