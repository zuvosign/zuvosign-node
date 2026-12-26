#!/usr/bin/env node
/**
 * Builds the `zuvosign` command as one file that runs without Node.js installed (a Node.js single executable
 * application), for the Homebrew formula and the winget package.
 *
 *   npm run build && node scripts/build-binary.mjs [--target linux-x64] [--node <node binary>] [--out binaries]
 *
 * The target defaults to this machine. The Node.js binary that is copied must be the same version as the Node.js that
 * runs this script (the preparation blob is tied to the version); the release workflow (binaries.yml) builds each
 * target on its own system, so it always is. On macOS the copy is signed again ad hoc after the injection, which
 * Apple silicon needs to run it at all.
 *
 * Steps: the CommonJS build in dist/cjs is put into one script (a small module table, no bundler needed: the SDK has
 * no runtime dependencies), Node makes the blob from it, postject puts the blob into a copy of the node binary, and
 * the result goes into zuvosign-<version>-<target>.tar.gz (zip for Windows) with the licence. The archive's SHA-256
 * is printed, and written beside it as <archive>.sha256.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/** zlib.crc32 came with Node 20.15; older versions get the same sum from here. */
const crc32 = zlib.crc32 ?? ((data) => {
  let c = ~0;
  for (const byte of data) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return ~c >>> 0;
});

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const TARGETS = ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64", "win-x64"];
const FUSE = "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2";

/** Every .js file of dist/cjs in one CommonJS script that needs only Node's own modules. */
export function bundle(dir = path.join(root, "dist/cjs"), entry = "cli.js") {
  const files = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".js")) files.push(p);
    }
  })(dir);
  files.sort();
  const id = (p) => path.relative(dir, p).split(path.sep).join("/");
  const mods = files.map((f) => `${JSON.stringify(id(f))}: function (module, exports, require) {\n${fs.readFileSync(f, "utf8").replace(/^#!.*\n/, "").replace(/\n\/\/# sourceMappingURL=.*$/m, "")}\n}`);
  return `"use strict";
// The zuvosign command, made by scripts/build-binary.mjs from the SDK's CommonJS build. Do not edit.
const __mods = {
${mods.join(",\n")}
};
const __cache = {};
const __node = require;
function __load(from, spec) {
  if (!spec.startsWith(".")) return __node(spec);
  const base = from.includes("/") ? from.slice(0, from.lastIndexOf("/") + 1) : "";
  const parts = [];
  for (const s of (base + spec).split("/")) {
    if (s === "..") parts.pop();
    else if (s !== "." && s !== "") parts.push(s);
  }
  let key = parts.join("/");
  if (!__mods[key] && __mods[key + ".js"]) key += ".js";
  if (!__mods[key] && __mods[key + "/index.js"]) key += "/index.js";
  if (!__mods[key]) throw new Error("zuvosign: missing module " + key);
  if (__cache[key]) return __cache[key].exports;
  const module = (__cache[key] = { exports: {} });
  __mods[key](module, module.exports, (s) => __load(key, s));
  return module.exports;
}
const { run } = __load("", "./${entry}");
run(process.argv.slice(2), { out: (s) => console.log(s), err: (s) => console.error(s), env: process.env }).then(
  (code) => process.exit(code),
  (e) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  },
);
`;
}

/** A zip of files (deflate), with fixed dates so the same files give the same bytes. Windows opens it natively. */
export function zip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  const DOS_TIME = 0;
  const DOS_DATE = (1 << 5) | 1; // 1980-01-01
  for (const { name, data } of entries) {
    const n = Buffer.from(name, "utf8");
    const packed = zlib.deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0x0800, 6);
    head.writeUInt16LE(8, 8);
    head.writeUInt16LE(DOS_TIME, 10);
    head.writeUInt16LE(DOS_DATE, 12);
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(packed.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(n.length, 26);
    head.writeUInt16LE(0, 28);
    locals.push(head, n, packed);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(0x031e, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(8, 10);
    c.writeUInt16LE(DOS_TIME, 12);
    c.writeUInt16LE(DOS_DATE, 14);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(packed.length, 20);
    c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE((0o100755 << 16) >>> 0, 38);
    c.writeUInt32LE(offset, 42);
    centrals.push(c, n);
    offset += head.length + n.length + packed.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

function args() {
  const a = process.argv.slice(2);
  const get = (k, d) => {
    const i = a.indexOf(`--${k}`);
    return i >= 0 ? a[i + 1] : d;
  };
  const here = `${process.platform === "win32" ? "win" : process.platform}-${process.arch}`;
  return { target: get("target", here), node: get("node", process.execPath), out: path.resolve(get("out", path.join(root, "binaries"))) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { target, node, out } = args();
  if (!TARGETS.includes(target)) throw new Error(`--target is one of ${TARGETS.join(", ")}`);
  if (!fs.existsSync(path.join(root, "dist/cjs/cli.js"))) throw new Error("Run npm run build first.");
  const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
  const win = target.startsWith("win");
  const mac = target.startsWith("darwin");
  const work = path.join(out, `work-${target}`);
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });

  const main = path.join(work, "zuvosign.cjs");
  fs.writeFileSync(main, bundle());
  // The script must run on its own before it goes into the binary.
  execFileSync(process.execPath, [main, "--version"], { stdio: "pipe" });
  fs.writeFileSync(path.join(work, "sea-config.json"), JSON.stringify({ main, output: path.join(work, "sea-prep.blob"), disableExperimentalSEAWarning: true, useSnapshot: false, useCodeCache: false }));
  execFileSync(process.execPath, ["--experimental-sea-config", path.join(work, "sea-config.json")], { stdio: "inherit" });

  const exe = path.join(work, win ? "zuvosign.exe" : "zuvosign");
  fs.copyFileSync(node, exe);
  fs.chmodSync(exe, 0o755);
  if (mac && process.platform === "darwin") execFileSync("codesign", ["--remove-signature", exe], { stdio: "inherit" });
  const postject = path.join(root, "node_modules/postject/dist/cli.js");
  execFileSync(process.execPath, [postject, exe, "NODE_SEA_BLOB", path.join(work, "sea-prep.blob"), "--sentinel-fuse", FUSE, ...(mac ? ["--macho-segment-name", "NODE_SEA"] : [])], { stdio: "inherit" });
  if (mac && process.platform === "darwin") execFileSync("codesign", ["--sign", "-", exe], { stdio: "inherit" });

  // The archive: the binary and the licence, nothing else.
  const stage = path.join(work, "stage");
  fs.mkdirSync(stage);
  fs.copyFileSync(exe, path.join(stage, path.basename(exe)));
  fs.copyFileSync(path.join(root, "LICENSE"), path.join(stage, "LICENSE"));
  const name = `zuvosign-${version}-${target}.${win ? "zip" : "tar.gz"}`;
  const archive = path.join(out, name);
  fs.rmSync(archive, { force: true });
  if (win) {
    fs.writeFileSync(archive, zip([{ name: "zuvosign.exe", data: fs.readFileSync(exe) }, { name: "LICENSE", data: fs.readFileSync(path.join(root, "LICENSE")) }]));
    // winget installs the program itself (a portable package), so it is published on its own too.
    const plain = path.join(out, `zuvosign-${version}-${target}.exe`);
    fs.copyFileSync(exe, plain);
    const s = crypto.createHash("sha256").update(fs.readFileSync(plain)).digest("hex");
    fs.writeFileSync(`${plain}.sha256`, `${s}  ${path.basename(plain)}\n`);
    console.log(`${s}  ${path.basename(plain)}`);
  } else execFileSync("tar", ["-c", "-z", "-f", archive, "-C", stage, "zuvosign", "LICENSE"], { stdio: "inherit" });
  const sum = crypto.createHash("sha256").update(fs.readFileSync(archive)).digest("hex");
  fs.writeFileSync(`${archive}.sha256`, `${sum}  ${name}\n`);
  console.log(`${sum}  ${name}`);
}
