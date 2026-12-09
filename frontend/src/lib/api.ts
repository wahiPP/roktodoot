export const API_URL = (process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000").replace(/\/$/, "");

const TOKEN_KEY = "rd_token";

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string | null) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* storage unavailable: the session lasts until the tab closes */
  }
}

export class ApiError extends Error {
  status: number;
  detail: unknown;
  constructor(status: number, detail: unknown) {
    super(typeof detail === "string" ? detail : (detail as { message?: string })?.message || `Error ${status}`);
    this.status = status;
    this.detail = detail;
  }
}

/**
 * Set by the auth provider: gets a fresh token when the old one has expired
 * (Google sign-in tokens last an hour; Supabase refreshes them in the background).
 */
let tokenRefresher: (() => Promise<string | null>) | null = null;
export function setTokenRefresher(fn: (() => Promise<string | null>) | null) {
  tokenRefresher = fn;
}

export async function api<T = unknown>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const send = (token: string | null) =>
    fetch(API_URL + path, {
      method: options.method || "GET",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  let res = await send(getToken());
  if (res.status === 401 && tokenRefresher) {
    // Expired sign-in: refresh once and retry, so people stay signed in.
    const fresh = await tokenRefresher().catch(() => null);
    if (fresh) {
      setToken(fresh);
      res = await send(fresh);
    }
  }
  const data = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
  if (!res.ok) {
    let detail = data?.detail ?? res.statusText;
    if (Array.isArray(detail)) detail = detail.map((d: { msg: string }) => d.msg.replace(/^Value error, /, "")).join(". ");
    throw new ApiError(res.status, detail);
  }
  return data as T;
}

export function wsUrl(path: string): string {
  return API_URL.replace(/^http/, "ws") + path;
}

/** POST and get a file back (for read-aloud audio). */
export async function apiBlob(path: string, body: unknown): Promise<Blob> {
  const send = (token: string | null) =>
    fetch(API_URL + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
  let res = await send(getToken());
  if (res.status === 401 && tokenRefresher) {
    const fresh = await tokenRefresher().catch(() => null);
    if (fresh) {
      setToken(fresh);
      res = await send(fresh);
    }
  }
  if (!res.ok) throw new ApiError(res.status, res.statusText);
  return res.blob();
}
