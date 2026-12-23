// Marks dist/cjs as CommonJS and makes the command line tool executable.
import fs from "node:fs";
fs.writeFileSync(new URL("../dist/cjs/package.json", import.meta.url), JSON.stringify({ type: "commonjs" }) + "\n");
fs.chmodSync(new URL("../bin/zuvosign.mjs", import.meta.url), 0o755);
