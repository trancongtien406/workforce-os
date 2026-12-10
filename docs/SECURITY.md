# Security

- **Secrets never stored**: `scrubForStorage` (upstream `redactSecretsInText` + labelled password/OTP patterns in English
  and Vietnamese + Luhn-checked card numbers) runs on audit detail and task events; memory, workflow definitions and
  packages refuse anything that looks like a secret.
- **Credentials by reference**: `credential_refs` stores a vault reference, never a value. `credentialFor` checks the
  employee and domain allowlist, audits the use, and returns a frozen handle whose `toJSON`/`toString` print
  `[credential:name]`, so it cannot leak into logs, checkpoints or model context. The value is resolved by a
  `VaultResolver` only at fill time.
- **Prompt injection**: content from websites, email, messages, files or tools has origin `untrusted_content`; it can
  never request permission/policy changes or skip approval. `detectInjection` (EN + VI patterns) and `fenceUntrusted`
  (neutralises forged fences) prepare it for any model context.
- **Audit**: append-only hash chain (`prev_hash`, `hash`) over scrubbed detail; `verifyAuditChain` detects edits.
- **Kill switch**: per organization; an operator turns it on, an admin turns it off; while on, every action is denied.
- **Human takeover**: `ComputerSessionManager.takeOver` uses upstream `ComputerControl`; leases are aborted immediately.
- **Database file**: mode 600, folder 700.
- **HTTP**: `/api/workforce` is not listed in upstream `request-auth.ts`, so it requires the `admin` scope.
- **Packages**: declarative only; executable keys/text are refused; integrity is sha256 over canonical JSON; install
  grants nothing.
- No CAPTCHA bypass or anti-bot evasion exists or is planned.
