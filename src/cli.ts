/**
 * The zuvosign command line tool. The key comes from the environment only (ZUVOSIGN_API_KEY), never from a flag,
 * so it never lands in your shell history.
 *
 *   npx zuvosign send contract.pdf --to "Ana Silva <ana@example.com>"
 */
import { ZuvoSign } from "./client.js";
import { APIError, ZuvoSignError } from "./errors.js";
import { VERSION } from "./version.js";

const HELP = `zuvosign ${VERSION}: send documents for signature from the command line.

Usage:
  zuvosign send <file...> --to "Name <email>" [--to ...] [--title T] [--message M] [--draft] [--json]
  zuvosign status <envelope id> [--json]
  zuvosign list [--status sent] [--limit 10] [--json]
  zuvosign download <envelope id> [--file signed|original|audit_trail|zip] [--out path] [--overwrite]
  zuvosign verify <file> [--json]
  zuvosign whoami [--json]

The key comes from ZUVOSIGN_API_KEY (a test key starts with zs_test_). ZUVOSIGN_BASE_URL changes the API address.
send places one signature box and one date for each signer at the bottom of the last page, then sends.
Exit codes: 0 done, 1 the API refused or failed, 2 a usage error.`;

export interface Io {
  out: (s: string) => void;
  err: (s: string) => void;
  env: Record<string, string | undefined>;
  fetch?: typeof fetch;
}

class Usage extends Error {}

function parse(argv: string[]) {
  const pos: string[] = [];
  const flags: Record<string, string[]> = {};
  const bool = new Set(["draft", "json", "overwrite", "help", "version"]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-h") (flags.help ??= []).push("true");
    else if (a.startsWith("--")) {
      const [k, inline] = a.slice(2).split(/=(.*)/s, 2) as [string, string | undefined];
      if (bool.has(k)) (flags[k] ??= []).push("true");
      else {
        const v = inline ?? argv[++i];
        if (v === undefined) throw new Usage(`--${k} needs a value.`);
        (flags[k] ??= []).push(v);
      }
    } else pos.push(a);
  }
  return { pos, flags, one: (k: string) => flags[k]?.at(-1), has: (k: string) => !!flags[k] };
}

/** "Ana Silva <ana@example.com>" or "ana@example.com". */
export function person(s: string): { name: string; email: string } {
  const m = /^\s*(.*?)\s*<\s*([^<>\s]+@[^<>\s]+)\s*>\s*$/.exec(s);
  if (m) return { name: m[1] || m[2]!.split("@")[0]!, email: m[2]! };
  if (/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(s.trim())) return { name: s.trim().split("@")[0]!, email: s.trim() };
  throw new Usage(`"${s}" is not an address. Write "Name <name@example.com>".`);
}

/**
 * A signature box (180 x 44) with the date under it for each signer at the bottom of the page, two to a row when they
 * fit: the same layout as the Python tool. (The first version put the second column's date past the right edge, so
 * two signers on a Letter page were refused with field_bounds.)
 */
export function signerFields(pageSize: number[], page: number, recipientIds: string[]) {
  const M = 36, SW = 180, SH = 44, DW = 120, DH = 18, ROW = 76, GAP = 24;
  const [w = 612, h = 792] = pageSize;
  const cols = w >= 2 * SW + 2 * M + GAP ? 2 : 1;
  const colW = (w - 2 * M) / cols;
  const rows = Math.ceil(recipientIds.length / cols);
  if (M + rows * ROW > h * 0.6) throw new Usage(`${recipientIds.length} signers do not fit at the bottom of the last page. Use --draft and place the fields on zuvosign.com.`);
  return recipientIds.flatMap((id, i) => {
    const base = M + (rows - 1 - Math.floor(i / cols)) * ROW;
    const x = M + (i % cols) * colW;
    return [
      { recipient_id: id, type: "signature" as const, document: 0, page, x, y: base + DH + 4, width: SW, height: SH },
      { recipient_id: id, type: "date" as const, document: 0, page, x, y: base, width: DW, height: DH },
    ];
  });
}

export async function run(argv: string[], io: Io): Promise<number> {
  let a: ReturnType<typeof parse>;
  try {
    a = parse(argv);
  } catch (e) {
    io.err(`${(e as Error).message}\n\n${HELP}`);
    return 2;
  }
  const [cmd, ...rest] = a.pos;
  if (a.has("version")) return io.out(VERSION), 0;
  if (!cmd || a.has("help") || cmd === "help") return io.out(HELP), cmd || a.has("help") ? 0 : 2;
  const json = a.has("json");
  const show = (v: unknown, text: string) => io.out(json ? JSON.stringify(v, null, 2) : text);
  try {
    const zuvo = new ZuvoSign({ apiKey: io.env.ZUVOSIGN_API_KEY ?? io.env.ZUVOSIGN_KEY, baseUrl: io.env.ZUVOSIGN_BASE_URL, fetch: io.fetch });
    switch (cmd) {
      case "send": {
        if (!rest.length) throw new Usage("send needs at least one file.");
        const to = (a.flags.to ?? []).map(person);
        if (!to.length) throw new Usage('send needs --to "Name <email>".');
        if (to.length > 12) throw new Usage("At most 12 people from the command line. Use the SDK for more.");
        const draft = await zuvo.envelopes.create({ files: rest, title: a.one("title"), message: a.one("message"), recipients: to.map((p) => ({ ...p, role: "signer" as const })) });
        try {
          const doc = draft.documents[0]!;
          const fields = signerFields(doc.page_sizes[doc.page_count - 1] ?? [], doc.page_count, draft.recipients.map((r) => r.id));
          await zuvo.envelopes.setFields(draft.id, { fields });
          const out = a.has("draft") ? await zuvo.envelopes.get(draft.id) : await zuvo.envelopes.send(draft.id);
          show(out, `${out.id}  ${out.status}${out.held ? " (waiting for review)" : ""}  ${out.title}\n${out.recipients.map((r) => `  ${r.name} <${r.email}>  ${r.status}`).join("\n")}`);
        } catch (e) {
          // Nothing half made is left behind.
          await zuvo.envelopes.delete(draft.id).catch(() => undefined);
          throw e;
        }
        return 0;
      }
      case "status": {
        if (!rest[0]) throw new Usage("status needs an envelope id.");
        const e = await zuvo.envelopes.get(rest[0]);
        show(e, `${e.id}  ${e.status}  ${e.title}\n${e.recipients.map((r) => `  ${r.name} <${r.email}>  ${r.status}`).join("\n")}`);
        return 0;
      }
      case "list": {
        const limit = Number(a.one("limit") ?? 10);
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Usage("--limit is 1 to 100.");
        const page = await zuvo.envelopes.list({ limit, status: a.one("status") as never });
        show(page, page.data.map((e) => `${e.id}  ${e.status.padEnd(9)}  ${e.created_at.slice(0, 10)}  ${e.title}`).join("\n") || "No envelopes.");
        return 0;
      }
      case "download": {
        if (!rest[0]) throw new Usage("download needs an envelope id.");
        const file = (a.one("file") ?? "signed") as "signed" | "original" | "audit_trail" | "zip";
        if (!["signed", "original", "audit_trail", "zip"].includes(file)) throw new Usage("--file is signed, original, audit_trail or zip.");
        const outPath = a.one("out") ?? `${rest[0]}-${file}.${file === "zip" ? "zip" : "pdf"}`;
        const saved = await zuvo.envelopes.downloadTo(rest[0], outPath, { file, overwrite: a.has("overwrite") });
        show({ saved }, `Saved ${saved}`);
        return 0;
      }
      case "verify": {
        if (!rest[0]) throw new Usage("verify needs a file.");
        const r = await zuvo.verify(rest[0]);
        show(r, `${rest[0]}: ${r.overall}`);
        return 0;
      }
      case "whoami": {
        const u = await zuvo.usage.get();
        show(u, `${u.mode} key. ${u.month}: ${u.documents} of ${u.limits.documents_per_month} documents, ${u.calls} calls.`);
        return 0;
      }
      default:
        throw new Usage(`Unknown command "${cmd}".`);
    }
  } catch (e) {
    if (e instanceof Usage) {
      io.err(`${e.message}\n\n${HELP}`);
      return 2;
    }
    if (e instanceof APIError) {
      io.err(`${e.message}${e.param ? ` (${e.param})` : ""}${e.requestId ? `\nRequest id: ${e.requestId}` : ""}`);
      return 1;
    }
    if (e instanceof ZuvoSignError) {
      io.err(e.message);
      return e.constructor.name === "ConfigurationError" ? 2 : 1;
    }
    throw e;
  }
}
