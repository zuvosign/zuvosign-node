import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mockServer, KEY, envelope, errorBody } from "./mock-server.mjs";
import { run, person } from "../dist/esm/cli.js";

let srv;
before(async () => (srv = await mockServer()));
after(async () => srv.close());
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zs-cli-"));
const pdf = path.join(dir, "contract.pdf");
fs.writeFileSync(pdf, "%PDF-1.7\n%%EOF\n");

async function cli(args, env = {}) {
  const out = [];
  const err = [];
  const code = await run(args, { out: (s) => out.push(s), err: (s) => err.push(s), env: { ZUVOSIGN_API_KEY: KEY, ZUVOSIGN_BASE_URL: srv.base, ...env } });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

test("send: a draft with the file and people, a box and a date per signer on the last page, then send", async () => {
  const E = "env_" + "a".repeat(32);
  srv.on((r) => {
    if (r.method === "POST" && r.path === "/v1/envelopes") {
      const two = envelope(E);
      two.recipients = [two.recipients[0], { ...two.recipients[0], id: "rcp_" + "c".repeat(32), name: "Jon Berg", email: "jon.berg@example.com" }];
      return { status: 201, body: two };
    }
    if (r.method === "PUT") return { body: envelope(E) };
    if (r.path.endsWith("/send")) return { body: envelope(E, { status: "sent" }) };
    return { status: 404, body: errorBody("invalid_request_error", "route_not_found", "No.") };
  });
  const r = await cli(["send", pdf, "--to", "Ana Silva <ana.silva@example.com>", "--to", "jon.berg@example.com", "--title", "Supply contract"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /env_a+\s+sent/);
  const [create, put, send] = srv.requests;
  assert.match(create.text, /filename="contract.pdf"/);
  const data = JSON.parse(/name="data"\r\n\r\n(.*)\r\n/.exec(create.text)[1]);
  assert.deepEqual(data.recipients, [{ name: "Ana Silva", email: "ana.silva@example.com", role: "signer" }, { name: "jon.berg", email: "jon.berg@example.com", role: "signer" }]);
  assert.equal(data.title, "Supply contract");
  assert.equal(put.json.fields.length, 4);
  assert.deepEqual(put.json.fields.map((f) => [f.type, f.page]), [["signature", 2], ["date", 2], ["signature", 2], ["date", 2]]);
  assert.equal(put.json.fields[2].x > put.json.fields[0].x, true, "second signer in the second column");
  assert.equal(send.path, `/v1/envelopes/${E}/send`);
});

test("send --draft stops before sending; a failure deletes the half made draft", async () => {
  const E = "env_" + "a".repeat(32);
  srv.on((r) => (r.method === "POST" && r.path === "/v1/envelopes" ? { status: 201, body: envelope(E) } : r.method === "GET" ? { body: envelope(E) } : r.method === "PUT" ? { body: envelope(E) } : { body: {} }));
  const d = await cli(["send", pdf, "--to", "ana.silva@example.com", "--draft", "--json"]);
  assert.equal(d.code, 0);
  assert.equal(JSON.parse(d.out).status, "draft");
  assert.ok(!srv.requests.some((r) => r.path.endsWith("/send")));
  srv.on((r) => (r.method === "POST" && r.path === "/v1/envelopes" ? { status: 201, body: envelope(E) } : r.method === "PUT" ? { status: 400, body: errorBody("invalid_request_error", "parameter_invalid", "fields[0].x: Too big", "fields[0].x") } : { body: {} }));
  const f = await cli(["send", pdf, "--to", "ana.silva@example.com"]);
  assert.equal(f.code, 1);
  assert.match(f.err, /\[400\] fields\[0\]\.x: Too big \(fields\[0\]\.x\)\nRequest id: req_abc/);
  assert.equal(srv.requests.at(-1).method, "DELETE");
});

test("usage errors exit 2, API errors exit 1, the key is never a flag", async () => {
  assert.equal((await cli(["send", pdf])).code, 2);
  assert.equal((await cli(["send", pdf, "--to", "not an address"])).code, 2);
  assert.equal((await cli(["frobnicate"])).code, 2);
  assert.equal((await cli(["status"], {})).code, 2);
  assert.equal((await cli(["whoami"], { ZUVOSIGN_API_KEY: "" })).code, 2);
  assert.equal((await cli(["--help"])).code, 0);
  srv.on(() => ({ status: 401, body: errorBody("authentication_error", "invalid_api_key", "That key is not one we know.") }));
  const r = await cli(["whoami"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /^\[401\] That key is not one we know\./);
  assert.ok(!r.err.includes(KEY));
});

test("status, list, verify, download and whoami", async () => {
  const E = "env_" + "a".repeat(32);
  srv.on((r) => {
    if (r.path === "/v1/usage") return { body: { object: "usage", mode: "test", month: "2026-12", documents: 3, calls: 40, limits: { documents_per_month: 200 } } };
    if (r.path === "/v1/verify") return { body: { object: "verification", overall: "intact", report: {} } };
    if (r.path.endsWith("/download")) return { bytes: Buffer.from("%PDF-signed") };
    if (r.path === "/v1/envelopes") return { body: { object: "list", data: [envelope(E, { status: "sent" })], has_more: false, next_cursor: null } };
    return { body: envelope(E, { status: "completed" }) };
  });
  assert.match((await cli(["status", E])).out, /completed/);
  assert.match((await cli(["list", "--status", "sent"])).out, /sent/);
  assert.equal(srv.requests.at(-1).query.status, "sent");
  assert.match((await cli(["verify", pdf])).out, /intact/);
  assert.match((await cli(["whoami"])).out, /test key\. 2026-12: 3 of 200 documents, 40 calls\./);
  const out = path.join(dir, "signed.pdf");
  assert.equal((await cli(["download", E, "--out", out])).code, 0);
  assert.equal(fs.readFileSync(out, "utf8"), "%PDF-signed");
  assert.equal((await cli(["download", E, "--out", out])).code, 2, "no silent overwrite");
  assert.equal((await cli(["download", E, "--file", "everything"])).code, 2);
});

test("person() reads both address forms", () => {
  assert.deepEqual(person("Ana Silva <ana@example.com>"), { name: "Ana Silva", email: "ana@example.com" });
  assert.deepEqual(person("ana@example.com"), { name: "ana", email: "ana@example.com" });
  assert.throws(() => person("ana"));
});

test("the installed bin runs (npx zuvosign --version)", () => {
  const bin = fileURLToPath(new URL("../bin/zuvosign.mjs", import.meta.url));
  const r = spawnSync(process.execPath, [bin, "--version"], { encoding: "utf8" });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^\d+\.\d+\.\d+/);
});

test("send's fields stay on the page for two columns of signers (Letter and A4)", async () => {
  const { signerFields } = await import("../dist/esm/cli.js");
  for (const [w, h] of [[612, 792], [595, 842]]) {
    const f = signerFields([w, h], 1, ["rcp_1", "rcp_2", "rcp_3", "rcp_4"]);
    assert.equal(f.length, 8);
    for (const x of f) assert.ok(x.x >= 36 && x.x + x.width <= w - 36 && x.y >= 36 && x.y + x.height <= h, JSON.stringify(x));
  }
  assert.throws(() => signerFields([300, 400], 1, Array.from({ length: 12 }, (_, i) => `rcp_${i}`)), /do not fit/);
});
