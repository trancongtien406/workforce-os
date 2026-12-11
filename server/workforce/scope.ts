// Allowlist matching for applications, web domains and folders. Pure; governance.ts decides with it.
import { posix, win32 } from "node:path";

export function normalizeDomainPattern(pattern: string): string {
  const trimmed = pattern.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/:\d+$/, "");
  if (!/^(\*\.)?[a-z0-9.-]+$/.test(trimmed) || trimmed.includes("..")) throw new Error(`invalid domain pattern: ${pattern}`);
  return trimmed;
}

export function hostOf(target: string): string | null {
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(target) ? target : `https://${target}`);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return null;
  }
}

/** `*.example.com` covers subdomains only; `example.com` covers itself only. A look-alike such as `example.com.evil.io` never matches. */
export function domainAllowed(target: string, patterns: readonly string[]): boolean {
  const host = hostOf(target);
  if (!host) return false;
  return patterns.some((pattern) => (pattern.startsWith("*.") ? host.endsWith(pattern.slice(1)) && host.length > pattern.length - 1 : host === pattern));
}

export function normalizeFolder(folder: string): string {
  const windows = /^[a-zA-Z]:[\\/]/.test(folder);
  const normalized = windows ? win32.normalize(folder).replaceAll("\\", "/").toLowerCase() : posix.normalize(folder);
  if (!windows && !normalized.startsWith("/")) throw new Error(`folder must be absolute: ${folder}`);
  return normalized.length > 1 ? normalized.replace(/\/+$/, "") : normalized;
}

/** True when `path` sits inside one of the allowed folders after normalization, so `..` and sibling prefixes cannot escape. */
export function folderAllowed(path: string, folders: readonly string[]): boolean {
  let target: string;
  try { target = normalizeFolder(path); } catch { return false; }
  return folders.some((folder) => target === folder || target.startsWith(folder === "/" ? "/" : `${folder}/`));
}

export const appAllowed = (app: string, apps: readonly string[]): boolean => {
  const wanted = app.trim().toLowerCase();
  return apps.some((allowed) => allowed.trim().toLowerCase() === wanted);
};
