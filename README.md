<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
░██
░██
░██ ░███████  ░████████ ░██████  ░███████ ░██    ░██
░██░██    ░██░██    ░██      ░██░██    ░██░██    ░██
░██░█████████░██    ░██ ░███████░██       ░██    ░██
░██░██       ░██   ░███░██   ░██░██    ░██░██   ░███
░██ ░███████  ░█████░██ ░█████░██░███████  ░█████░██
                    ░██                          ░██
              ░███████                     ░███████

░█████████████  ░███████ ░████████  ░███████
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██ ░███████ ░██    ░██ ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

_Connection adapters for legacy systems such as FTP, SFTP, SSH, LDAP, SOAP, and IMAP._

🟩 leyyo
🟩 monorepo

🟦 typescript

🟥 x-monorepo

# @leyyo/legacy-mono

Legacy systems of the Leyyo platform for Node.js: SFTP, SSH, FTP, LDAP, SOAP and IMAP connections for the DI layer

Workspaces (each versions on its own):

| Workspace                                                                  | Package                                                                  | What it is                                                       |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| [base](https://github.com/leyyo-dev/legacy-mono/tree/main/workspaces/base) | [`@leyyo/legacy`](https://www.npmjs.com/package/@leyyo/legacy)           | the base: lifecycle, pool, setup, errors, the shared file types. |
| [ssh](https://github.com/leyyo-dev/legacy-mono/tree/main/workspaces/ssh)   | [`@leyyo/legacy-ssh`](https://www.npmjs.com/package/@leyyo/legacy-ssh)   | commands on a remote shell (`ssh2`).                             |
| [sftp](https://github.com/leyyo-dev/legacy-mono/tree/main/workspaces/sftp) | [`@leyyo/legacy-sftp`](https://www.npmjs.com/package/@leyyo/legacy-sftp) | files over SFTP, on the SSH driver.                              |
| [ftp](https://github.com/leyyo-dev/legacy-mono/tree/main/workspaces/ftp)   | [`@leyyo/legacy-ftp`](https://www.npmjs.com/package/@leyyo/legacy-ftp)   | files over FTP and FTPS (`basic-ftp`).                           |
| [ldap](https://github.com/leyyo-dev/legacy-mono/tree/main/workspaces/ldap) | [`@leyyo/legacy-ldap`](https://www.npmjs.com/package/@leyyo/legacy-ldap) | search, authenticate and change entries (`ldapts`).              |
| [soap](https://github.com/leyyo-dev/legacy-mono/tree/main/workspaces/soap) | [`@leyyo/legacy-soap`](https://www.npmjs.com/package/@leyyo/legacy-soap) | calls of a WSDL's operations (`soap`).                           |
| [imap](https://github.com/leyyo-dev/legacy-mono/tree/main/workspaces/imap) | [`@leyyo/legacy-imap`](https://www.npmjs.com/package/@leyyo/legacy-imap) | read and move the messages of a mailbox (`imapflow`).            |

The design and its decisions are in `docs/design.md`, the later
phases in `docs/todo.md` of leyyo/common-mono.

## Commands

- `npm run check`: types, lint, format, unused code (knip) and tests; it must pass before a commit.
- `npm run fix`: formats and fixes what lint can.
- `leyyo commit "<message>"`, `leyyo publish`: the global leyyo CLI (`npm i -g @leyyo/cli-runner`).
- `leyyo generate <kind> <Name>` (`leyyo g`): new files of the leyyo kinds; `leyyo generate help`.
