// The binary build helpers and the Homebrew and winget renderers.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { bundle, zip } from "../scripts/build-binary.mjs";
import { formula, winget, readSums } from "../scripts/packages.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
const SUMS = ["darwin-arm64.tar.gz", "darwin-x64.tar.gz", "linux-arm64.tar.gz", "linux-x64.tar.gz", "win-x64.zip", "win-x64.exe"].map((t, i) => `${String(i + 1).repeat(64)}  zuvosign-1.2.3-${t}`).join("\n");

test("the one file script runs on its own with only Node's modules", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zs-bundle-"));
  const f = path.join(dir, "zuvosign.cjs");
  fs.writeFileSync(f, bundle());
  assert.equal(execFileSync(process.execPath, [f, "--version"], { encoding: "utf8" }).trim(), version);
  let err;
  try {
    execFileSync(process.execPath, [f, "whoami"], { encoding: "utf8", env: { PATH: process.env.PATH }, stdio: "pipe" });
  } catch (e) {
    err = e;
  }
  assert.equal(err.status, 2);
  assert.match(String(err.stderr), /ZUVOSIGN_API_KEY/);
});

test("zip: readable entries with the right bytes and fixed dates", () => {
  const a = Buffer.from("hello zuvosign\n".repeat(50));
  const z = zip([{ name: "zuvosign.exe", data: a }, { name: "LICENSE", data: Buffer.from("MIT") }]);
  assert.equal(z.readUInt32LE(0), 0x04034b50);
  const nameLen = z.readUInt16LE(26);
  const size = z.readUInt32LE(18);
  const body = z.subarray(30 + nameLen, 30 + nameLen + size);
  assert.deepEqual(zlib.inflateRawSync(body), a);
  assert.equal(z.readUInt32LE(z.length - 22), 0x06054b50);
  assert.equal(z.readUInt16LE(z.length - 12), 2);
  assert.deepEqual(zip([{ name: "x", data: a }]), zip([{ name: "x", data: a }]));
});

test("the formula takes each system's own checksum; a missing checksum stops it", () => {
  const sums = readSums(SUMS);
  const rb = formula({ version: "1.2.3", sums });
  assert.match(rb, /^class Zuvosign < Formula$/m);
  assert.match(rb, /url "https:\/\/github\.com\/zuvosign\/zuvosign-node\/releases\/download\/v1\.2\.3\/zuvosign-1\.2\.3-darwin-arm64\.tar\.gz"\n      sha256 "1{64}"/);
  assert.match(rb, /linux-x64\.tar\.gz"\n      sha256 "4{64}"/);
  assert.doesNotMatch(rb, /^\s+version /m);
  delete sums["zuvosign-1.2.3-linux-arm64.tar.gz"];
  assert.throws(() => formula({ version: "1.2.3", sums }), /No checksum for zuvosign-1\.2\.3-linux-arm64\.tar\.gz/);
});

test("winget: three files in the right folder, the installer's checksum in capitals, a release date required", () => {
  const files = winget({ version: "1.2.3", sums: readSums(SUMS), date: "2027-01-15" });
  assert.deepEqual(Object.keys(files).sort(), ["manifests/z/ZuvoSign/CLI/1.2.3/ZuvoSign.CLI.installer.yaml", "manifests/z/ZuvoSign/CLI/1.2.3/ZuvoSign.CLI.locale.en-US.yaml", "manifests/z/ZuvoSign/CLI/1.2.3/ZuvoSign.CLI.yaml"]);
  assert.match(files["manifests/z/ZuvoSign/CLI/1.2.3/ZuvoSign.CLI.installer.yaml"], /InstallerSha256: 6{64}\n/);
  assert.match(files["manifests/z/ZuvoSign/CLI/1.2.3/ZuvoSign.CLI.installer.yaml"], /InstallerType: portable\nCommands:\n- zuvosign\n/);
  assert.throws(() => winget({ version: "1.2.3", sums: readSums(SUMS) }), /--date/);
});
