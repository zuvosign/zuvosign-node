import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

test("every example parses and imports only the package", () => {
  const dir = fileURLToPath(new URL("../examples/", import.meta.url));
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".mjs"));
  assert.ok(files.length >= 5);
  for (const f of files) {
    const r = spawnSync(process.execPath, ["--check", dir + f], { encoding: "utf8" });
    assert.equal(r.status, 0, `${f}: ${r.stderr}`);
    const imports = [...fs.readFileSync(dir + f, "utf8").matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
    assert.ok(imports.every((i) => i === "@zuvosign/sdk" || i.startsWith("node:")), `${f} imports ${imports}`);
  }
});

test("an example runs against a local API through the package's own name", async () => {
  const { mockServer, KEY } = await import("./mock-server.mjs");
  const srv = await mockServer();
  srv.on(() => ({ body: { object: "verification", overall: "intact", report: {} } }));
  // spawn, not spawnSync: the local API runs in this process and must keep answering.
  const r = await new Promise((resolve) => {
    const p = spawn(process.execPath, [fileURLToPath(new URL("../examples/verify-file.mjs", import.meta.url)), fileURLToPath(new URL("../package.json", import.meta.url))], { env: { PATH: process.env.PATH, ZUVOSIGN_API_KEY: KEY, ZUVOSIGN_BASE_URL: srv.base } });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    p.on("close", (status) => resolve({ status, stdout, stderr }));
  });
  await srv.close();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Overall: intact/);
});
