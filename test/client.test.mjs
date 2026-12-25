import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { mockServer, KEY, errorBody, envelope } from "./mock-server.mjs";
import { ZuvoSign, APIError, InvalidRequestError, AuthenticationError, PermissionError, PlanLimitError, RateLimitError, IdempotencyError, ServerError, ConfigurationError, ConnectionError, ZuvoSignError, VERSION, OPERATIONS, ERROR_CODES, WEBHOOK_EVENT_TYPES, EVENTS_FEED_OFF } from "../dist/esm/index.js";

let srv;
const slept = [];
const client = (o = {}) => new ZuvoSign({ apiKey: KEY, baseUrl: srv.base, sleep: async (ms) => void slept.push(ms), ...o });
before(async () => (srv = await mockServer()));
after(async () => srv.close());

const PDF = Buffer.from("%PDF-1.7\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");

test("sends the key, the version, a user agent; reads JSON", async () => {
  srv.on(() => ({ body: { object: "usage", mode: "test" } }));
  const z = client({ apiVersion: "2026-12-17" });
  const u = await z.usage.get();
  assert.equal(u.object, "usage");
  const r = srv.requests[0];
  assert.equal(r.method, "GET");
  assert.equal(r.path, "/v1/usage");
  assert.equal(r.headers.authorization, `Bearer ${KEY}`);
  assert.equal(r.headers["zuvosign-version"], "2026-12-17");
  assert.equal(r.headers["user-agent"], `zuvosign-node/${VERSION}`);
  assert.equal(r.headers["idempotency-key"], undefined, "no key on reads");
  assert.equal(z.lastResponse.requestId, "req_test1");
  assert.equal(z.mode, "test");
});

test("refuses a missing or odd key, and http to anything but localhost, before sending", () => {
  const saved = { a: process.env.ZUVOSIGN_API_KEY, b: process.env.ZUVOSIGN_KEY };
  delete process.env.ZUVOSIGN_API_KEY;
  delete process.env.ZUVOSIGN_KEY;
  try {
    assert.throws(() => new ZuvoSign({ baseUrl: srv.base }), ConfigurationError);
    assert.throws(() => new ZuvoSign({ apiKey: "invented_live_123", baseUrl: srv.base }), /zs_test_ or zs_live_/);
    assert.throws(() => new ZuvoSign({ apiKey: KEY, baseUrl: "http://api.zuvosign.com" }), /https/);
    assert.throws(() => new ZuvoSign({ apiKey: KEY, baseUrl: "https://user:pw@api.zuvosign.com" }), /user/);
    assert.doesNotThrow(() => new ZuvoSign({ apiKey: KEY, baseUrl: "http://localhost:4000" }));
    process.env.ZUVOSIGN_KEY = KEY;
    assert.equal(new ZuvoSign({ baseUrl: srv.base }).mode, "test");
  } finally {
    if (saved.a === undefined) delete process.env.ZUVOSIGN_API_KEY;
    else process.env.ZUVOSIGN_API_KEY = saved.a;
    if (saved.b === undefined) delete process.env.ZUVOSIGN_KEY;
    else process.env.ZUVOSIGN_KEY = saved.b;
  }
});

test("every write carries an Idempotency-Key, kept the same across retries; the caller's own is used as given", async () => {
  slept.length = 0;
  srv.on((_r, n) => (n < 3 ? { status: 503, body: errorBody("api_error", "sending_paused", "Paused."), headers: { "retry-after": "2" } } : { status: 200, body: envelope() }));
  const z = client();
  await z.envelopes.send("env_" + "a".repeat(32));
  assert.equal(srv.requests.length, 3);
  const keys = new Set(srv.requests.map((r) => r.headers["idempotency-key"]));
  assert.equal(keys.size, 1);
  assert.match([...keys][0], /^zs-sdk-[0-9a-f-]{36}$/);
  assert.deepEqual(slept, [2000, 2000], "Retry-After honoured");
  srv.on(() => ({ body: envelope() }));
  await z.envelopes.update("env_" + "a".repeat(32), { title: "New" }, { idempotencyKey: "order-1182" });
  assert.equal(srv.requests[0].headers["idempotency-key"], "order-1182");
  assert.deepEqual(srv.requests[0].json, { title: "New" });
});

test("retries 429 and 5xx with backoff, gives up after maxRetries, never retries a 400", async () => {
  slept.length = 0;
  srv.on(() => ({ status: 500, body: errorBody("api_error", "server_error", "Something went wrong on our side.") }));
  await assert.rejects(client({ maxRetries: 2 }).usage.get(), (e) => e instanceof ServerError && e.status === 500 && e.code === "server_error");
  assert.equal(srv.requests.length, 3);
  assert.equal(slept.length, 2);
  assert.ok(slept[0] >= 500 && slept[0] <= 625 && slept[1] >= 1000 && slept[1] <= 1250, `backoff ${slept}`);
  srv.on(() => ({ status: 400, body: errorBody("invalid_request_error", "parameter_invalid", "title: Too long", "title") }));
  await assert.rejects(client().envelopes.update("env_" + "a".repeat(32), { title: "x" }), InvalidRequestError);
  assert.equal(srv.requests.length, 1);
});

test("a Retry-After as an HTTP date, and a wait too long to sleep goes to the caller", async () => {
  slept.length = 0;
  const at = new Date(Date.now() + 3000).toUTCString();
  srv.on((_r, n) => (n === 1 ? { status: 429, body: errorBody("rate_limit_error", "rate_limited", "Too many."), headers: { "retry-after": at } } : { body: { ok: 1 } }));
  await client().usage.get();
  assert.ok(slept[0] > 0 && slept[0] <= 3000);
  srv.on(() => ({ status: 429, body: errorBody("rate_limit_error", "rate_limited", "Too many."), headers: { "retry-after": "900" } }));
  await assert.rejects(client().usage.get(), (e) => e instanceof RateLimitError && e.retryAfter === 900);
  assert.equal(srv.requests.length, 1);
});

test("errors: one class per type, the status first in the message, every field kept", async () => {
  const cases = [
    [400, "invalid_request_error", "parameter_invalid", InvalidRequestError],
    [404, "invalid_request_error", "resource_missing", InvalidRequestError],
    [401, "authentication_error", "invalid_api_key", AuthenticationError],
    [403, "permission_error", "missing_scope", PermissionError],
    [403, "plan_limit_error", "monthly_document_limit", PlanLimitError],
    [402, "invalid_request_error", "balance_empty", PlanLimitError],
    [409, "idempotency_error", "idempotency_key_reused", IdempotencyError],
    [422, "invalid_request_error", "anchor_not_found", InvalidRequestError],
  ];
  for (const [status, type, code, C] of cases) {
    srv.on(() => ({ status, body: errorBody(type, code, "Words for people.", "recipients[0].email") }));
    await assert.rejects(client({ maxRetries: 0 }).envelopes.get("env_" + "a".repeat(32)), (e) => {
      assert.ok(e instanceof C, `${code} -> ${e.constructor.name}`);
      assert.ok(e instanceof APIError && e instanceof ZuvoSignError);
      assert.equal(e.message, `[${status}] Words for people.`);
      assert.equal(e.code, code);
      assert.equal(e.type, type);
      assert.equal(e.param, "recipients[0].email");
      assert.equal(e.requestId, "req_abc");
      assert.match(e.docUrl, new RegExp(`#${code}$`));
      return true;
    });
  }
});

test("an answer that is not the error shape (a proxy page) is still a clear error", async () => {
  srv.on(() => ({ status: 502, body: "<html><body>Bad gateway</body></html>" }));
  await assert.rejects(client({ maxRetries: 0 }).usage.get(), (e) => e instanceof ServerError && e.code === "http_502" && e.message === "[502] The API answered HTTP 502." && e.requestId === "req_test1");
});

test("network failures are retried, then a ConnectionError", async () => {
  slept.length = 0;
  let calls = 0;
  const z = new ZuvoSign({ apiKey: KEY, baseUrl: srv.base, maxRetries: 2, sleep: async (ms) => void slept.push(ms), fetch: async () => { calls++; throw new TypeError("fetch failed"); } });
  await assert.rejects(z.usage.get(), ConnectionError);
  assert.equal(calls, 3);
});

test("files: path, Buffer, stream, Blob and { data, name } become parts named file, with the JSON in data", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zs-sdk-"));
  const p = path.join(dir, "offer-letter.pdf");
  fs.writeFileSync(p, PDF);
  srv.on(() => ({ status: 201, body: envelope() }));
  const z = client();
  await z.envelopes.create({ title: "Offer letter", files: [p, PDF, Readable.from([PDF]), new Blob([PDF]), { data: PDF, name: "annex.pdf" }, fs.createReadStream(p)], recipients: [{ name: "Ana Silva", email: "ana.silva@example.com" }] });
  const r = srv.requests[0];
  assert.match(r.headers["content-type"], /^multipart\/form-data; boundary=/);
  const names = [...r.text.matchAll(/name="file"; filename="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(names, ["offer-letter.pdf", "document.pdf", "document.pdf", "document.pdf", "annex.pdf", "offer-letter.pdf"]);
  assert.equal((r.text.match(/%PDF-1.7/g) ?? []).length, 6);
  const data = /name="data"\r\n\r\n(.*)\r\n/.exec(r.text)[1];
  assert.deepEqual(JSON.parse(data), { title: "Offer letter", recipients: [{ name: "Ana Silva", email: "ana.silva@example.com" }] });
  await assert.rejects(z.envelopes.create({ files: path.join(dir, "missing.pdf") }), /There is no file/);
  await assert.rejects(z.envelopes.create({ files: Array(11).fill(PDF) }), /At most 10/);
  srv.on(() => ({ status: 201, body: envelope() }));
  await z.envelopes.create({ title: "JSON only" });
  assert.equal(srv.requests[0].headers["content-type"], "application/json");
  fs.rmSync(dir, { recursive: true });
});

test("pagination: listAll follows next_cursor until has_more is false", async () => {
  srv.on((r) => {
    const n = r.query.cursor ? Number(r.query.cursor.slice(1)) : 0;
    return { body: { object: "list", data: [envelope(`env_${String(n).padStart(32, "0")}`)], has_more: n < 2, next_cursor: n < 2 ? `c${n + 1}` : null } };
  });
  const ids = [];
  for await (const e of client().envelopes.listAll({ status: "sent", limit: 1 })) ids.push(e.id);
  assert.equal(ids.length, 3);
  assert.deepEqual(srv.requests.map((r) => r.query), [{ status: "sent", limit: "1" }, { status: "sent", limit: "1", cursor: "c1" }, { status: "sent", limit: "1", cursor: "c2" }]);
});

test("events: listAll walks after and next_after", async () => {
  srv.on((r) => {
    const after = Number(r.query.after);
    return { body: { object: "list", data: after < 4 ? [{ id: `evt_${after + 1}`, sequence: after + 2 }, { id: `evt_${after + 2}`, sequence: after + 4 }].slice(0, after < 2 ? 2 : 1) : [], has_more: after < 4, next_after: after < 2 ? after + 4 : after < 4 ? after + 2 : after } };
  });
  const seen = [];
  for await (const e of client().events.listAll({ after: 0 })) seen.push(e.id);
  assert.ok(seen.length >= 2);
  assert.equal(srv.requests[0].query.after, "0");
});

test("events: while the feed is not open (a 404 from the API), a clear error, not a bare 404", async () => {
  for (const [code, message] of [["not_found", "There is nothing at this path."], ["resource_missing", "There is nothing at this path."], ["route_not_found", "There is no GET /v1/events. See the reference."]]) {
    srv.on(() => ({ status: 404, body: errorBody("invalid_request_error", code, message) }));
    await assert.rejects(client().events.list({ after: 0 }), (e) => {
      assert.ok(e instanceof InvalidRequestError);
      assert.equal(e.status, 404);
      assert.equal(e.code, "events_feed_off");
      assert.equal(e.message, `[404] ${EVENTS_FEED_OFF}`);
      assert.equal(e.requestId, "req_abc");
      return true;
    });
    const it = client().events.listAll()[Symbol.asyncIterator]();
    await assert.rejects(it.next(), (e) => e.code === "events_feed_off");
  }
  // Any other error on the feed is passed on unchanged.
  srv.on(() => ({ status: 401, body: errorBody("authentication_error", "api_key_revoked", "The key was revoked.") }));
  await assert.rejects(client().events.list(), (e) => e instanceof AuthenticationError && e.code === "api_key_revoked");
});

test("download returns bytes and downloadTo will not replace a file", async () => {
  srv.on(() => ({ bytes: PDF }));
  const z = client();
  const b = await z.envelopes.download("env_" + "a".repeat(32), { file: "original" });
  assert.ok(b instanceof Uint8Array);
  assert.equal(Buffer.from(b).toString("latin1").slice(0, 5), "%PDF-");
  assert.equal(srv.requests[0].query.file, "original");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zs-sdk-"));
  const out = path.join(dir, "signed.pdf");
  await z.envelopes.downloadTo("env_" + "a".repeat(32), out);
  await assert.rejects(z.envelopes.downloadTo("env_" + "a".repeat(32), out), /already exists/);
  await z.envelopes.downloadTo("env_" + "a".repeat(32), out, { overwrite: true });
  fs.rmSync(dir, { recursive: true });
});

test("ids are escaped into the path; a missing id is refused before sending", async () => {
  srv.on(() => ({ body: envelope() }));
  await client().envelopes.get("env_../../v1/team");
  assert.equal(srv.requests[0].path, "/v1/envelopes/env_..%2F..%2Fv1%2Fteam");
  await assert.rejects(client().envelopes.get(""), ConfigurationError);
});

test("every method reaches the route the OpenAPI document names", async () => {
  srv.on(() => ({ body: { object: "list", data: [], has_more: false } }));
  const z = client();
  const E = "env_" + "a".repeat(32), R = "rcp_" + "b".repeat(32), T = "tpl_" + "c".repeat(32), W = "whe_" + "d".repeat(32), D = "del_" + "e".repeat(32);
  const calls = [
    () => z.envelopes.list(), () => z.envelopes.get(E), () => z.envelopes.update(E, {}), () => z.envelopes.delete(E), () => z.envelopes.addDocument(E, PDF), () => z.envelopes.removeDocument(E, 0),
    () => z.envelopes.setFields(E, { fields: [] }), () => z.envelopes.useFormFields(E, 0, { recipient_id: R }), () => z.envelopes.send(E), () => z.envelopes.schedule(E, { send_at: null }),
    () => z.envelopes.void(E), () => z.envelopes.remind(E), () => z.envelopes.correct(E), () => z.envelopes.events(E), () => z.envelopes.download(E), () => z.envelopes.embeddedSigning(E, R, { origin: "https://app.example.com" }),
    () => z.envelopes.create({}), () => z.recipients.add(E, { name: "A", email: "a@example.com" }), () => z.recipients.update(E, R, {}), () => z.recipients.remove(E, R), () => z.recipients.replace(E, R, { name: "B", email: "b@example.com" }),
    () => z.templates.list(), () => z.templates.get(T), () => z.templates.create({ envelope_id: E, name: "NDA" }), () => z.templates.send(T, { people: [] }), () => z.templates.bulkSend(T, { rows: [{ people: [] }] }), () => z.templates.createShareLink(T),
    () => z.verify(PDF), () => z.events.list(), () => z.webhookEndpoints.create({ url: "https://hooks.example.com", events: ["*"] }), () => z.webhookEndpoints.list(), () => z.webhookEndpoints.get(W),
    () => z.webhookEndpoints.update(W, { enabled: false }), () => z.webhookEndpoints.delete(W), () => z.webhookEndpoints.rollSecret(W), () => z.webhookEndpoints.test(W), () => z.webhookEndpoints.deliveries(W), () => z.webhookEndpoints.resendDelivery(D),
    () => z.testMode.mail(), () => z.testMode.clock({ hours: 72 }), () => z.testMode.deleteData(), () => z.usage.get(), () => z.team.get(), () => z.team.activity(), () => z.contacts.list(), () => z.contacts.create({ name: "A", email: "a@example.com" }), () => z.contacts.delete("c1"), () => z.brand.get(),
    // Documents organiser (23 Dec 2026): labels.
    () => z.labels.list(), () => z.labels.create({ name: "Leases" }), () => z.labels.update("lbl_" + "f".repeat(32), { color: "green" }), () => z.labels.delete("lbl_" + "f".repeat(32)), () => z.envelopes.setLabels(E, { add: ["lbl_" + "f".repeat(32)] }),
  ];
  const seen = new Set();
  for (const c of calls) {
    srv.requests.length = 0;
    await c();
    const r = srv.requests[0];
    const route = Object.values(OPERATIONS).find((o) => o.method === r.method && new RegExp(`^${o.path.replace(/\{[^}]+\}/g, "[^/]+")}$`).test(r.path));
    assert.ok(route, `${r.method} ${r.path} is in the document`);
    seen.add(`${route.method} ${route.path}`);
  }
  assert.deepEqual(Object.values(OPERATIONS).map((o) => `${o.method} ${o.path}`).filter((k) => !seen.has(k)), [], "every operation has a method");
  assert.ok(ERROR_CODES.includes("resource_missing"));
  assert.ok(WEBHOOK_EVENT_TYPES.includes("envelope.completed"));
});

test("request() reaches a route added later", async () => {
  srv.on(() => ({ body: { ok: true } }));
  const out = await client().request("POST", "/v1/something-new", { query: { a: 1 }, body: { b: 2 } });
  assert.deepEqual(out, { ok: true });
  assert.equal(srv.requests[0].query.a, "1");
  assert.ok(srv.requests[0].headers["idempotency-key"]);
});
