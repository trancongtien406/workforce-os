// Dev-only page that mounts the real WorkforcePage at /workforce-preview.html; not in the packaged app. It talks to
// whatever answers /api/workforce through the Vite proxy: the full server, or scripts/workforce-preview-server.ts,
// which seeds a sandbox organization through the real engines. ?skin=midnight|daylight&tab=tasks
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { applySkinChoice, SKIN_IDS, type SkinId } from "@/lib/skins";
import { WorkforcePage } from "@/workforce/WorkforcePage";
import "./styles.css";

const params = new URLSearchParams(location.search);
const skin = params.get("skin") ?? "daylight";
applySkinChoice(SKIN_IDS.includes(skin as SkinId) ? (skin as SkinId) : "daylight");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <div className="flex h-dvh flex-col bg-surface text-ink"><WorkforcePage initialTab={params.get("tab") === "tasks" ? "tasks" : params.get("tab") === "messages" ? "messages" : "employees"} {...(params.get("task") ? { initialTask: params.get("task")! } : {})} {...(params.get("conversation") ? { initialConversation: params.get("conversation")! } : {})} /></div>
  </StrictMode>,
);
