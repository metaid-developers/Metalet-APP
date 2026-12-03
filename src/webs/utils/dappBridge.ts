/**
 * Helpers for DApp WebView bridge message normalization and compatibility.
 * Preserves primitive/array params (e.g. btc.signMessage(string), btc.pushPsbt(string))
 * and v3.5.10 cancel/error/ECDH semantics while retaining trusted-host security.
 */

export function normalizeDappParams(rawParams: unknown): unknown {
  if (rawParams === null || rawParams === undefined) {
    return {};
  }
  if (Array.isArray(rawParams)) {
    return [...rawParams];
  }
  if (typeof rawParams === "object") {
    return { ...(rawParams as Record<string, unknown>) };
  }
  return rawParams;
}

export function attachConnectIcon(
  params: unknown,
  safeIcon: string
): Record<string, unknown> {
  if (params && typeof params === "object" && !Array.isArray(params)) {
    return { ...(params as Record<string, unknown>), icon: safeIcon };
  }
  return { icon: safeIcon };
}

export function resolveEffectiveActionType(
  rawActionName: string,
  actionType: string
): string {
  if (rawActionName === "ECDH") {
    return "query";
  }
  return actionType;
}

export function buildCancelResponse(): { status: string } {
  return {
    status: "canceled",
  };
}

export function buildErrorResponse(errorMessage: string): {
  status: string;
  info: string;
} {
  return {
    status: errorMessage,
    info: errorMessage,
  };
}

export function normalizeHostKey(host: string | undefined | null): string {
  return String(host || "").trim().toLowerCase();
}
