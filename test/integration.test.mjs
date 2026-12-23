// Against a real ZuvoSign API in test mode. Runs only when ZUVOSIGN_TEST_BASE_URL and ZUVOSIGN_TEST_KEY are set
// (the ZuvoSign repository's API tests start a local API and set them).
// ZUVOSIGN_TEST_PDF names a PDF to send. Invented people at example.com only.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ZuvoSign, InvalidRequestError, AuthenticationError, PermissionError, verifyWebhook, signWebhook } from "../dist/esm/index.js";
import { run } from "../dist/esm/cli.js";

const base = process.env.ZUVOSIGN_TEST_BASE_URL;
const key = process.env.ZUVOSIGN_TEST_KEY;
const pdf = process.env.ZUVOSIGN_TEST_PDF;
const skip = !base || !key || !pdf ? "set ZUVOSIGN_TEST_BASE_URL, ZUVOSIGN_TEST_KEY and ZUVOSIGN_TEST_PDF to run" : false;
const made_suffix = Math.random().toString(36).slice(2);
const zuvo = () => new ZuvoSign({ apiKey: key, baseUrl: base, maxRetries: 1 });

test("the whole life of an envelope through the SDK", { skip }, async () => {
  const z = zuvo();
  const usage = await z.usage.get();
  assert.equal(usage.mode, "test");

  const made = await z.envelopes.create(
    { title: "Lease for Unit 4B", files: pdf, external_id: `sdk-js-${Date.now()}`, metadata: { unit: "4B" }, recipients: [{ name: "Lena Ortiz", email: "lena.ortiz@example.com" }], fields: [{ recipient: 0, type: "signature", page: 1, x: 72, y: 120 }] },
    { idempotencyKey: `sdk-js-create-${made_suffix}` },
  );
  assert.equal(made.object, "envelope");
  assert.equal(made.status, "draft");
  assert.equal(made.documents[0].file_name, path.basename(pdf));
  assert.equal(made.fields.length, 1);
  assert.equal(z.lastResponse.status, 201);

  // The same Idempotency-Key and body give the stored answer.
  const again = await z.envelopes.create(
    { title: "Lease for Unit 4B", files: pdf, external_id: made.external_id, metadata: { unit: "4B" }, recipients: [{ name: "Lena Ortiz", email: "lena.ortiz@example.com" }], fields: [{ recipient: 0, type: "signature", page: 1, x: 72, y: 120 }] },
    { idempotencyKey: `sdk-js-create-${made_suffix}` },
  );
  assert.equal(again.id, made.id);
  assert.equal(z.lastResponse.replayed, true);

  const got = await z.envelopes.get(made.id);
  assert.equal(got.id, made.id);
  const updated = await z.envelopes.update(made.id, { title: "Lease for Unit 4B (2027)" });
  assert.equal(updated.title, "Lease for Unit 4B (2027)");

  const found = [];
  for await (const e of z.envelopes.listAll({ external_id: made.external_id, limit: 1 })) found.push(e.id);
  assert.deepEqual(found, [made.id]);

  const original = await z.envelopes.download(made.id, { file: "original" });
  assert.equal(Buffer.from(original.slice(0, 5)).toString("latin1"), "%PDF-");

  const sent = await z.envelopes.send(made.id);
  assert.equal(sent.status, "sent");
  const events = await z.envelopes.events(made.id);
  assert.equal(events.object, "list");
  const mail = await z.testMode.mail({ limit: 5 });
  assert.equal(mail.object, "list");

  const v = await z.verify(pdf);
  assert.equal(v.object, "verification");

  // A sent envelope is voided before it can be deleted (the signer has no +sign, so it waits).
  assert.equal((await z.envelopes.void(made.id, { reason: "Wrong unit number" })).status, "voided");
  const gone = await z.envelopes.delete(made.id);
  assert.deepEqual(gone, { id: made.id, object: "envelope", deleted: true });
});


test("errors from the real API come as the right classes", { skip }, async () => {
  const z = zuvo();
  await assert.rejects(z.envelopes.get("env_" + "0".repeat(32)), (e) => e instanceof InvalidRequestError && e.status === 404 && e.code === "resource_missing" && /^req_/.test(e.requestId) && e.message.startsWith("[404] "));
  await assert.rejects(z.envelopes.create({ title: "Typo", recipents: [] }), (e) => e instanceof InvalidRequestError && e.code === "parameter_invalid");
  await assert.rejects(new ZuvoSign({ apiKey: "zs_test_" + "x".repeat(40), baseUrl: base, maxRetries: 0 }).usage.get(), (e) => e instanceof AuthenticationError && e.code === "invalid_api_key");
  await assert.rejects(z.team.activity({ after: 1, before: 2 }), (e) => e instanceof InvalidRequestError || e instanceof PermissionError);
});

test("the events feed: a page where it is open, the events_feed_off error where it is not", { skip }, async () => {
  try {
    const page = await zuvo().events.list({ after: 0, limit: 1 });
    assert.equal(page.object, "list");
  } catch (e) {
    assert.ok(e instanceof InvalidRequestError, String(e));
    assert.equal(e.code, "events_feed_off");
    assert.ok(e.message.startsWith("[404] The events feed is not open"));
    assert.match(e.requestId, /^req_/);
  }
});

test("webhook endpoints: make one, its secret signs what verifyWebhook accepts, then delete it", { skip }, async () => {
  const z = zuvo();
  const ep = await z.webhookEndpoints.create({ url: "https://hooks.example.com/zuvosign", events: ["envelope.completed", "envelope.declined"], description: "Lumen payroll" });
  assert.match(ep.secret, /^whsec_/);
  const list = await z.webhookEndpoints.list();
  assert.ok(list.data.some((x) => x.id === ep.id && x.secret === undefined), "the secret is shown once");
  const body = JSON.stringify({ id: "evt_x", object: "event", type: "test.ping", data: { message: "hi" } });
  assert.equal(verifyWebhook(body, signWebhook(body, ep.secret), ep.secret).type, "test.ping");
  // A real delivery: the API sends test.ping now and reports your server's answer.
  const ping = await z.webhookEndpoints.test(ep.id);
  assert.equal(ping.object, "webhook_delivery");
  assert.equal(ping.status, "succeeded", JSON.stringify(ping));
  const log = await z.webhookEndpoints.deliveries(ep.id);
  assert.ok(log.data.some((d) => d.id === ping.id));
  // The test harness checks the signed request it recorded with this secret.
  if (process.env.ZUVOSIGN_TEST_OUT) fs.writeFileSync(path.join(process.env.ZUVOSIGN_TEST_OUT, "js-secret.txt"), ep.secret);
  const del = await z.webhookEndpoints.delete(ep.id);
  assert.equal(del.deleted, true);
});

test("the zuvosign command sends a draft", { skip }, async () => {
  const out = [];
  const err = [];
  const code = await run(["send", pdf, "--to", "Lena Ortiz <lena.ortiz+sign@example.com>", "--title", "Command line draft", "--draft", "--json"], { out: (s) => out.push(s), err: (s) => err.push(s), env: { ZUVOSIGN_API_KEY: key, ZUVOSIGN_BASE_URL: base } });
  assert.equal(code, 0, err.join("\n"));
  const e = JSON.parse(out.join("\n"));
  assert.equal(e.status, "draft");
  assert.deepEqual(e.fields.map((f) => f.type).sort(), ["date", "signature"]);
  await zuvo().envelopes.delete(e.id);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zs-int-"));
  fs.rmSync(dir, { recursive: true });
});
