import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

test("the generated types and operations match openapi.json (and the API's own copy, inside the ZuvoSign repository)", () => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL("../scripts/generate.mjs", import.meta.url)), "--check"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});

test("the package version and the SDK's VERSION agree", async () => {
  const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const { VERSION } = await import("../dist/esm/index.js");
  assert.equal(VERSION, pkg.version);
});
