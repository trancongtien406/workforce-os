// WorkforceOS auto mode in the bot's own settings (Permissions): the owner lets this AI employee do one kind of outside
// action on one site without a card each time. The server enforces the limits (autonomy.ts): never money, data or
// permissions, an hourly cap, the exact text still checked; approvals it answers are recorded as "policy:auto".
import { useEffect, useState } from "react";
import { api } from "@/state/api";
import type { Bot } from "@/state/store";
import { Switch } from "../SettingsPrimitives";
import { inputCls } from "./field";

type Rule = { action: string; app?: string };
type Autonomy = { mode: "approval" | "auto"; allow: Rule[]; maxPerHour: number; updatedAt: number | null };

export const AUTO_ACTIONS_VI: ReadonlyArray<readonly [string, string]> = [
  ["post_comment", "Bình luận"], ["post_public", "Đăng bài"], ["send_message", "Gửi tin nhắn"], ["send_email", "Gửi email"], ["reply_review", "Trả lời đánh giá"],
];

/** What the card sends: the chosen actions, each on the one site (or any site when blank). */
export function autonomyBody(on: boolean, actions: readonly string[], site: string, maxPerHour: number) {
  const app = site.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
  return { mode: on ? "auto" : "approval", allow: on ? actions.map((action) => (app ? { action, app } : { action })) : [], maxPerHour };
}

export function WorkforceAutonomyCard({ bot }: { bot: Bot }) {
  const [state, setState] = useState<Autonomy | null>(null);
  const [actions, setActions] = useState<string[]>(["post_comment"]);
  const [site, setSite] = useState("facebook.com");
  const [max, setMax] = useState(3);
  const [note, setNote] = useState("");
  useEffect(() => {
    let live = true;
    api<{ autonomy: Autonomy }>(`/api/workforce/bots/${encodeURIComponent(bot.id)}/autonomy`).then(({ autonomy }) => {
      if (!live) return;
      setState(autonomy);
      if (autonomy.allow.length) { setActions([...new Set(autonomy.allow.map((rule) => rule.action))]); setSite(autonomy.allow[0]?.app ?? ""); }
      setMax(autonomy.maxPerHour);
    }).catch(() => { if (live) setState(null); });
    return () => { live = false; };
  }, [bot.id]);
  if (!state) return null;
  const save = (on: boolean) => {
    setNote("");
    api<{ autonomy: Autonomy; applied: string[] }>(`/api/workforce/bots/${encodeURIComponent(bot.id)}/autonomy`, { method: "PUT", body: JSON.stringify(autonomyBody(on, actions, site, max)) })
      .then(({ autonomy, applied }) => { setState(autonomy); setNote(applied.length ? `Đã tự duyệt ${applied.length} yêu cầu đang chờ.` : "Đã lưu."); })
      .catch((error: Error) => setNote(error.message));
  };
  const on = state.mode === "auto";
  return <div className="rounded-xl bg-card p-4" data-workforce-autonomy={state.mode}>
    <div className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <div className="text-[15px] font-medium text-ink">Chế độ tự động (WorkforceOS)</div>
        <div className="mt-0.5 text-[13px] text-ink-secondary">Nhân viên tự làm các hành động bên ngoài đã chọn, trên trang đã chọn, không cần thẻ duyệt. Lần duyệt được ghi là "policy:auto". Tiền, dữ liệu và quyền luôn cần duyệt.</div>
      </div>
      <Switch checked={on} aria-label="Chế độ tự động" onClick={() => save(!on)} disabled={!on && actions.length === 0} />
    </div>
    <div className="mt-3 flex flex-wrap gap-3">
      {AUTO_ACTIONS_VI.map(([action, label]) => <label key={action} className="flex items-center gap-1.5 text-[13px] text-ink">
        <input type="checkbox" className="accent-accent" checked={actions.includes(action)} disabled={on}
          onChange={(event) => setActions((now) => event.target.checked ? [...now, action] : now.filter((item) => item !== action))} />{label}
      </label>)}
    </div>
    <div className="mt-3 flex gap-2">
      <input className={inputCls} value={site} disabled={on} placeholder="facebook.com" aria-label="Trang" onChange={(event) => setSite(event.target.value)} />
      <select className={inputCls} value={max} disabled={on} aria-label="Tối đa mỗi giờ" onChange={(event) => setMax(Number(event.target.value))}>
        {[1, 2, 3, 5, 10].map((n) => <option key={n} value={n}>{n} lần/giờ</option>)}
      </select>
    </div>
    {note && <div className="mt-2 text-[13px] text-ink-secondary">{note}</div>}
  </div>;
}
