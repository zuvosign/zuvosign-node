#!/usr/bin/env node
// The zuvosign command. The key comes from ZUVOSIGN_API_KEY only.
import { run } from "../dist/esm/cli.js";

run(process.argv.slice(2), { out: (s) => console.log(s), err: (s) => console.error(s), env: process.env }).then(
  (code) => process.exit(code),
  (e) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  },
);
