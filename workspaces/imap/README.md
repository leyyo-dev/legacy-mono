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

░██░█████████████  ░██████  ░████████
░██░██   ░██   ░██      ░██ ░██    ░██
░██░██   ░██   ░██ ░███████ ░██    ░██
░██░██   ░██   ░██░██   ░██ ░███   ░██
░██░██   ░██   ░██ ░█████░██░██░█████
                            ░██
                            ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 legacy
🟩 imap
🟩 mail
🟩 mailbox
🟩 experimental
🟩 node-only

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental, no stability promise yet.

Runtime: Node.js only (imapflow).

# @leyyo/legacy-imap

The IMAP driver of the Leyyo legacy base: a mailbox (Exchange, Microsoft 365, Gmail, Dovecot, any
IMAP4rev1 server) on [imapflow](https://imapflow.com). One IMAP connection per instance; after the
server dropped it, the next operation opens a new one (imapflow cannot connect a client twice), and
`native` gives the new client from then on. Messages are named by their UID.

```ts
import { LEGACY_IMAP_CONFIG, LegacyImap } from '@leyyo/legacy-imap';

LegacyImap.configure(LEGACY_IMAP_CONFIG); // LEGACY_IMAP_*
LegacyImap.create('billing')
  .configure({ host: 'outlook.office365.com', user: 'billing@example.com', accessToken })
  .native({ tls: { ca: [corporateCa] } })
  .attach();
```

`.configure(...)` takes `host` and `user` (required), `port` (`993` with `secure`, `143` without
it), `secure` (TLS from the start, the default; with `false` the connection must upgrade with
STARTTLS before it logs in), `insecure` (the exception from the transport policy, `{ reason }`;
see below), `password` or `accessToken` (OAuth2, XOAUTH2; it wins over the
password), `connectTimeoutMs` (90 seconds, imapflow's, when missing), `timeoutMs` (how long the
server may stay silent; 5 minutes, imapflow's, when missing), `lockTimeoutMs` (how long an
operation waits for the mailbox lock another one holds; 30 seconds when missing, then
`LegacyTimeoutError`, the connection stays) and `downloadIdleTimeoutMs` (how long a stream of
`download` may go unread; 60 seconds when missing). `0` turns a limit off.
`.native(...)` takes imapflow's options without `host`, `port`, `secure`, `auth`,
`connectionTimeout` and `socketTimeout`: `tls`, `doSTARTTLS` (`false` allows a cleartext login on
a local test server, off loopback only with `insecure`), `servername`, `proxy`, IDLE, the limits of a response, and a `logger`
(imapflow logs nothing without one).

## TLS: the transport policy

The connection is reported to the transport policy of `@leyyo/core` (`transportPolicy`, kind
`imap`, `host:port`, common-1660) when it opens: IMAPS, or the STARTTLS the driver requires
without `secure`, with the server's certificate verified, goes anywhere (RFC 8314); the defaults
do not change. **Behaviour change (2026-12-03):** off loopback, `.native({ doSTARTTLS: false })`
without `secure` (a cleartext login) or `.native({ tls: { rejectUnauthorized: false } })` now fails
the open with `leyyo.core.transport.refused`, in every environment; on loopback (`localhost`,
`127.0.0.1`, `::1`: a local test server) nothing changes. Fix: give the server's CA,
`.native({ tls: { ca } })`; or, when something else protects the path, an exception with its
reason, `insecure: { reason }` or `LEGACY_IMAP_INSECURE_REASON`; a host of the trusted network of
the deployment (`TRANSPORT_TRUSTED_HOSTS`) needs none. The reason is required in `staging` and
`production`; every exception is warned about once and listed in the health output
(`transport-exceptions`).

## Operations

| Method                                   | What it does                                                                  |
| ---------------------------------------- | ----------------------------------------------------------------------------- |
| `mailboxes()`                            | the mailboxes of the account                                                  |
| `search(mailbox, query)`                 | the UIDs that match imapflow's search object (`{ seen: false, from, since }`) |
| `fetch(mailbox, uids, query?)`           | the messages, with `source`, `envelope`, `flags` (and `size`, `headers`, ...) |
| `download(mailbox, uid, part?)`          | the raw message or one decoded part as a stream                               |
| `markSeen(mailbox, uids)` / `markUnseen` | adds or removes `\Seen`                                                       |
| `move(mailbox, uids, target)`            | moves messages; gives their new UIDs when the server tells them               |
| `delete(mailbox, uids)`                  | deletes messages for good (`\Deleted` and EXPUNGE)                            |
| `append(mailbox, raw, flags?)`           | adds a raw message; gives its UID when the server tells it                    |

Every operation on a mailbox holds imapflow's lock of the connection, so they run one after the
other. `download` keeps the lock until imapflow has handed over the whole message or its stream
ends, fails or is destroyed: always read the stream to its end or destroy it. A stream left
unread for `downloadIdleTimeoutMs` is destroyed with `LegacyTimeoutError`, which frees the
mailbox for the next operation.

Errors: a failed login is `LegacyAuthenticationError`, a missing mailbox (`NONEXISTENT`,
`TRYCREATE`), message or part `LegacyNotFoundError`, `OVERQUOTA` and `LIMIT` `LegacyQuotaError`,
`ALREADYEXISTS` and `INUSE` `LegacyConflictError`, a `BAD` answer or a request imapflow refuses
`LegacyRequestError`, an `UNAVAILABLE` answer to a command `LegacyTimeoutError` and imapflow's
throttling (`ETHROTTLE`) `LegacyQuotaError` (429; the connection stays up in both cases), a lost,
refused or slow connection `LegacyUnavailableError`. A reconnect that ends after `close()` is closed
at once and never kept (legacy-t81). imapflow reports a refused STORE, MOVE or EXPUNGE only in its
log; each of `markSeen`, `markUnseen`, `move` and `delete` takes the error logged for its own
command (or the connection's), never one of an operation running next to it (`append`, `mailboxes`),
and fails with `LegacySystemError` when none was logged (legacy-t85).

## Testing without a server

`@leyyo/legacy-imap/testing` has `LegacyImapMemory`, a mailbox server in memory. It is a
`LegacyImap`, so code that takes the connection from `legacies` or `@InjectLegacy` gets it in a
test; no socket is opened.

```ts
import { LegacyImapMemory } from '@leyyo/legacy-imap/testing';

const memory = LegacyImapMemory.create('billing')
  .configure({ host: 'memory', user: 'test' })
  .attach();
memory.deliver('INBOX', rawMessage, ['\\Seen']); // as a mail server would; gives the UID
// ... run the code under test ...
memory.messages('Archive'); // what a mailbox holds now
```

It starts with `INBOX`; `deliver` makes a missing mailbox. `search` understands `all`, `seen`,
`flagged`, `answered`, `deleted`, `draft`, `uid`, `from`, `to`, `cc`, `subject`, `body`, `text`,
`larger` and `smaller`; `fetch` fills `source`, `envelope` (from the headers), `flags`, `size`,
`internalDate` and `headers`; `download` gives the raw message only. Anything else is a
`DeveloperError` (`leyyo.legacy.imap.memory-unsupported`); a missing mailbox or message is
`LegacyNotFoundError`, as with a server.

<!-- lists:start -->

## Environment variables

| Key                                    | Type                 | Default    | Secret | Aliases |
| -------------------------------------- | -------------------- | ---------- | ------ | ------- |
| `LEGACY_IMAP_HOST`                     | text                 | (required) |        |         |
| `LEGACY_IMAP_PORT`                     | integer \| undefined | (optional) |        |         |
| `LEGACY_IMAP_SECURE`                   | boolean \| undefined | (optional) |        |         |
| `LEGACY_IMAP_INSECURE_REASON`          | text \| undefined    | (optional) |        |         |
| `LEGACY_IMAP_USER`                     | text                 | (required) |        |         |
| `LEGACY_IMAP_PASSWORD`                 | text \| undefined    | (optional) | secret |         |
| `LEGACY_IMAP_ACCESS_TOKEN`             | text \| undefined    | (optional) | secret |         |
| `LEGACY_IMAP_CONNECT_TIMEOUT_MS`       | integer \| undefined | (optional) |        |         |
| `LEGACY_IMAP_TIMEOUT_MS`               | integer \| undefined | (optional) |        |         |
| `LEGACY_IMAP_LOCK_TIMEOUT_MS`          | integer \| undefined | (optional) |        |         |
| `LEGACY_IMAP_DOWNLOAD_IDLE_TIMEOUT_MS` | integer \| undefined | (optional) |        |         |
| `LEGACY_IMAP_EAGER`                    | boolean \| undefined | (optional) |        |         |

Read only when an instance is configured with the config of the driver (on demand); an instance
named other than `main` reads the same keys with its name after the prefix
(`LEGACY_IMAP_BILLING_HOST`).

## Errors

The package defines no error classes; it throws those of `@leyyo/legacy`.

## Developer error codes

The codes of the `DeveloperError`s the package throws: a mistake in the code or its setup, never a runtime failure.

| Code                                    | Message                                                |
| --------------------------------------- | ------------------------------------------------------ |
| `leyyo.legacy.imap.memory-unsupported`  | The IMAP memory does not cover \<…> of \<op>           |
| `leyyo.legacy.imap.missing-credentials` | An IMAP connection needs a password or an access token |

## Literals

The package defines no literals.

<!-- lists:end -->
