# Contributing

A Leyyo monorepo (the leyyo `mon` rules). Its packages live in `workspaces/<folder>` and share one
version; the root `workspaces` field lists them in build order. The developer tools (bump, commit,
publish, banner, generate) come from the global leyyo CLI (`npm i -g @leyyo/cli-runner`); nothing
a CI runs needs it.

## Dependencies

- `@leyyo/core` comes from the registry; it is a peer dependency of every package, and a dev
  dependency for its own tests.
- Inside this repository packages resolve to their source through the `@leyyo/legacy-mono`
  condition (tsconfig `customConditions`, Vitest `resolve.conditions`), in builds to `dist/`.
  Every Leyyo monorepo has its own condition, so packages of another one resolve to their `dist/`.

## Code

English, JSDoc on every export, `.ts` extensions in relative imports, `import type`, full
strictness, no `any`, standard TC39 decorators, `@leyyo/core` imported first. FQNs come from each
package's `src/leyyo/namespace.ts` (`FQN.of('X')`, prefix `leyyo.legacy`), made with `leyyo g fqn leyyo.legacy -w base`.

- Legacy systems are data sources (the leyyo `dsr` rule): a driver `Legacy{Driver}` extends
  `LegacyBase`, its setup `LegacySetup` (`.configure(...)`, `.native(...)`, `.attach()`); its config
  `Legacy{Driver}Config` (`LEGACY_{DRIVER}_*`) is on demand. A driver reads its options when it
  opens, never in its constructor, and runs every public operation through `run(op, ...)` (open
  check, error mapping, metrics). `op` is a fixed word, never a path, a command or a filter.
- `@leyyo/legacy-sftp` builds on `@leyyo/legacy-ssh` (`dsr.5.7`: its own config, no fallback).
- The library of a driver is installed by that driver only and re-exported only from its `/sdk`
  entry (`ssh2`, `basicFtp`, `ldapts`, `soap`, `imapflow`), never from its main entry: the driver
  loads it when its connection opens (`LegacyLibrary` of the base, `await import(...)`), and its
  sources import only its types (`import type`).
- A connection opens on its first operation (`static direction` `outbound`, `connections.start`,
  `dsr.3.8`) unless it is eager (`eager: true`, `LEGACY_<DRIVER>_EAGER`, `LEGACY_EAGER`); `run(op,
...)` and `ping()` open it (`ensureNative`). The memory doubles are eager by default
  (`static defaultEager = true`). A test that needs the connection open at start configures
  `eager: true`.
- The base sends the hooks of `legacies.hook(...)` (`docs/hooks.md` of leyyo/common-mono):
  `connect()` calls `sourceHookTool.opened` after a successful open and `close()` calls
  `sourceHookTool.closed`, with the settings and the `.native(...)` the base keeps; drivers only
  forward a connection's own hooks (below). The hook set is `legacyHooks` in `src/hooks.ts`, not exported;
  `legacies.$testReset()` forgets the hooks too.
- A connection's own hooks: `.hook(...)` of `LegacySetup` collects them into a `HookSet` made for the
  connection, which the factory gets as its fourth argument and the driver passes on to
  `LegacyBase`'s constructor after the library (`undefined` without one), as it passes `.native(...)`.
  The base gives it as `own` to `sourceHookTool.opened` and `closed`; `legacies.hook(...)` takes
  `HookAddOptions` (`override`). A new driver forwards `hooks` the same way. `LegacySsh` takes
  them before its `tech`, so `LegacySftp` passes them on. A `LegacySftp` that bucket-sftp shares
  keeps the hooks of its own setup.
- Every package registers itself with `packageGuard` in `src/leyyo/guard.ts`, the first import of its
  `index.ts`. Error texts and literal texts live in `src/assets/i18n/en.json`; a test checks them.

## Tests

- Vitest; tests live in each package's `test/` folder as `*.test.ts`, named by their id
  (`[legacy-t12] ...`, numbers from `commands/next-id.cjs` of leyyo/common-mono).
- `describe`/`test` are imported from `vitest` (never `it`); assertions use `node:assert`
  (`import { strict as assert } from 'node:assert'`), and `testMatch` of `@leyyo/core/testing`
  where it has no form (`same`, `like`, `error`, `anyOf`, `text`, `someOf`). Never Vitest's
  `expect`; ESLint asks for `test` and for an assertion in every test.
- Test runs are quiet: test workers write nothing to stdout (`vitest.setup.ts`).
- Each test file runs in a temp folder of its own (`leyyo-test-legacy-mono-XXXXXX`, made by
  `vitestKit.useTempRoot` of `@leyyo/test` in `vitest.setup.ts`, set as `TMPDIR`), removed with everything
  in it when the file ends. A run cut short (Ctrl-C, a crashed worker) leaves its folder behind; the
  next run removes the folders of this repository nothing changed for a day. Nothing else of the
  machine's temp folder is touched.
- The shared helpers come from `@leyyo/core/testing` (`testTool`: config sources, `codeOf`,
  `rejectionOf`, `settle`, a recording transport, `envOf` for the keys of a server suite) and
  `@leyyo/test` (`guardSuite` for every `guard.test.ts`, `dataSourceContractSuite` for the
  contract of the area in `workspaces/base/test/contract.test.ts`, `testKit.tempFolder` for the
  folder of the fake SSH server); they are dev dependencies of the root. The contract runs through
  the fake driver of the base (`test/fake.ts`); the pool's `$testReset` also forgets the health checks the host registered.
- Every driver package ships a memory double under its `/testing` export (`prv.6.8`, `prv.6.10`):
  `Legacy{Driver}Memory extends Legacy{Driver}`, with its own setup class, opens no socket
  (`open`, `shut` and `check` overridden), runs every public operation through `run(op, ...)`
  with the driver's op names and covers a documented subset, refusing the rest with a
  `DeveloperError` (`leyyo.legacy.{driver}.memory-unsupported`). The file transfer doubles keep
  their files in `LegacyFilesMemory` of `@leyyo/legacy/testing`. A new public operation of a
  driver gets its memory form in the same change.
- Each driver has tests without a server (setup, config, error mapping) and an in-process server
  where its library has one (ssh2's `Server` for SSH and SFTP, `soap.listen` for SOAP). The suites
  against a real server run when the driver's own keys are set (`dsr.7.1`) and are skipped
  otherwise; the values are in the "Env" blocks of the leyyo catalog (`test-containers/README.md` of leyyo/docker-compose; start a container with `docker compose -f ~/projects/leyyo/docker-compose/test-containers/compose.yaml --profile <name> up -d`):
  | Keys                                                                  | Local container   |
  | --------------------------------------------------------------------- | ----------------- |
  | `LEGACY_SSH_HOST`, `_PORT`, `_USER`, `_PASSWORD`, `_HOST_FINGERPRINT` | `ly-openssh`      |
  | `LEGACY_SFTP_*` (the same, with `_ROOT`)                              | `ly-openssh`      |
  | `LEGACY_FTP_HOST`, `_PORT`, `_USER`, `_PASSWORD`, `_ROOT`             | `ly-ftp`          |
  | `LEGACY_LDAP_URL`, `_BIND_DN`, `_PASSWORD`, `_BASE_DN`                | `ly-ldap` (lldap) |
  | `LEGACY_IMAP_HOST`, `_PORT`, `_SECURE`, `_USER`, `_PASSWORD`          | `ly-greenmail`    |
  | none: SOAP runs only on its in-process server                         | none              |
- A suite gated on a server's keys names what it runs against with `vitestKit.useRealRun(...)` of
  `@leyyo/test`. A full run with the server keys and `LEYYO_REAL_RUNS=1`
  (`LEYYO_REAL_RUNS=1 npm test`) records it in `docs/real-runs.json`; never record with a filter
  (`-t`, one file), and never write a line by hand.

## Before committing

`npm run check` must pass. Packages version on their own: every commit raises the version of each
package it changes and leaves the others as they are. Stage the files (`git add`), then
`leyyo commit "<message>"` raises the build number of the changed packages when needed
(`leyyo bump minor -w <workspace>` and the like for a bigger step). The pre-commit hook
(`leyyo guard`) refuses a commit that leaves a changed package at its version in `HEAD` or moves the
version of a package that did not change.
