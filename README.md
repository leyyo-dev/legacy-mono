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

🟩 leyyo
🟩 monorepo

🟦 typescript

🟥 x-monorepo

# @leyyo/legacy-mono

Legacy systems of the Leyyo platform for Node.js: SFTP, SSH, FTP, LDAP, SOAP and IMAP connections for the DI layer

Workspaces (each versions on its own):

- `workspaces/base`: `@leyyo/legacy`, the base: lifecycle, pool, setup, errors, the shared file types.
- `workspaces/ssh`: `@leyyo/legacy-ssh`, commands on a remote shell (`ssh2`).
- `workspaces/sftp`: `@leyyo/legacy-sftp`, files over SFTP, on the SSH driver.
- `workspaces/ftp`: `@leyyo/legacy-ftp`, files over FTP and FTPS (`basic-ftp`).
- `workspaces/ldap`: `@leyyo/legacy-ldap`, search, authenticate and change entries (`ldapts`).
- `workspaces/soap`: `@leyyo/legacy-soap`, calls of a WSDL's operations (`soap`).
- `workspaces/imap`: `@leyyo/legacy-imap`, read and move the messages of a mailbox (`imapflow`).

The design and its decisions are in `docs/design.md`, the later
phases in `docs/todo.md` of leyyo/common-mono.

## Commands

- `npm run check`: types, lint, format, unused code (knip) and tests; it must pass before a commit.
- `npm run fix`: formats and fixes what lint can.
- `leyyo commit "<message>"`, `leyyo publish`: the global leyyo CLI (`npm i -g @leyyo/cli-runner`).
- `leyyo generate <kind> <Name>` (`leyyo g`): new files of the leyyo kinds; `leyyo generate help`.
