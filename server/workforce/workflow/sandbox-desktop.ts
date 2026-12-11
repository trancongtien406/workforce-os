// A sandbox desktop that answers upstream's Cua Driver tool protocol (list_apps, list_windows, get_window_state, click,
// set_value, type_text, press_key, launch_app). It stands in for a real computer in tests and demos; nothing it returns is
// evidence of a live integration.
import type { CallOutcome, ComputerCaller } from "../../saved-steps/resolve.ts";

export interface SandboxElement { role: string; label: string; value?: string; parent?: string; id: string; onClick?: (desk: SandboxDesktop) => void }
export interface SandboxWindow { id: number; title: string; elements: SandboxElement[] }
export interface SandboxApp { pid: number; name: string; bundleId: string; running: boolean; windows: SandboxWindow[] }

export class SandboxDesktop implements ComputerCaller {
  apps: SandboxApp[] = [];
  calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  private snapshot = 0;
  private failures = new Map<string, number>();
  /** Called after a tool acts; a test uses it to simulate the process dying mid-run (it never resolves). */
  hang: ((tool: string, args: Record<string, unknown>) => boolean) | null = null;

  failNext(tool: string, times = 1): void { this.failures.set(tool, times); }

  element(label: string): SandboxElement | undefined {
    for (const app of this.apps) for (const window of app.windows) for (const element of window.elements) if (element.label === label) return element;
    return undefined;
  }

  private findWindow(pid: unknown, windowId: unknown): SandboxWindow | undefined {
    return this.apps.find((app) => app.pid === pid)?.windows.find((window) => window.id === windowId);
  }

  private byToken(token: unknown): { window: SandboxWindow; element: SandboxElement } | undefined {
    if (typeof token !== "string") return undefined;
    const [, id] = token.split("|");
    for (const app of this.apps) for (const window of app.windows) {
      const element = window.elements.find((candidate) => candidate.id === id);
      if (element) return { window, element };
    }
    return undefined;
  }

  async call(tool: string, args: Record<string, unknown>): Promise<CallOutcome> {
    this.calls.push({ tool, args });
    const failing = this.failures.get(tool) ?? 0;
    if (failing > 0) { this.failures.set(tool, failing - 1); return { ok: false, error: `${tool} failed (sandbox fault)` }; }
    const result = this.answer(tool, args);
    if (result.ok && this.hang?.(tool, args)) return new Promise<CallOutcome>(() => {});
    return result;
  }

  private answer(tool: string, args: Record<string, unknown>): CallOutcome {
    const ok = (structured: Record<string, unknown> = {}): CallOutcome => ({ ok: true, structured });
    switch (tool) {
      case "list_apps": return ok({ apps: this.apps.map((app) => ({ pid: app.pid, name: app.name, bundle_id: app.bundleId, running: app.running })) });
      case "list_windows": return ok({ windows: this.apps.filter((app) => app.pid === args.pid).flatMap((app) => app.windows.map((window) => ({ window_id: window.id, pid: app.pid, title: window.title, app_name: app.name }))) });
      case "get_window_state": {
        const window = this.findWindow(args.pid, args.window_id);
        if (!window) return { ok: false, error: "no such window" };
        this.snapshot += 1;
        const index = new Map(window.elements.map((element, i) => [element.id, i + 1]));
        const elements = [
          { element_index: 0, element_token: `${this.snapshot}|root`, role: "AXWindow", label: window.title, depth: 0 },
          ...window.elements.map((element, i) => ({
            element_index: i + 1, element_token: `${this.snapshot}|${element.id}`, role: element.role, label: element.label,
            parent_index: element.parent ? index.get(element.parent) ?? 0 : 0, depth: element.parent ? 2 : 1, ...(element.value !== undefined ? { value: element.value } : {}),
          })),
        ];
        return ok({ pid: args.pid, window_id: args.window_id, window_title: window.title, elements, elements_complete: true, element_count: elements.length, returned_element_count: elements.length });
      }
      case "click": case "double_click": {
        const found = this.byToken(args.element_token);
        if (!found) return { ok: false, error: "stale element token" };
        found.element.onClick?.(this);
        return ok();
      }
      case "set_value": case "type_text": {
        const found = this.byToken(args.element_token);
        if (!found) return { ok: false, error: "stale element token" };
        found.element.value = String(args.value ?? args.text ?? "");
        return ok();
      }
      case "press_key": case "hotkey": case "launch_app": case "bring_to_front": case "scroll": return ok();
      default: return { ok: false, error: `unknown tool ${tool}` };
    }
  }
}

/** A small hotel management app: search rooms by date and guests, then book one. Booking is the side effect tests count. */
export function sandboxPms(): SandboxDesktop & { bookings: string[] } {
  const desk = new SandboxDesktop() as SandboxDesktop & { bookings: string[] };
  desk.bookings = [];
  const rooms: Record<string, string> = { "2026-12-20": "101, 203", "2026-12-24": "305" };
  desk.apps = [{
    pid: 501, name: "Mẫu PMS", bundleId: "vn.sandbox.pms", running: true,
    windows: [{
      id: 11, title: "Sơ đồ phòng",
      elements: [
        { id: "form", role: "AXGroup", label: "Tìm phòng" },
        { id: "date", role: "AXTextField", label: "Ngày đến", value: "", parent: "form" },
        { id: "guests", role: "AXTextField", label: "Số khách", value: "", parent: "form" },
        { id: "search", role: "AXButton", label: "Tìm", parent: "form", onClick: (d) => {
          const date = d.element("Ngày đến")?.value ?? "";
          const result = d.element("Phòng trống");
          if (result) result.value = rooms[date] ?? "không còn phòng";
        } },
        { id: "result", role: "AXStaticText", label: "Phòng trống", value: "" },
        { id: "book", role: "AXButton", label: "Đặt phòng", onClick: (d) => {
          desk.bookings.push(`${d.element("Ngày đến")?.value}/${d.element("Số khách")?.value}`);
          const status = d.element("Trạng thái");
          if (status) status.value = `Đã đặt ${desk.bookings.length}`;
        } },
        { id: "cancel", role: "AXButton", label: "Hủy đặt", onClick: () => { desk.bookings.pop(); } },
        { id: "status", role: "AXStaticText", label: "Trạng thái", value: "" },
      ],
    }],
  }];
  return desk;
}
