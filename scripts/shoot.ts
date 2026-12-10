// Dev helper for PR screenshots: loads a URL in headless Chrome over DevTools and saves a PNG after the app has settled.
// node --experimental-strip-types scripts/shoot.ts <url> <out.png> [waitMs] [click1|click2...]
import { spawn } from "node:child_process";
import { mkdtempSync, existsSync, readFileSync, writeFileSync, rmSync } from "node:fs";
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
    await page.evaluate(`(() => { const hits = [...document.querySelectorAll("button,a,[role=button],[role=link],li")].filter((n) => n.textContent?.trim() === ${JSON.stringify(text)} || n.textContent?.trim().startsWith(${JSON.stringify(text)})); const el = hits.sort((a, b) => a.textContent.length - b.textContent.length)[0]; el?.click(); return !!el; })()`);
    await new Promise((r) => setTimeout(r, 3500));
  }
  const shot = await page.send("Page.captureScreenshot", { format: "png" }) as { data: string };
  writeFileSync(out, Buffer.from(shot.data, "base64"));
  console.log("saved", out, await page.evaluate<string>("document.title"));
} finally {
  chrome.kill(); await new Promise((r) => setTimeout(r, 500)); rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}
