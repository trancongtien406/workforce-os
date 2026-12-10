// A minimal Chrome DevTools Protocol page driver. It talks to a Chrome the owner started and signed in to themselves
// (remote debugging on loopback only). Input goes through the same Input.* events a person's mouse and keyboard
// produce; there is no stealth, fingerprint spoofing, CAPTCHA handling or other anti-bot evasion here.

export interface PageDriver {
  evaluate<T>(expression: string): Promise<T>;
  click(selector: string): Promise<boolean>;
  insertText(text: string): Promise<void>;
  press(key: "Enter" | "Escape"): Promise<void>;
  navigate(url: string): Promise<void>;
  close(): Promise<void>;
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

export class CdpPage implements PageDriver {
  private socket: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }>();
  private listeners: Array<(method: string) => void> = [];

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as { id?: number; result?: Record<string, unknown>; error?: { message: string }; method?: string };
      if (message.id && this.pending.has(message.id)) {
        const waiter = this.pending.get(message.id)!;
        this.pending.delete(message.id);
        if (message.error) waiter.reject(new Error(message.error.message)); else waiter.resolve(message.result ?? {});
      } else if (message.method) for (const listener of this.listeners) listener(message.method);
    });
    socket.addEventListener("close", () => { for (const waiter of this.pending.values()) waiter.reject(new Error("devtools connection closed")); this.pending.clear(); });
  }

  /** Attaches to the first page target whose URL starts with `urlPrefix` on a loopback DevTools endpoint. */
  static async attach(devtools: string, urlPrefix = ""): Promise<CdpPage> {
    const endpoint = new URL(devtools);
    if (!LOOPBACK.has(endpoint.hostname)) throw new Error("DevTools endpoint must be on this computer (loopback)");
    const targets = await (await fetch(new URL("/json/list", endpoint))).json() as Array<{ type: string; url: string; webSocketDebuggerUrl?: string }>;
    const target = targets.find((t) => t.type === "page" && t.url.startsWith(urlPrefix) && t.webSocketDebuggerUrl);
    if (!target?.webSocketDebuggerUrl) throw new Error(`no page open at ${urlPrefix || "any URL"}`);
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise<void>((resolve, reject) => { socket.addEventListener("open", () => resolve(), { once: true }); socket.addEventListener("error", () => reject(new Error("devtools connect failed")), { once: true }); });
    const page = new CdpPage(socket);
    await page.send("Page.enable");
    await page.send("Runtime.enable");
    return page;
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate<T>(expression: string): Promise<T> {
    const result = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }) as { result?: { value?: T }; exceptionDetails?: { text: string; exception?: { description?: string } } };
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result?.value as T;
  }

  /** Scrolls the element into view and clicks its centre with real mouse events. */
  async click(selector: string): Promise<boolean> {
    const box = await this.evaluate<{ x: number; y: number } | null>(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    if (!box) return false;
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await this.send("Input.dispatchMouseEvent", { type, x: box.x, y: box.y, button: "left", clickCount: type === "mouseMoved" ? 0 : 1 });
    return true;
  }

  async insertText(text: string): Promise<void> { await this.send("Input.insertText", { text }); }

  async press(key: "Enter" | "Escape"): Promise<void> {
    const code = key === "Enter" ? 13 : 27;
    await this.send("Input.dispatchKeyEvent", { type: "keyDown", key, code: key, windowsVirtualKeyCode: code, ...(key === "Enter" ? { text: "\r" } : {}) });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode: code });
  }

  async navigate(url: string): Promise<void> {
    const loaded = new Promise<void>((resolve) => { const listener = (method: string) => { if (method === "Page.loadEventFired") { this.listeners = this.listeners.filter((l) => l !== listener); resolve(); } }; this.listeners.push(listener); });
    await this.send("Page.navigate", { url });
    await loaded;
  }

  async close(): Promise<void> { this.socket.close(); }
}
