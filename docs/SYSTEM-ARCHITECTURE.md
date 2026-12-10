# System architecture

```
 signals (watchers / pushes)           manager (UI / API)
          │                                   │
   Awareness Engine ──► Attention Engine ◄────┘   (dedupe, debounce, rate limit → classify, prioritise, preempt)
                              │ task
                     Cognitive Router (L0..L5)
                              │ route
                       Decision Engine ── Governance (scope, policy, approvals, kill switch) ── Audit (hash chain)
                              │ proceed
              Workflow Executor (L1)  │  model levels (L3/L4: not wired)
                              │
          ComputerDriver ── CuaComputerDriver → upstream Saved Steps resolver → CUA driver (macOS)
                        └─ SandboxDesktop (tests only)
                              │
                 ComputerSessionManager (leases, human takeover via upstream ComputerControl)
```

- **Process**: WorkforceOS runs inside the OpenMausBot server process (Node ≥ 24, `--experimental-strip-types`).
  `server/index.ts` gains one import and one `ROUTES.push(createWorkforceRoutes({ dataDir: DATA_DIR }).routes)`.
- **Storage**: one SQLite file, `DATA_DIR/workforce/workforce.db`, via `node:sqlite` (same as upstream), WAL, foreign
  keys, mode 600, versioned migrations (`server/workforce/migrations.ts`). No extra database, queue or vector store.
- **Layers**: `shared/workforce` (types, templates, schemas) ← `server/workforce` (engines) ← `server/routes/workforce.ts`;
  `src/workforce` (UI) talks only HTTP and imports only `shared/`. The upstream layer check passes.
- **Upstream reuse**: Saved Steps semantic matching (`server/saved-steps/resolve.ts`, `driver-wire.ts`), human control
  (`server/computer-control.ts`), secret redaction (`shared/redact.ts`), route table, Vite/Electron shell, rail.
- **Isolation from upstream**: new code lives in new folders; upstream files changed are listed in UPSTREAM-AUDIT.md.
