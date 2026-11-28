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

🟩 leyyo
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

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

The options every driver shares are `connectTimeoutMs` and `timeoutMs`. Each driver gives them a
default (its README lists them): a generous ceiling that only stops waiting forever on a system
that went silent, never one that cuts normal work short; `0` turns a limit off. The file transfer drivers
(SFTP, FTP) implement `LegacyFiles` (`list`, `stat`, `exists`, `read`, `readStream`, `write`,
`rename`, `remove`, `mkdir`, `rmdir`), with paths relative to their `root`.

A driver extends `LegacyBase`, which holds what drivers share: `isNetworkCode(code)` (Node's
socket codes of a system that cannot be reached, for `errorClassOf`) and `warnOwned(native, keys)`
(a warning for each setting of `.native(...)` the driver sets itself).

A config reference the driver cannot read is a developer error with core's keys, the same in every
area: `leyyo.core.config.no-config` when the setup is built (`.attach()`, or the start for a setup
that is not attached) and the driver has no config, so it takes options only, or its config is not a
`@Config` class (for a name other than `main`); `leyyo.core.config.wrong-config` when the options
are read at start and the reference names another driver's config. Both carry `area` (`legacy`) and
`name` (the connection) in their params; `wrong-config` adds `expected` and `actual`, the two config
classes.

Errors: `LegacyUnavailableError` (503: the system cannot be reached, the connection broke),
`LegacyTimeoutError` (504: one operation timed out, or the system refused it for now),
`LegacyAuthenticationError` (500: refused credentials or rights, a setup problem),
`LegacyNotFoundError` (404), `LegacyConflictError` (409), `LegacyQuotaError` (429: a limit was
reached, or the system was busy or throttled the client),
`LegacyRequestError` (400) and `LegacySystemError`; the library's error is the cause.

## Hooks

`legacies.hook(...)` attaches a hook, so an application that comes later (a registry, a server of
its own) learns which connections the service opens and closes (`docs/hooks.md` of
leyyo/common-mono). It takes a `LegacyHook` (`opened`, `closed`) or a `HookTransport` of
`@leyyo/core`, whose `send` gets the channels `legacy.opened` and `legacy.closed`:

```ts
legacies.hook({ opened: (e) => registry.opened(e), closed: (e) => registry.closed(e) });
legacies.hook(transport, { digestKey: { id: 'k1', secret: hookKey } }); // a HookTransport
```

`opened` (`SourceOpened` of `@leyyo/core`) tells the area, the driver, its class and the name;
whether options or a config were given (with the config's section and where each key came from,
never a value); the resolved options with every `@Secret()` field of the driver's config as an
HMAC-SHA256 digest made with `digestKey` (left out without a key); the fields only code gives, named
in `omitted`; whether `.native(...)` was given (never its values). `closed` (`SourceClosed`) tells
how long the connection was open.

A hook is attached at three levels (section 1.1 of `docs/hooks.md` of leyyo/common-mono):
`sourceHooks.hook(h)` of `@leyyo/core` for every data source of the process, `legacies.hook(h)` for
every legacy connection, and `.hook(h)` of a setup for that connection only. A connection with
hooks of its own sends its events only to them and skips the defaults (every data source, the
area); a default attached with `{ override: true }` takes its events too, and its own hooks are
skipped then. `.hook(...)` is the one setup method that may be called several times; each call
adds a hook:

```ts
LegacySftp.named('reports').configure(LegacySftpConfig).hook(auditHook);
```

A hook runs after the work and is never awaited by it; a failing hook is logged and dropped, so it
never fails `connect` or `close`. Nothing is built while no hook is attached. Only the application
attaches.

## Optional connections

Every connection is required: one that cannot open at bootstrap stops the start. A connection
the application can run without says so where it is defined:

```ts
LegacySftp.named('archive').configure(LegacySftpConfig).optional();
```

When it cannot open, it is logged once as down (`connections` of `@leyyo/core`) and tried again
in the background; its operations fail at once with `LegacyUnavailableError` until it is back,
logged once too. An operation that fails with `LegacyUnavailableError` marks it down the same
way; the other classes fail that call only, and an error that did not come from the system (a
stream or a callback of the caller) never changes the state. Its health check shows
`required: false`, and `usedBy` lists the classes that inject it (`@InjectLegacy`).

## Health and metrics

`LegacyHost` gives every connection a non-critical health check, `legacy-<name>` (`ping()`), in
`healthChecks` of `@leyyo/core`, and `legacyMetrics` measures every operation through
`metricFactory` of `@leyyo/core`; they reach the infra endpoints when the application has imported
`@leyyo/app-infra`, which plugs itself into the core (`@leyyo/legacy` never depends on it): `legacy_operations_total{connection, op, result}` and
`legacy_operation_duration_seconds{connection, op}`. `op` is a fixed word of the driver (`exec`,
`list`, `search`, `call`, ...), never a path, a command or a filter; `result` is `ok`,
`not-found`, `conflict` or `error`. Tests read both from the recorder of `testTool.infra()`
(`@leyyo/core/testing`).

## Testing without a server

`@leyyo/legacy/testing` has `LegacyFilesMemory`, the files of a file transfer server in memory
with the calls of `LegacyFiles` and the path rules of the drivers: a test of code that takes
`LegacyFiles` uses it as it is, and the memory doubles of the drivers keep their files in it.
Every driver package ships its own double under its `/testing` export (`LegacyFtpMemory`,
`LegacySftpMemory`, `LegacySshMemory`, `LegacyImapMemory`, `LegacyLdapMemory`,
`LegacySoapMemory`): a subclass of the driver that opens no socket and covers a documented subset,
refusing the rest with a clear error.

```ts
import { LegacyFilesMemory } from '@leyyo/legacy/testing';

const files = new LegacyFilesMemory();
await files.mkdir('inbox');
await files.write('inbox/a.csv', 'id;name');
```
