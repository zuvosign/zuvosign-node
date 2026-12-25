import { createHmac, timingSafeEqual } from "node:crypto";
import { SignatureVerificationError } from "./errors.js";
import type { WebhookEvent } from "./generated/types.js";

export const SIGNATURE_HEADER = "zuvosign-signature";

export interface VerifyOptions {
  /** Refuse a delivery signed longer ago than this. Default 300 seconds. */
  toleranceSeconds?: number;
  /** Now, in milliseconds (tests). */
  now?: number;
}

type HeaderBag = Headers | Record<string, string | string[] | undefined>;

/**
 * Checks a webhook delivery from ZuvoSign and returns its event.
 *
 * ZuvoSign signs each delivery with the endpoint's secret:
 *
 *   ZuvoSign-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">
 *
 * While a secret rolls, the header carries one v1 per secret; any match is enough. Pass the raw body exactly as it
 * arrived (a string or bytes, before any JSON parsing), the header (or all headers), and the secret (whsec_...).
 * Throws SignatureVerificationError when anything does not check out.
 */
export function verifyWebhook(payload: string | Uint8Array, signature: string | HeaderBag | null | undefined, secret: string, opts: VerifyOptions = {}): WebhookEvent {
  if (!secret) throw new SignatureVerificationError("No webhook secret was given.");
  const header = typeof signature === "string" ? signature : signature ? headerValue(signature, SIGNATURE_HEADER) : undefined;
  if (!header) throw new SignatureVerificationError("The ZuvoSign-Signature header is missing.");
  const parts = header.split(",").map((p) => {
    const i = p.indexOf("=");
    return [p.slice(0, i).trim(), p.slice(i + 1).trim()] as const;
  });
  const t = parts.find(([k]) => k === "t")?.[1];
  const sigs = parts.filter(([k, v]) => k === "v1" && v).map(([, v]) => v);
  if (!t || !/^\d{1,12}$/.test(t) || !sigs.length) throw new SignatureVerificationError("The ZuvoSign-Signature header is not in the form t=...,v1=....");
  const body = typeof payload === "string" ? payload : Buffer.from(payload).toString("utf8");
  const want = createHmac("sha256", secret).update(`${t}.${body}`).digest();
  const ok = sigs.some((s) => /^[0-9a-f]{64}$/i.test(s) && timingSafeEqual(Buffer.from(s, "hex"), want));
  if (!ok) throw new SignatureVerificationError("The webhook signature does not match. Check the endpoint's secret, and pass the raw body as it arrived.");
  const tolerance = opts.toleranceSeconds ?? 300;
  const now = Math.floor((opts.now ?? Date.now()) / 1000);
  if (tolerance > 0 && Math.abs(now - Number(t)) > tolerance) throw new SignatureVerificationError("The webhook was signed too long ago. It may be a replay.");
  try {
    return JSON.parse(body) as WebhookEvent;
  } catch {
    throw new SignatureVerificationError("The webhook body is not JSON.");
  }
}

/** Makes a ZuvoSign-Signature value, for your own tests. */
export function signWebhook(payload: string, secret: string, timestampSeconds: number = Math.floor(Date.now() / 1000)): string {
  return `t=${timestampSeconds},v1=${createHmac("sha256", secret).update(`${timestampSeconds}.${payload}`).digest("hex")}`;
}

function headerValue(h: HeaderBag, name: string): string | undefined {
  if (typeof (h as Headers).get === "function") return (h as Headers).get(name) ?? undefined;
  for (const [k, v] of Object.entries(h)) if (k.toLowerCase() === name) return Array.isArray(v) ? v[0] : v;
  return undefined;
}
