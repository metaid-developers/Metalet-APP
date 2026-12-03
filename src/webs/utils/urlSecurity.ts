/**
 * Security utilities for DApp WebView URL validation and trusted host extraction.
 * Prevents webpage-spoofed `message.host` phishing and blocks local/script URI schemes.
 */

const BLOCKED_SCHEME_PREFIXES = [
  "javascript:",
  "data:",
  "file:",
  "content:",
  "blob:",
  "vbscript:",
  "about:",
  "intent:",
  "chrome:",
];

export function isAllowedWebViewUrl(rawUrl: string | undefined | null): boolean {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  for (const blocked of BLOCKED_SCHEME_PREFIXES) {
    if (lower.startsWith(blocked)) {
      return false;
    }
  }
  try {
    const parsed = new URL(trimmed);
    return (
      (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      Boolean(parsed.host)
    );
  } catch {
    return false;
  }
}

export function normalizeDappUrl(rawInput: string | undefined | null): string | null {
  if (!rawInput || typeof rawInput !== "string") return null;
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  const lower = trimmed.toLowerCase();
  for (const blocked of BLOCKED_SCHEME_PREFIXES) {
    if (lower.startsWith(blocked)) {
      return null;
    }
  }

  const candidate =
    lower.startsWith("https://") || lower.startsWith("http://")
      ? trimmed
      : /^[a-z][a-z0-9+.-]*:/i.test(trimmed)
      ? ""
      : `https://${trimmed}`;

  if (!candidate) return null;

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    if (!parsed.hostname || /\s/.test(parsed.hostname)) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function extractTrustedHostFromUrl(
  rawUrl: string | undefined | null
): string | null {
  if (!isAllowedWebViewUrl(rawUrl)) return null;
  try {
    const parsed = new URL(rawUrl!.trim());
    return parsed.host.toLowerCase();
  } catch {
    return null;
  }
}

export function isAllowedNavigationUrl(rawUrl: string | undefined | null): boolean {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (trimmed.toLowerCase() === "about:blank") return true;
  return isAllowedWebViewUrl(trimmed);
}

export function sanitizeDappIconUrl(
  iconUrl: string | undefined | null
): string {
  if (!iconUrl || typeof iconUrl !== "string") return "";
  return isAllowedWebViewUrl(iconUrl) ? iconUrl.trim() : "";
}
