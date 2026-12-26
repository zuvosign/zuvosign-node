import { randomUUID } from "node:crypto";
import { APIError, ConfigurationError, ConnectionError, TimeoutError, errorFor } from "./errors.js";
import { VERSION } from "./version.js";

export const DEFAULT_BASE_URL = "https://api.zuvosign.com";
/** Statuses worth another try. Nothing else is tried again. */
export const RETRY_STATUS: ReadonlySet<number> = new Set([429, 500, 502, 503, 504]);
export const BACKOFF_START_MS = 500;
export const BACKOFF_CAP_MS = 30_000;
/** A Retry-After longer than this is not slept: the error goes to the caller with retryAfter set. */
export const MAX_SLEEP_MS = 120_000;

export type Fetch = (input: string, init: RequestInit) => Promise<Response>;

export interface ClientOptions {
  /** zs_test_... or zs_live_... Default: the environment variable ZUVOSIGN_API_KEY, then ZUVOSIGN_KEY. */
  apiKey?: string;
  /** Default https://api.zuvosign.com (or ZUVOSIGN_BASE_URL). https only, except localhost. */
  baseUrl?: string;
  /** Tries after the first, on network errors, 429 and 5xx. Default 3. */
  maxRetries?: number;
  /** Time for one try, in milliseconds. Default 60000. */
  timeoutMs?: number;
  /** Sent as ZuvoSign-Version. Default: your application's pinned version. */
  apiVersion?: string;
  /** Your own fetch (a proxy, a test). Default: the global fetch. */
  fetch?: Fetch;
  /** Your own wait (tests). */
  sleep?: (ms: number) => Promise<void>;
}

export interface RequestOptions {
  /** Your own Idempotency-Key for a write. Default: one the SDK makes, the same on every retry of this call. */
  idempotencyKey?: string;
  /** Stop waiting. */
  signal?: AbortSignal;
  /** Tries after the first, for this call. */
  maxRetries?: number;
  timeoutMs?: number;
}

export interface RawResponse {
  status: number;
  headers: Headers;
  requestId: string | null;
  /** true when the API gave the stored answer of an earlier request with the same Idempotency-Key. */
  replayed: boolean;
}

const env = (k: string): string | undefined => (typeof process !== "undefined" ? process.env?.[k] : undefined) || undefined;

export function checkKey(raw: string | undefined): string {
  const key = (raw ?? env("ZUVOSIGN_API_KEY") ?? env("ZUVOSIGN_KEY") ?? "").trim();
  if (!key) throw new ConfigurationError("No ZuvoSign API key. Set ZUVOSIGN_API_KEY to a key from Developers, or pass { apiKey }.");
  if (!/^zs_(test|live)_[A-Za-z0-9_]+$/.test(key)) throw new ConfigurationError("That is not a ZuvoSign API key. Keys start with zs_test_ or zs_live_.");
  return key;
}

export function checkBaseUrl(raw: string | undefined): string {
  const base = (raw ?? env("ZUVOSIGN_BASE_URL") ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
  let u: URL;
  try {
    u = new URL(base);
  } catch {
    throw new ConfigurationError(`The base URL ${JSON.stringify(base)} is not an address.`);
  }
  const local = ["localhost", "127.0.0.1", "[::1]", "::1"].includes(u.hostname);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) throw new ConfigurationError("The base URL must start with https:// (http only for localhost), so your key never travels in the clear.");
  if (u.username || u.password || u.search || u.hash) throw new ConfigurationError("The base URL must not carry a user, a query or a fragment.");
  return base;
}

/** Seconds, or an HTTP date, to milliseconds. */
export function parseRetryAfter(value: string | null, now: number = Date.now()): number | null {
  if (!value) return null;
  const v = value.trim();
  if (/^\d+(\.\d+)?$/.test(v)) return Math.round(Number(v) * 1000);
  const at = Date.parse(v);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

export function newIdempotencyKey(): string {
  return `zs-sdk-${randomUUID()}`;
}

export interface Spec {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  query?: Record<string, unknown>;
  json?: unknown;
  form?: () => FormData;
  bytes?: boolean;
}

export class Http {
  readonly key: string;
  readonly baseUrl: string;
  readonly maxRetries: number;
  readonly timeoutMs: number;
  readonly apiVersion?: string;
  private readonly fetcher: Fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  last: RawResponse | null = null;

  constructor(o: ClientOptions = {}) {
    this.key = checkKey(o.apiKey);
    this.baseUrl = checkBaseUrl(o.baseUrl);
    this.maxRetries = Math.max(0, Math.min(10, o.maxRetries ?? 3));
    this.timeoutMs = o.timeoutMs ?? 60_000;
    this.apiVersion = o.apiVersion;
    const f = o.fetch ?? (globalThis.fetch as Fetch | undefined);
    if (!f) throw new ConfigurationError("This runtime has no fetch. Use Node 18.17 or newer, or pass { fetch }.");
    this.fetcher = f;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** The wait before try n+1 without Retry-After: 0.5 s doubling, at most 30 s, plus up to a quarter more. */
  backoff(n: number): number {
    const base = Math.min(BACKOFF_CAP_MS, BACKOFF_START_MS * 2 ** n);
    return Math.round(base + base * 0.25 * Math.random());
  }

  url(path: string, query?: Record<string, unknown>): string {
    if (!path.startsWith("/")) throw new ConfigurationError("A path starts with /.");
    const u = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
    return u.toString();
  }

  async request<T>(spec: Spec, opts: RequestOptions = {}): Promise<T> {
    const write = spec.method !== "GET";
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.key}`,
      Accept: spec.bytes ? "*/*" : "application/json",
      "User-Agent": `zuvosign-node/${VERSION}`,
    };
    if (this.apiVersion) headers["ZuvoSign-Version"] = this.apiVersion;
    if (write) headers["Idempotency-Key"] = opts.idempotencyKey ?? newIdempotencyKey();
    if (spec.json !== undefined) headers["Content-Type"] = "application/json";
    const url = this.url(spec.path, spec.query);
    const max = Math.max(0, opts.maxRetries ?? this.maxRetries);
    for (let attempt = 0; ; attempt++) {
      const timeout = AbortSignal.timeout(opts.timeoutMs ?? this.timeoutMs);
      const signal = opts.signal ? anySignal([opts.signal, timeout]) : timeout;
      let res: Response;
      try {
        res = await this.fetcher(url, { method: spec.method, headers, body: spec.form ? spec.form() : spec.json !== undefined ? JSON.stringify(spec.json) : undefined, signal, redirect: "error" });
      } catch (err) {
        if (opts.signal?.aborted) throw err;
        if (attempt < max) {
          await this.sleep(this.backoff(attempt));
          continue;
        }
        if (timeout.aborted) throw new TimeoutError("ZuvoSign did not answer in time. Try again; writes are safe to repeat with the same Idempotency-Key.", { cause: err });
        throw new ConnectionError("Could not reach ZuvoSign. Check the network and try again.", { cause: err });
      }
      this.last = { status: res.status, headers: res.headers, requestId: res.headers.get("request-id"), replayed: res.headers.get("idempotent-replayed") === "true" };
      if (res.ok) {
        if (spec.bytes) return new Uint8Array(await res.arrayBuffer()) as T;
        const text = await res.text();
        return (text ? JSON.parse(text) : {}) as T;
      }
      const text = await res.text();
      let body: unknown = text;
      try {
        body = JSON.parse(text);
      } catch {
        /* not JSON: a proxy page */
      }
      const waitMs = parseRetryAfter(res.headers.get("retry-after"));
      const error: APIError = errorFor(res.status, body, res.headers, waitMs === null ? null : Math.ceil(waitMs / 1000));
      if (!RETRY_STATUS.has(res.status) || attempt >= max) throw error;
      const delay = waitMs ?? this.backoff(attempt);
      if (delay > MAX_SLEEP_MS) throw error;
      await this.sleep(delay);
    }
  }
}

/** AbortSignal.any is Node 20+; this works on 18 too. */
function anySignal(signals: AbortSignal[]): AbortSignal {
  const any = (AbortSignal as unknown as { any?: (s: AbortSignal[]) => AbortSignal }).any;
  if (any) return any(signals);
  const c = new AbortController();
  for (const s of signals) {
    if (s.aborted) {
      c.abort(s.reason);
      break;
    }
    s.addEventListener("abort", () => c.abort(s.reason), { once: true });
  }
  return c.signal;
}
