# Email awareness source (`server/workforce/watchers/imap.ts`)

An IMAP watcher for the Awareness Engine.
- **Auth**: `LOGIN` (an app password) or `AUTHENTICATE XOAUTH2` (Gmail/Google Workspace, Microsoft 365 style). The
  `auth()` callback resolves credentials at each poll (from the vault). They are never stored, logged or sent anywhere
  but the IMAP server.
- **Read-only**: `EXAMINE` (not SELECT), `BODY.PEEK[HEADER.FIELDS (FROM SUBJECT MESSAGE-ID DATE)]`. It never marks mail
  read and never fetches bodies.
- **Cursor and dedup**: `email_seen` stores (UIDVALIDITY, last UID) per mailbox. The first poll starts from now
  (optional `backfill`). A UIDVALIDITY change restarts from now instead of replaying the mailbox. The signal key is the
  Message-ID, so the Awareness Engine's `awareness_seen` dedupes repeats from any path.
- **Safety**: TLS is required except to loopback. Subjects and senders are untrusted (`payload.untrusted`), and
  injection-looking subjects set `injectionSuspected`. "gấp/khẩn/urgent/asap" sets high priority, and the subject thread
  feeds debouncing.

Status: **Integration Tested** against a local IMAP fixture server (`imap.test.ts`). **Requires Credentials** for a
live mailbox (an app password or an OAuth token from the vault). It hasn't been run against Gmail or another real server.
