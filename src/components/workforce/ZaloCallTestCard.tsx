// WorkforceOS: "Cuộc gọi Zalo (thử nghiệm)". Clip test of the Zalo PC call prototype (voice/zalo-call): pick, upload or
// record a short clip, play it into BlackHole 2ch (the mic Zalo uses) when the call connects or on "Phát vào cuộc gọi",
// while the other side is recorded from Zalo's output (Core Audio tap) to a local WAV. No key, no AI here; files stay on
// this computer. Server: server/routes/zalo-call.ts.
import { useCallback, useEffect, useRef, useState } from "react";
import { serverFetch } from "@/lib/relay-server";
import { api } from "@/state/api";
import { Switch } from "../SettingsPrimitives";

const BASE = "/api/workforce/zalo-call";

type Job = { pid: number; kind: string; clip: string; since: string } | null;
export type ZaloStatus = {
  macos?: string; home?: string; log_file?: string; blackhole?: { found: boolean; name?: string | null }; helpers?: Record<string, boolean>;
  zalo_running?: boolean; accessibility_trusted?: boolean | null; call_state?: string | null; clips?: string[]; recordings?: string[]; job?: Job; watch?: { enabled: boolean; auto_answer: boolean; clip: string }; supervised?: boolean; supervisor?: { active: boolean; server_pid: number; job_pid: number | null; restarts: number; last_event: string } | null; legacy_launch_agent?: boolean;
};
type LogLine = { ts?: string; stage?: string; event?: string; raw?: string; [key: string]: unknown };

export const CALL_STATE_VI: Record<string, string> = { idle: "Không có cuộc gọi", incoming: "Đang có cuộc gọi đến", ringing: "Đang đổ chuông", in_call: "Đang trong cuộc gọi", ended: "Cuộc gọi đã kết thúc", none: "Không thấy cửa sổ gọi" };

/** The status chips, in order: what the test needs and whether it is there. */
export function statusChips(status: ZaloStatus | null): Array<{ label: string; ok: boolean | null; detail: string }> {
  if (!status) return [];
  const state = status.call_state ?? null;
  return [
    { label: "BlackHole 2ch", ok: status.blackhole?.found ?? false, detail: status.blackhole?.found ? "đã cài" : "chưa thấy — brew install blackhole-2ch" },
    { label: "Trợ năng (Accessibility)", ok: status.accessibility_trusted ?? null, detail: status.accessibility_trusted ? "đã cấp cho ứng dụng" : "chưa cấp — bấm “Cấp quyền” bên dưới" },
    { label: "Zalo", ok: status.zalo_running ?? false, detail: status.zalo_running ? "đang chạy" : "chưa mở" },
    { label: "Cuộc gọi", ok: state === null ? null : true, detail: state ? (CALL_STATE_VI[state] ?? state) : "không đọc được" },
  ];
}

/** The explanation shown while Accessibility is missing: what it is for, in Vietnamese; never mentions a shell. */
export const ACCESSIBILITY_WHY = "để tự nhận cuộc gọi và bấm Nghe trên Zalo";

/** The permission banner: null when nothing is missing (or the status is not known yet). */
export function permissionBanner(status: ZaloStatus | null): { tone: "missing" | "ok"; title: string; detail: string } | null {
  if (!status || status.accessibility_trusted === undefined || status.accessibility_trusted === null) return null;
  if (status.accessibility_trusted) return { tone: "ok", title: "Đã cấp quyền Trợ năng", detail: `Ứng dụng có thể ${ACCESSIBILITY_WHY}.` };
  return { tone: "missing", title: "Cần cấp quyền Trợ năng cho ứng dụng", detail: `Quyền này dùng ${ACCESSIBILITY_WHY}. Bấm “Cấp quyền”, macOS sẽ hiện hộp thoại hỏi rõ ràng; chọn Cho phép. Nếu không thấy hộp thoại, bấm “Mở Cài đặt” và bật OpenMausBot trong Trợ năng.` };
}

/** One log line as text: time, stage.event, then the fields. */
export function logText(line: LogLine): string {
  if (line.raw) return String(line.raw);
  const { ts, stage, event, ...rest } = line;
  const time = typeof ts === "string" ? ts.slice(11, 23) : "";
  const fields = Object.entries(rest).filter(([, value]) => value !== null && value !== undefined).map(([key, value]) => `${key}=${typeof value === "string" ? value : JSON.stringify(value)}`).join(" ");
  return `${time} ${stage ?? ""}.${event ?? ""} ${fields}`.trim();
}

async function blobUrl(kind: "clips" | "recordings", name: string): Promise<string> {
  const res = await serverFetch(`${BASE}/file?kind=${kind}&name=${encodeURIComponent(name)}`);
  if (!res.ok) throw new Error("Không mở được tệp.");
  return URL.createObjectURL(await res.blob());
}

function toBase64(buffer: ArrayBuffer): string {
  let text = "";
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

const btn = "rounded-lg border border-hairline px-3 py-1.5 text-[13px] text-ink hover:bg-raised disabled:opacity-50";

export function ZaloCallTestCard() {
  const [status, setStatus] = useState<ZaloStatus | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [clip, setClip] = useState("");
  const [answer, setAnswer] = useState(true); // Tiến (t33u): auto-answer on by default
  const [log, setLog] = useState<{ file: string; lines: LogLine[] }>({ file: "", lines: [] });
  const [player, setPlayer] = useState<{ name: string; url: string } | null>(null);
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const recorder = useRef<MediaRecorder | null>(null);

  const refresh = useCallback(async () => {
    try {
      const next = await api<ZaloStatus>(`${BASE}/status`, { timeoutMs: 25_000 });
      setStatus(next); setError("");
      setClip((now) => now && next.clips?.includes(now) ? now : next.clips?.[0] ?? "");
    } catch (e) { setError((e as Error).message); }
    try { setLog(await api<{ file: string; lines: LogLine[] }>(`${BASE}/log?n=300`)); } catch { /* keep the last */ }
  }, []);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 3000);
    return () => clearInterval(timer);
  }, [refresh]);
  useEffect(() => () => { if (player) URL.revokeObjectURL(player.url); }, [player]);

  const act = async (label: string, path: string, body?: unknown) => {
    setBusy(true); setNote("");
    try {
      const out = await api<Record<string, unknown>>(`${BASE}/${path}`, { method: "POST", body: JSON.stringify(body ?? {}), timeoutMs: 130_000 });
      if (path === "verify") setNote(`Kiểm tra BlackHole: tương quan ${String(out.correlation)} (${out.ok ? "đạt" : "chưa đạt"}), mức thu ${String(out.captured_rms_dbfs)} dBFS.`);
      else setNote(`${label}: xong.`);
      if (typeof out.clip === "string") setClip(out.clip);
    } catch (e) { setNote(`${label}: ${(e as Error).message}`); }
    finally { setBusy(false); void refresh(); }
  };
  const upload = async (name: string, data: ArrayBuffer) => act("Lưu đoạn âm thanh", "clip", { name, base64: toBase64(data) });
  const toggleMic = async () => {
    if (recording) { recorder.current?.stop(); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      const parts: Blob[] = [];
      rec.ondataavailable = (event) => { if (event.data.size) parts.push(event.data); };
      rec.onstop = async () => {
        stream.getTracks().forEach((track) => track.stop()); setRecording(false);
        await upload(`ghi-am-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}`, await new Blob(parts, { type: rec.mimeType }).arrayBuffer());
      };
      recorder.current = rec; rec.start(); setRecording(true);
    } catch (e) { setNote(`Không mở được mic: ${(e as Error).message}`); }
  };
  const listen = async (kind: "clips" | "recordings", name: string) => {
    try { if (player) URL.revokeObjectURL(player.url); setPlayer({ name, url: await blobUrl(kind, name) }); } catch (e) { setNote((e as Error).message); }
  };

  const job = status?.job ?? null;
  // The app supervises the watch job: the switch is the saved setting (watch.json); otherwise whether a watch job runs.
  const agent = Boolean(status?.supervised);
  const watching = agent ? status?.watch?.enabled !== false : job?.kind === "watch";
  const banner = permissionBanner(status);
  return <div className="rounded-xl bg-card p-4" data-zalo-call-test>
    <div className="text-[15px] font-medium text-ink">Cuộc gọi Zalo (thử nghiệm)</div>
    <div className="mt-0.5 text-[13px] text-ink-secondary">Phát một đoạn ghi âm vào cuộc gọi Zalo qua BlackHole 2ch (chọn BlackHole 2ch làm micro trong Zalo) và ghi lại tiếng bên kia vào máy này. Chỉ thử với người quen, không gọi đi hàng loạt.</div>
    {error && <p role="alert" className="mt-2 text-[13px] text-danger">{error}</p>}

    {banner && <div role={banner.tone === "missing" ? "alert" : "status"} data-permission-banner={banner.tone}
      className={`mt-3 rounded-lg border px-3 py-2 text-[13px] ${banner.tone === "missing" ? "border-danger" : "border-hairline"}`}>
      <div className={banner.tone === "missing" ? "font-medium text-danger" : "font-medium text-success"}>{banner.tone === "ok" ? "● " : ""}{banner.title}</div>
      <div className="text-ink-secondary">{banner.detail}</div>
      {banner.tone === "missing" && <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className="rounded-lg bg-accent px-3 py-1.5 text-[13px] text-white disabled:opacity-50" disabled={busy} onClick={() => void act("Cấp quyền Trợ năng", "request-accessibility")}>Cấp quyền</button>
        <button type="button" className={btn} disabled={busy} onClick={() => void act("Mở Cài đặt", "open-privacy", { pane: "accessibility" })}>Mở Cài đặt</button>
      </div>}
    </div>}
    <div className="mt-2 text-[12px] text-ink-secondary" data-audio-note>Ghi tiếng bên kia: lần đầu có cuộc gọi macOS sẽ hỏi quyền “Ghi âm thanh hệ thống” cho ứng dụng; chọn Cho phép.
      {" "}<button type="button" className="text-accent" onClick={() => void act("Mở Cài đặt", "open-privacy", { pane: "audio" })}>Mở Cài đặt</button></div>

    <div className="mt-3 grid grid-cols-2 gap-2">
      {statusChips(status).map((chip) => <div key={chip.label} className="rounded-lg border border-hairline px-3 py-2 text-[13px]" data-chip={chip.label}>
        <span className={chip.ok === null ? "text-ink-secondary" : chip.ok ? "text-success" : "text-danger"}>●</span> <span className="text-ink">{chip.label}</span>
        <div className="text-ink-secondary">{chip.detail}</div>
      </div>)}
    </div>

    <div className="mt-4 text-[13px] font-medium text-ink">Đoạn âm thanh để phát</div>
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <select className="rounded-lg border border-hairline bg-transparent px-2 py-1.5 text-[13px] text-ink" value={clip} aria-label="Đoạn âm thanh" onChange={(event) => setClip(event.target.value)}>
        {!status?.clips?.length && <option value="">(chưa có)</option>}
        {status?.clips?.map((name) => <option key={name} value={name}>{name}</option>)}
      </select>
      <button type="button" className={btn} disabled={!clip} onClick={() => void listen("clips", clip)}>Nghe thử</button>
      <button type="button" className={btn} disabled={busy} onClick={() => void act("Tạo mẫu mặc định", "clip-default")}>Tạo mẫu (giọng Linh)</button>
      <button type="button" className={btn} disabled={busy && !recording} onClick={() => void toggleMic()}>{recording ? "■ Dừng ghi" : "● Ghi âm từ mic"}</button>
      <label className={`${btn} cursor-pointer`}>Chọn tệp…
        <input type="file" accept="audio/*" className="hidden" onChange={async (event) => { const file = event.target.files?.[0]; if (file) await upload(file.name, await file.arrayBuffer()); event.target.value = ""; }} />
      </label>
    </div>

    <div className="mt-4 flex flex-wrap items-center gap-2">
      <button type="button" className="rounded-lg bg-accent px-3 py-1.5 text-[13px] text-white disabled:opacity-50" disabled={!clip || busy || Boolean(job)}
        onClick={() => void act("Phát vào cuộc gọi", "play", { clip, tail: 30 })}>Phát vào cuộc gọi</button>
      <button type="button" className={btn} disabled={!job} onClick={() => void act("Dừng", "stop")}>Dừng</button>
      <button type="button" className={btn} disabled={!clip || busy || Boolean(job)} onClick={() => void act("Kiểm tra BlackHole", "verify", { clip })}>Kiểm tra BlackHole</button>
    </div>
    <div className="mt-3 flex items-center gap-3">
      <div className="min-w-0 flex-1 text-[13px] text-ink">Tự phát khi cuộc gọi kết nối
        <div className="text-ink-secondary">Theo dõi cửa sổ gọi Zalo; khi đã kết nối thì phát đoạn trên và ghi âm tới khi kết thúc.</div>
        <label className="mt-1 flex items-center gap-1.5 text-ink-secondary"><input type="checkbox" className="accent-accent" checked={agent ? status?.watch?.auto_answer !== false : answer} disabled={watching && !agent}
          onChange={(event) => { setAnswer(event.target.checked); if (agent) void act("Tự bấm nghe", "watch-settings", { auto_answer: event.target.checked }); }} />Tự bấm nghe khi có cuộc gọi đến</label>
      </div>
      <Switch checked={watching} aria-label="Tự phát khi cuộc gọi kết nối" disabled={busy || (!watching && (!clip || Boolean(job)))}
        onClick={() => void (watching ? act("Tắt theo dõi", agent ? "watch-settings" : "stop", { enabled: false }) : act("Bật theo dõi", agent ? "watch-settings" : "watch", agent ? { enabled: true } : { clip, answer }))} />
    </div>
    {agent && status?.supervisor?.job_pid && <div className="mt-2 text-[12px] text-ink-secondary" data-supervised>Theo dõi cuộc gọi đang chạy cùng ứng dụng (tiến trình {status.supervisor.job_pid}, tự chạy lại nếu bị tắt).</div>}
    {job && <div className="mt-2 text-[13px] text-ink-secondary">Đang chạy: {job.kind === "watch" ? "theo dõi cuộc gọi" : job.kind === "play" ? "phát + ghi âm" : job.kind} · {job.clip} · từ {job.since.slice(11, 19)}</div>}
    {note && <div className="mt-2 text-[13px] text-ink-secondary">{note}</div>}

    <div className="mt-4 text-[13px] font-medium text-ink">Bản ghi bên kia</div>
    <div className="mt-1 max-h-40 overflow-auto text-[13px]">
      {!status?.recordings?.length && <div className="text-ink-secondary">Chưa có bản ghi.</div>}
      {status?.recordings?.map((name) => <div key={name} className="flex items-center gap-2 py-0.5">
        <button type="button" className="text-accent" onClick={() => void listen("recordings", name)}>▶</button><span className="text-ink">{name}</span>
      </div>)}
    </div>
    {player && <div className="mt-2"><div className="text-[12px] text-ink-secondary">{player.name}</div><audio controls autoPlay src={player.url} className="w-full" /></div>}

    <div className="mt-4 text-[13px] font-medium text-ink">Nhật ký từng bước</div>
    <div className="text-[12px] text-ink-secondary">{log.file || status?.log_file}</div>
    <pre className="mt-1 max-h-64 overflow-auto rounded-lg bg-black/5 p-2 text-[11px] leading-4 text-ink" data-zalo-log>{log.lines.slice(-200).map(logText).join("\n") || "(trống)"}</pre>
    <div className="mt-1 text-[12px] text-ink-secondary">Thư mục: {status?.home} — clips/, recordings/, logs/ (chỉ ở máy này).</div>
  </div>;
}
