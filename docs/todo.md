# Later

- **bucket-sftp** in leyyo/bucket-mono on `@leyyo/legacy-sftp` (decision 3 of `design.md`).
- **SMTP** (sending mail) is not a legacy system; it belongs to a mail repo of its own if needed.
- **SMB**: `@leyyo/legacy-smb` on `smb3-client` once a release has its Samba fixes (readdir,
  rename onto an existing file); decision 4 of `design.md`.
- **Real servers**: LDAP has run on lldap only (modify refused, a duplicate add answered with code
  1), not on OpenLDAP or Active Directory, and StartTLS never on a server; IMAP's STARTTLS and
  XOAUTH2 not on a server; FTP's implicit FTPS not on a server; SOAP only on its in-process server.
