import { ConfigurationError } from "./errors.js";

/** The API takes files up to 50 MB each, at most 10 in one call. */
export const MAX_FILE_BYTES: number = 50 * 1024 * 1024;
export const MAX_FILES = 10;

/**
 * A file to send: a path on disk, a file: URL, bytes (Buffer, Uint8Array, ArrayBuffer), a Blob or File, a Node
 * stream or any async iterable of bytes, or { data, name } to give bytes a name.
 */
export type FileInput =
  | string
  | URL
  | Uint8Array
  | ArrayBuffer
  | Blob
  | AsyncIterable<Uint8Array | string>
  | { data: Uint8Array | ArrayBuffer | Blob | AsyncIterable<Uint8Array | string>; name?: string };

export interface PreparedFile {
  blob: Blob;
  name: string;
}

const isBlob = (x: unknown): x is Blob => typeof Blob !== "undefined" && x instanceof Blob;
const isIterable = (x: unknown): x is AsyncIterable<Uint8Array | string> => !!x && typeof (x as AsyncIterable<unknown>)[Symbol.asyncIterator] === "function";
const baseName = (p: string) => p.split(/[\\/]/).pop() || "document.pdf";

async function collect(it: AsyncIterable<Uint8Array | string>): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of it) {
    const c = typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk;
    size += c.byteLength;
    if (size > MAX_FILE_BYTES) throw new ConfigurationError("A file is larger than 50 MB, the most the API takes.");
    parts.push(c);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

function blobOf(bytes: Uint8Array | ArrayBuffer): Blob {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return new Blob([u as Uint8Array<ArrayBuffer>]);
}

export async function prepareFile(input: FileInput): Promise<PreparedFile> {
  let out: PreparedFile;
  if (typeof input === "string" || (input instanceof URL && input.protocol === "file:")) {
    const fs = await import("node:fs/promises");
    const p = typeof input === "string" ? input : (await import("node:url")).fileURLToPath(input);
    const info = await fs.stat(p).catch(() => null);
    if (!info?.isFile()) throw new ConfigurationError(`There is no file at ${p}.`);
    if (info.size > MAX_FILE_BYTES) throw new ConfigurationError(`${p} is larger than 50 MB, the most the API takes.`);
    out = { blob: blobOf(await fs.readFile(p)), name: baseName(p) };
  } else if (input instanceof URL) {
    throw new ConfigurationError("Give a file on disk, bytes, a Blob or a stream. The SDK does not fetch web addresses.");
  } else if (input instanceof Uint8Array || input instanceof ArrayBuffer) {
    out = { blob: blobOf(input), name: "document.pdf" };
  } else if (isBlob(input)) {
    out = { blob: input, name: (input as Blob & { name?: string }).name || "document.pdf" };
  } else if (isIterable(input)) {
    const path = (input as { path?: unknown }).path; // fs.createReadStream keeps its path
    out = { blob: blobOf(await collect(input)), name: typeof path === "string" ? baseName(path) : "document.pdf" };
  } else if (input && typeof input === "object" && "data" in input) {
    const inner = await prepareFile(input.data as FileInput);
    out = { blob: inner.blob, name: input.name || inner.name };
  } else {
    throw new ConfigurationError("A file is a path, bytes, a Blob, a stream, or { data, name }.");
  }
  if (out.blob.size > MAX_FILE_BYTES) throw new ConfigurationError(`${out.name} is larger than 50 MB, the most the API takes.`);
  return out;
}

export async function prepareFiles(input: FileInput | FileInput[] | undefined): Promise<PreparedFile[]> {
  if (input === undefined) return [];
  const list = Array.isArray(input) ? input : [input];
  if (list.length > MAX_FILES) throw new ConfigurationError(`At most ${MAX_FILES} files in one call.`);
  const out: PreparedFile[] = [];
  for (const f of list) out.push(await prepareFile(f));
  return out;
}

/** The multipart body the API reads: each file in a part named "file", the JSON in a part named "data". */
export function multipart(files: PreparedFile[], data: unknown): () => FormData {
  return () => {
    const fd = new FormData();
    for (const f of files) fd.append("file", f.blob, f.name);
    if (data !== undefined) fd.append("data", JSON.stringify(data));
    return fd;
  };
}

/** Writes bytes to a file. Refuses to replace a file unless overwrite is true. */
export async function saveBytes(bytes: Uint8Array, target: string, overwrite = false): Promise<string> {
  const fs = await import("node:fs/promises");
  await fs.writeFile(target, bytes, { flag: overwrite ? "w" : "wx" }).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "EEXIST") throw new ConfigurationError(`${target} already exists. Choose another name, or pass overwrite: true.`);
    throw err;
  });
  return target;
}
