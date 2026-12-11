// Dev helper for PR screenshots: loads a URL in headless Chrome over DevTools and saves a PNG after the app has settled.
// node --experimental-strip-types scripts/shoot.ts <url> <out.png> [waitMs] [click1|click2...]
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CdpPage } from "../server/workforce/messaging/zalo/cdp.ts";

const [url, out, wait = "8000", clickText] = process.argv.slice(2);
const profile = mkdtempSync(join(tmpdir(), "wf-shoot-"));
const chrome = spawn("xvfb-run", ["-a", "google-chrome", "--no-sandbox", "--disable-gpu", "--no-first-run", "--window-size=1400,900", "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=9333", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
try {
  let page: CdpPage | undefined;
  for (let i = 0; i < 100 && !page; i++) { try { page = await CdpPage.attach("http://127.0.0.1:9333", ""); } catch { await new Promise((r) => setTimeout(r, 200)); } }
  if (!page) throw new Error("no chrome");
  await page.send("Emulation.setDeviceMetricsOverride", { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
  await page.send("Page.navigate", { url });
  await new Promise((r) => setTimeout(r, Number(wait)));
  for (const text of (clickText ?? "").split("|").filter(Boolean)) {
    const clicked = await page.evaluate(`(() => { const hits = [...document.querySelectorAll("button,a,label,[role=button],[role=link],[role=menuitem],li")].filter((n) => [n.textContent, n.getAttribute("aria-label"), n.getAttribute("title")].some((v) => v?.trim() === ${JSON.stringify(text)} || v?.trim().startsWith(${JSON.stringify(text)}))); const el = hits.sort((a, b) => a.textContent.length - b.textContent.length)[0]; el?.click(); return !!el; })()`);
    console.log("click", JSON.stringify(text), clicked ? "ok" : "not found");
    const pick = /^select:([^=]+)=(.*)$/.exec(text);
    if (pick) await page.evaluate(`(() => { const s = [...document.querySelectorAll("select")].find((x) => x.closest("label")?.textContent?.trim().startsWith(${JSON.stringify(pick[1])})); if (!s) return false; const o = [...s.options].find((o) => o.textContent?.trim() === ${JSON.stringify(pick[2])}); if (!o) return false; s.value = o.value; s.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`).then((ok) => console.log("select", pick[1], ok ? "ok" : "not found"));
    await new Promise((r) => setTimeout(r, 3500));
  }
  const shot = await page.send("Page.captureScreenshot", { format: "png" }) as { data: string };
  writeFileSync(out, Buffer.from(shot.data, "base64"));
  console.log("saved", out, await page.evaluate<string>("document.title"));
} finally {
  chrome.kill(); await new Promise((r) => setTimeout(r, 500)); rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}
