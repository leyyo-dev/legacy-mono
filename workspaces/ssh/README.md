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

                  ░██
                  ░██
 ░███████░███████ ░████████
░██     ░██       ░██    ░██
 ░███████░███████ ░██    ░██
       ░██     ░██░██    ░██
 ░███████░███████ ░██    ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 legacy
🟩 ssh
🟩 exec
🟩 remote-command

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/legacy-ssh

The SSH driver of the Leyyo legacy base: commands on a remote server over SSH, on
[ssh2](https://github.com/mscdex/ssh2). One SSH connection per instance stays open from bootstrap
to shutdown, every command runs on a channel of its own, and a dropped connection is made again by
the next operation. ssh2 comes with the package (`import { ssh2 } from '@leyyo/legacy-ssh'`);
applications never install it themselves.

## Setup

```ts
import { LEGACY_SSH_CONFIG, LegacySsh } from '@leyyo/legacy-ssh';

LegacySsh.create().configure(LEGACY_SSH_CONFIG).attach(); // LEGACY_SSH_*
LegacySsh.create('batch') // LEGACY_SSH_BATCH_* with the config, or the options:
  .configure({ host: 'batch.local', user: 'deploy', privateKey, hostFingerprint: 'SHA256:...' })
  .native({ keepaliveInterval: 30_000 })
  .attach();
```

`.configure(...)` takes `host` (required), `port` (`22`), `user` (required), `password`,
`privateKey` (the key's text), `passphrase`, `hostFingerprint` and the options every legacy
connection has (`connectTimeoutMs`, `timeoutMs`). With a password, keyboard-interactive logins are
answered with it too.

`hostFingerprint` is the SHA-256 fingerprint of the server's host key, as `ssh-keygen -l` prints it
(`ssh-keyscan -p 22 host | ssh-keygen -lf -`). A server with another key is refused with
`LegacyAuthenticationError`. Without it the host is not verified: the connection opens, and a
warning with the fingerprint seen is logged once.

`.native(...)` takes ssh2's `ConnectConfig` without what the options set (`host`, `port`,
`username`, `password`, `privateKey`, `passphrase`, `hostVerifier`, `hostHash`, `readyTimeout`):
algorithms, keepalive, an agent, `debug`. The options win over it, with a warning.

## Operations

```ts
const ssh = legacies.get(LegacySsh); // or @InjectLegacy()
const { stdout, stderr, code, signal } = await ssh.exec('ls -1', {
  cwd: '/var/data',
  env: { LANG: 'C' },
  stdin: 'input',
  timeoutMs: 10_000,
});
```

- `exec(command, { cwd?, env?, stdin?, timeoutMs? })` runs a command through the user's shell and
  waits for it to end: `{ stdout, stderr, code, signal? }`, the output as UTF-8 text. A non-zero
  exit code is a result, never an error; `code` is `null` and `signal` is set (`SIGTERM`) when a
  signal ended it. `cwd` and `env` are set with a POSIX shell's `cd` and `export` before the
  command; a `cwd` that does not exist ends it with code `1`. `stdin` is text, bytes or a stream; a
  command without it reads an empty input. A command longer than its timeout (`timeoutMs` of the
  call, else of the connection) fails with `LegacyUnavailableError` and its channel is closed.
- `ping()` (the health check) runs `true` on the server.
- `native` is ssh2's `Client`, for what the driver does not offer (port forwarding, a shell).

Errors: a refused login or a key ssh2 cannot read, and a host key other than `hostFingerprint`, are
`LegacyAuthenticationError`; a refused, reset or timed-out connection, an unknown host and a lost
connection `LegacyUnavailableError`; a channel refused for a lack of resources (`MaxSessions`)
`LegacyQuotaError`; anything else `LegacySystemError`.

`LegacySshCommonConfig` holds the fields of the config, for the drivers over SSH
(`@leyyo/legacy-sftp`) that extend it under their own prefix.

<!-- lists:start -->

## Environment variables

| Key                             | Type                 | Default    | Secret | Aliases |
| ------------------------------- | -------------------- | ---------- | ------ | ------- |
| `LEGACY_SSH_HOST`               | text                 | (required) |        |         |
| `LEGACY_SSH_PORT`               | integer              | `22`       |        |         |
| `LEGACY_SSH_USER`               | text                 | (required) |        |         |
| `LEGACY_SSH_PASSWORD`           | text \| undefined    | (optional) | secret |         |
| `LEGACY_SSH_PRIVATE_KEY`        | text \| undefined    | (optional) | secret |         |
| `LEGACY_SSH_PASSPHRASE`         | text \| undefined    | (optional) | secret |         |
| `LEGACY_SSH_HOST_FINGERPRINT`   | text \| undefined    | (optional) |        |         |
| `LEGACY_SSH_CONNECT_TIMEOUT_MS` | integer \| undefined | (optional) |        |         |
| `LEGACY_SSH_TIMEOUT_MS`         | integer \| undefined | (optional) |        |         |

Read only when an instance is configured with the config of the driver (on demand); an instance
named other than `main` reads the same keys with its name after the prefix (`LEGACY_SSH_BATCH_HOST`). ssh2 reads
no environment variable, so there are no aliases.

## Errors of the package

The package defines no error classes; it uses those of `@leyyo/legacy`.

## Developer error codes

- `leyyo.legacy.ssh.invalid-env`: an environment variable of `exec` whose name is not letters, digits and `_`.

## Literals

The package defines no literals.

<!-- lists:end -->
