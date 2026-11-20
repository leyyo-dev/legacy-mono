# Later

- [1][nth] **SMTP** (sending mail) is not a legacy system; it belongs to a mail repo of its own if
  needed.
- [2][acc] **Real servers**: LDAP has run on lldap only (modify refused, a duplicate add answered
  with code 1), not on OpenLDAP or Active Directory, and StartTLS never on a server; IMAP's
  STARTTLS and XOAUTH2 not on a server; FTP's implicit FTPS not on a server; SOAP only on its
  in-process server.
- [3][low] IMAP's own **`NET_CODES`** (`imap/src/imap.ts`) gives way to `network-errors.ts` of
  `@leyyo/core` (audit of 2026-11-15, section 7).

## From the notes (user, 2026-11-17)

- [4][low] ssh: a timed-out exec keeps running on the server (`ssh/src/ssh.ts` near 578 closes the
  channel, sends no `signal('KILL')`); export a quoting helper (`_quote` is private, near 496);
  `base/src/host.ts` near 34 opens with `Promise.all`, so a failed start can leave connects running
  (audit 3, 3.3, 4.3, 1.8).

## Docs out of date (user, 2026-11-17)

Found while writing `docs/use-cases.md`; the code is right, the docs follow it.

- [5][mid] `docs/design.md` says "There is no memory implementation" (every driver has a memory
  double) and shows only `create(name).configure(...).attach()` (static `configure` / `named` exist,
  and `.attach()` is optional).

## Flaky tests (user, 2026-11-20)

- [6][mid] Make sftp test `[3.2.9]` (a write on a server that went silent times out) stable: it
  fails about 1 run in 3 (2 of 5 on 2026-11-20) at `workspaces/sftp/test/sftp.test.ts` near 375,
  where the write's rejection is not a `LegacyTimeoutError`; the `timeoutMs: 300` and
  `keepaliveIntervalMs: 100` race with `dead.freeze()`. Find what it rejects with instead.
