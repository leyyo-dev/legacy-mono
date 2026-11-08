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
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

# @leyyo/legacy

The base of the Leyyo platform's connections to legacy systems: SFTP, SSH, FTP, LDAP, SOAP and
IMAP (`@leyyo/legacy-{driver}`). Every driver gets the same setup, lifecycle, pool, health check,
metrics and errors from here; each has its own operations.

```ts
import { Injectable } from '@leyyo/core';
import { InjectLegacy } from '@leyyo/legacy';
import { LEGACY_SFTP_CONFIG, LegacySftp } from '@leyyo/legacy-sftp';

LegacySftp.create('partner') // `main` without a name
  .configure(LEGACY_SFTP_CONFIG) // LEGACY_SFTP_PARTNER_*, or the options themselves
  .attach(); // opens at bootstrap, closes at shutdown

@Injectable()
class InvoiceImport {
  @InjectLegacy(LegacySftp, 'partner') accessor sftp!: LegacySftp;

  async run(): Promise<void> {
    for (const entry of await this.sftp.list('outbox')) {
      const data = await this.sftp.read(entry.path);
      // ...
      await this.sftp.rename(entry.path, `done/${entry.name}`);
    }
  }
}
```

| Member                                              | What it does                                             |
| --------------------------------------------------- | -------------------------------------------------------- |
| `connect()`, `close()`                              | the lifecycle calls them (`LegacyHost`)                  |
| `ping()`                                            | the health check, the driver's cheapest call             |
| `native`, `mapError(e, op?)`                        | the library's client; its errors turned into the classes |
| `legacies.get(name?)`, `legacies.get(Class, name?)` | the connection of a name, typed by its class             |

The options every driver shares are `connectTimeoutMs` and `timeoutMs`. The file transfer drivers
(SFTP, FTP) implement `LegacyFiles` (`list`, `stat`, `exists`, `read`, `readStream`, `write`,
`rename`, `remove`, `mkdir`, `rmdir`), with paths relative to their `root`.

Errors: `LegacyUnavailableError` and `LegacyAuthenticationError` (503), `LegacyNotFoundError`
(404), `LegacyConflictError` (409), `LegacyQuotaError` (429), `LegacyRequestError` (400) and
`LegacySystemError`; the library's error is the cause.

## Health and metrics

When the application has imported `@leyyo/app-infra`, `LegacyHost` gives every connection a
non-critical health check, `legacy-<name>` (`ping()`), and `legacyMetrics` measures every
operation: `legacy_operations_total{connection, op, result}` and
`legacy_operation_duration_seconds{connection, op}`. `op` is a fixed word of the driver (`exec`,
`list`, `search`, `call`, ...), never a path, a command or a filter; `result` is `ok`,
`not-found`, `conflict` or `error`.
