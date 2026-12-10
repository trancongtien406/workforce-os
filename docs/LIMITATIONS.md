# Limitations (honest status)

- **No live computer control tested.** The executor ran only against `SandboxDesktop`. `CuaComputerDriver` needs the
  upstream CUA driver on macOS (Requires Hardware).
- **No model calls.** L3/L4 are routing outcomes; no provider is wired into WorkforceOS (Requires Credentials).
- **No per-user sign-in for WorkforceOS roles.** The API requires the app's admin scope and acts as the organization's
  owner. Roles are enforced in the engines and tested, but not mapped to app sessions yet.
- **Single organization per installation** in the API (the engines support many).
- **Awareness watchers**: the engine exists; no concrete watchers (Zalo, email, phone, files) are implemented.
- **Department package install, marketplace, licensing, signing**: Not Implemented.
- **Generic tables** (departments, schedules, KPIs, …) exist in the schema without features on top.
- **UI**: Vietnamese only; no task detail/event timeline view, no workflow or policy editor, no approval history.
- **Recall** is keyword-based, not semantic.
- Token estimates (chars/4) are used only for context budgeting and never reported as usage.
