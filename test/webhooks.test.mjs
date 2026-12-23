import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { verifyWebhook, signWebhook, SignatureVerificationError } from "../dist/esm/index.js";

const secret = "whsec_" + "s".repeat(40);
const old = "whsec_" + "o".repeat(40);
const body = JSON.stringify({ id: "evt_" + "1".repeat(32), object: "event", sequence: 7, type: "envelope.completed", created: "2026-12-23T10:00:00.000Z", mode: "test", api_version: "2026-12-17", data: { envelope: { id: "env_" + "a".repeat(32), status: "completed", external_id: "HR-2026-0042" } } });
const now = 1_798_000_000;
// The exact header the API writes: t, then one v1 per secret in use.
const apiHeader = (secrets, t) => [`t=${t}`, ...secrets.map((s) => `v1=${crypto.createHmac("sha256", s).update(`${t}.${body}`).digest("hex")}`)].join(",");

test("a good delivery gives the event, from a string or bytes, the header alone or all headers", () => {
  const h = apiHeader([secret], now);
  assert.equal(verifyWebhook(body, h, secret, { now: now * 1000 }).type, "envelope.completed");
  assert.equal(verifyWebhook(Buffer.from(body), { "ZuvoSign-Signature": h, "content-type": "application/json" }, secret, { now: now * 1000 }).sequence, 7);
  assert.equal(verifyWebhook(new TextEncoder().encode(body), new Headers({ "zuvosign-signature": h }), secret, { now: now * 1000 }).id.startsWith("evt_"), true);
  assert.equal(signWebhook(body, secret, now), h);
});

test("while a secret rolls, either v1 is enough", () => {
  const h = apiHeader([secret, old], now);
  assert.ok(verifyWebhook(body, h, old, { now: now * 1000 }));
  assert.ok(verifyWebhook(body, h, secret, { now: now * 1000 }));
});

test("refuses a changed body, a wrong secret, an old or future time, a missing or broken header", () => {
  const h = apiHeader([secret], now);
  const bad = [
    () => verifyWebhook(body.replace("completed", "declined"), h, secret, { now: now * 1000 }),
    () => verifyWebhook(body, h, "whsec_wrong", { now: now * 1000 }),
    () => verifyWebhook(body, h, secret, { now: (now + 301) * 1000 }),
    () => verifyWebhook(body, h, secret, { now: (now - 301) * 1000 }),
    () => verifyWebhook(body, undefined, secret),
    () => verifyWebhook(body, {}, secret),
    () => verifyWebhook(body, "v1=abc", secret),
    () => verifyWebhook(body, `t=${now},v1=${"0".repeat(64)}`, secret, { now: now * 1000 }),
    () => verifyWebhook(body, `t=${now},v1=zz`, secret, { now: now * 1000 }),
    () => verifyWebhook(body, h, "", { now: now * 1000 }),
    () => verifyWebhook(body, `t=abc,${h.split(",")[1]}`, secret, { now: now * 1000 }),
  ];
  for (const f of bad) assert.throws(f, SignatureVerificationError);
  assert.ok(verifyWebhook(body, h, secret, { now: (now + 3600) * 1000, toleranceSeconds: 0 }), "tolerance 0 turns the time check off");
});
