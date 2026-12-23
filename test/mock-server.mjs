// A small local API for the unit tests: records every request and answers from a function the test sets.
import http from "node:http";

export async function mockServer() {
  const requests = [];
  let handler = () => ({ status: 200, body: {} });
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    const url = new URL(req.url, "http://localhost");
    const entry = { method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers, raw, text: raw.toString("utf8") };
    try {
      entry.json = JSON.parse(entry.text);
    } catch {
      entry.json = undefined;
    }
    requests.push(entry);
    const out = (await handler(entry, requests.length)) ?? { status: 200, body: {} };
    const headers = { "request-id": `req_test${requests.length}`, ...(out.headers ?? {}) };
    if (out.bytes) {
      res.writeHead(out.status ?? 200, { "content-type": "application/pdf", ...headers });
      return res.end(out.bytes);
    }
    const body = typeof out.body === "string" ? out.body : JSON.stringify(out.body ?? {});
    res.writeHead(out.status ?? 200, { "content-type": typeof out.body === "string" ? "text/html" : "application/json", ...headers });
    res.end(body);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  return {
    base: `http://127.0.0.1:${port}`,
    requests,
    on(fn) {
      handler = fn;
      requests.length = 0;
    },
    close: () => new Promise((r) => server.close(r)),
  };
}

export const KEY = "zs_test_" + "k".repeat(12) + "_" + "A".repeat(30);

export const errorBody = (type, code, message, param = null) => ({ error: { type, code, message, param, request_id: "req_abc", doc_url: `https://zuvosign.com/developers/docs/errors#${code}` } });

export function envelope(id = "env_" + "a".repeat(32), extra = {}) {
  return {
    id,
    object: "envelope",
    mode: "test",
    title: "Offer letter",
    status: "draft",
    held: false,
    scheduled_at: null,
    sequential: false,
    expires_in_days: 30,
    reminder_days: [3],
    created_at: "2026-12-23T10:00:00.000Z",
    sent_at: null,
    expires_at: null,
    completed_at: null,
    void_reason: null,
    sealed: false,
    external_id: null,
    metadata: {},
    documents: [{ index: 0, file_name: "offer.pdf", page_count: 2, page_sizes: [[612, 792], [612, 792]], sha256: "0".repeat(64), signed_sha256: null, signed_available: false }],
    recipients: [{ id: "rcp_" + "b".repeat(32), object: "recipient", name: "Ana Silva", email: "ana.silva@example.com", role: "signer", order: 1, status: "waiting", delivery: "email", language: null, is_turn: false, sent_at: null, viewed_at: null, signed_at: null, declined_at: null, decline_reason: null, delivery_problem: null }],
    fields: [],
    ...extra,
  };
}
