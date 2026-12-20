/**
 * ZIP writing, by hand, in the browser.
 *
 * "Batch rename and download as ZIP" needs to bundle a few hundred exported
 * images into one file. Pulling in a zip library for that would be silly when
 * every browser we target already ships a DEFLATE encoder behind
 * `CompressionStream("deflate-raw")` — the only thing missing is the container,
 * and the container is a few hundred bytes of little-endian structs.
 *
 * Layout written here (the classic one, no ZIP64):
 *
 *   [local header + data] * n   [central directory header] * n   [EOCD]
 *
 * Memory: each entry is streamed. We read the source Blob chunk by chunk to
 * compute its CRC-32, push the same chunks through the deflate stream, and turn
 * the result straight back into a Blob. The archive is assembled as an array of
 * BlobParts and only becomes bytes when the browser writes it to disk, so a
 * 100 MB photo never exists twice as a JS array.
 */

export type ZipEntry = {
  name: string;
  blob: Blob;
  /** Stored as the entry's modification time. Defaults to now. */
  date?: Date;
};

export type ZipOptions = {
  /** `false` forces stored (method 0). Default true, when the browser can. */
  compress?: boolean;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
};

/* ---------------------------------------------------------------------------
   CRC-32

   The table is 1 KB and most sessions never build a zip, so it is made on
   first use rather than at import time.
--------------------------------------------------------------------------- */

let CRC_TABLE: Uint32Array | null = null;

function crcTable(): Uint32Array {
  if (CRC_TABLE) return CRC_TABLE;
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  CRC_TABLE = t;
  return t;
}

/** Running CRC-32. Seed with 0 and finish with `crcFinish`. */
function crcUpdate(crc: number, bytes: Uint8Array): number {
  const t = crcTable();
  let c = (crc ^ 0xffffffff) >>> 0;
  for (let i = 0; i < bytes.length; i++) c = (t[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)) >>> 0;
  return (c ^ 0xffffffff) >>> 0;
}

/* ---------------------------------------------------------------------------
   Little-endian struct helpers
--------------------------------------------------------------------------- */

class ByteWriter {
  /* Pinned to a real ArrayBuffer (not SharedArrayBuffer) so the result is
     directly usable as a BlobPart. */
  private buf: Uint8Array<ArrayBuffer>;
  private view: DataView;
  private at = 0;

  constructor(size: number) {
    this.buf = new Uint8Array(new ArrayBuffer(size));
    this.view = new DataView(this.buf.buffer);
  }

  u16(v: number) {
    this.view.setUint16(this.at, v & 0xffff, true);
    this.at += 2;
  }

  u32(v: number) {
    this.view.setUint32(this.at, v >>> 0, true);
    this.at += 4;
  }

  bytes(b: Uint8Array) {
    this.buf.set(b, this.at);
    this.at += b.length;
  }

  done(): Uint8Array<ArrayBuffer> {
    return this.buf;
  }
}

/** MS-DOS packed date/time, which is what the format has always used. */
function dosDateTime(d: Date): { time: number; date: number } {
  // Pre-1980 cannot be represented; clamp rather than write garbage.
  const year = Math.max(1980, d.getFullYear());
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

/* ---------------------------------------------------------------------------
   Names
--------------------------------------------------------------------------- */

const UTF8 = new TextEncoder();

/**
 * Make a name safe to extract. A zip can name any path it likes, including
 * `../../etc/thing`, and some extractors obey; we never want an archive we
 * produced to write outside its own folder.
 */
function sanitiseName(name: string): string {
  const cleaned = name
    .replace(/\\/g, "/") // Windows separators are not path separators in a zip
    .split("/")
    .filter((part) => part !== "" && part !== "." && part !== "..")
    .join("/");
  // Control characters confuse some extractors and shells.
  return cleaned.replace(/[\u0000-\u001f\u007f]/g, "_") || "file";
}

/** Split "a/b/shot.png" into ["a/b/shot", ".png"]. Dotfiles keep their dot. */
function splitExt(name: string): [string, string] {
  const slash = name.lastIndexOf("/");
  const dot = name.lastIndexOf(".");
  if (dot <= slash + 1) return [name, ""];
  return [name.slice(0, dot), name.slice(dot)];
}

/**
 * De-duplicate names so "shot.png" twice becomes "shot.png" and "shot (2).png".
 * Comparison is case-insensitive because the archive may well be unpacked on a
 * case-insensitive filesystem, where two "differing" names would collide.
 */
export function uniqueNames(names: string[]): string[] {
  const taken = new Set<string>();
  const out: string[] = [];
  for (const raw of names) {
    const name = raw || "file";
    const key = name.toLowerCase();
    if (!taken.has(key)) {
      taken.add(key);
      out.push(name);
      continue;
    }
    const [stem, ext] = splitExt(name);
    let n = 2;
    let candidate = `${stem} (${n})${ext}`;
    while (taken.has(candidate.toLowerCase())) {
      n++;
      candidate = `${stem} (${n})${ext}`;
    }
    taken.add(candidate.toLowerCase());
    out.push(candidate);
  }
  return out;
}

export type RenamePattern = {
  /** May contain the tokens {n}, {name} and {ext}. */
  base: string;
  /** First number for {n}. Default 1. */
  start?: number;
  /** Zero-pad {n} to this width. Default: enough for the highest number. */
  pad?: number;
  /** Append the original stem when `base` does not mention {name}. */
  keepOriginal?: boolean;
};

/**
 * Expand a batch-rename pattern. Tokens: {n} index, {name} original stem,
 * {ext} original extension (with its dot).
 *
 * A base that mentions neither {n} nor {name} would give every file the same
 * name, so the index is appended for it; likewise a missing {ext} is appended,
 * because dropping the extension would break the download. The result is run
 * through `uniqueNames`, so a pattern can never produce a clashing set.
 */
export function applyRename(names: string[], pattern: RenamePattern): string[] {
  const start = pattern.start ?? 1;
  const last = start + Math.max(0, names.length - 1);
  const pad = pattern.pad ?? String(Math.max(1, last)).length;

  let base = pattern.base.trim() || "{name}";
  if (!base.includes("{name}") && pattern.keepOriginal) base = `${base}-{name}`;
  if (!base.includes("{n}") && !base.includes("{name}")) base = `${base}-{n}`;
  if (!base.includes("{ext}")) base = `${base}{ext}`;

  const out = names.map((original, i) => {
    const safe = sanitiseName(original);
    const [stem, ext] = splitExt(safe);
    const n = String(start + i).padStart(pad, "0");
    const expanded = base
      .replace(/\{n\}/g, n)
      .replace(/\{name\}/g, stem)
      .replace(/\{ext\}/g, ext);
    return sanitiseName(expanded);
  });

  return uniqueNames(out);
}

/* ---------------------------------------------------------------------------
   Compression
--------------------------------------------------------------------------- */

type CompressionStreamLike = {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
};

type CompressionStreamCtor = new (format: string) => CompressionStreamLike;

/**
 * Feature-detect rather than assume: `CompressionStream` is absent in older
 * Safari and in non-secure contexts of some engines, and a stored zip is far
 * better than a thrown error.
 */
function compressionStream(): CompressionStreamCtor | null {
  const ctor = (globalThis as { CompressionStream?: CompressionStreamCtor }).CompressionStream;
  return typeof ctor === "function" ? ctor : null;
}

function abortIfNeeded(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException("Zip creation aborted", "AbortError");
}

type EntryBody = {
  crc: number;
  size: number; // uncompressed
  csize: number; // compressed, == size when stored
  method: 0 | 8;
  data: Blob;
};

/**
 * Read one source blob once: CRC it, and (optionally) deflate it on the way
 * past. The deflate output is collected as chunks and handed to a Blob right
 * away so the chunk array can be released.
 */
async function buildBody(blob: Blob, ctor: CompressionStreamCtor | null, signal?: AbortSignal): Promise<EntryBody> {
  let crc = 0;
  let size = 0;

  if (!ctor) {
    // Stored: still need the CRC, so stream through just for that.
    const reader = blob.stream().getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      abortIfNeeded(signal);
      const chunk = value as Uint8Array;
      crc = crcUpdate(crc, chunk);
      size += chunk.length;
    }
    return { crc, size, csize: size, method: 0, data: blob };
  }

  const cs = new ctor("deflate-raw");
  const writer = cs.writable.getWriter();
  const chunks: Uint8Array[] = [];
  let csize = 0;

  // Drain concurrently: writer.write() backpressures until the output moves.
  const draining = (async () => {
    const reader = cs.readable.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      csize += value.length;
    }
  })();

  try {
    const reader = blob.stream().getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      abortIfNeeded(signal);
      const chunk = value as Uint8Array;
      crc = crcUpdate(crc, chunk);
      size += chunk.length;
      await writer.write(chunk);
    }
    await writer.close();
  } catch (err) {
    await writer.abort(err).catch(() => undefined);
    throw err;
  }
  await draining;

  const data = new Blob(chunks as BlobPart[]);
  chunks.length = 0;

  // Incompressible input (JPEG, PNG, already-zipped) can come out larger.
  // Storing it is both smaller and faster to unpack.
  if (csize >= size) return { crc, size, csize: size, method: 0, data: blob };
  return { crc, size, csize, method: 8, data };
}

/* ---------------------------------------------------------------------------
   The archive
--------------------------------------------------------------------------- */

const MAX_ENTRIES = 0xffff; // EOCD counts entries in 16 bits
const MAX_SIZE = 0xffffffff; // sizes and offsets are 32-bit without ZIP64

type Central = {
  nameBytes: Uint8Array;
  body: EntryBody;
  time: number;
  date: number;
  offset: number;
};

export async function makeZip(entries: ZipEntry[], opts: ZipOptions = {}): Promise<Blob> {
  const { onProgress, signal } = opts;
  abortIfNeeded(signal);

  if (entries.length > MAX_ENTRIES) {
    throw new RangeError(`A zip here holds at most ${MAX_ENTRIES} files (got ${entries.length}).`);
  }

  const ctor = opts.compress === false ? null : compressionStream();
  const names = uniqueNames(entries.map((e) => sanitiseName(e.name)));

  const parts: BlobPart[] = [];
  const central: Central[] = [];
  let offset = 0;
  const total = entries.length;
  onProgress?.(0, total);

  for (let i = 0; i < entries.length; i++) {
    abortIfNeeded(signal);
    const entry = entries[i];
    const nameBytes = UTF8.encode(names[i]);
    const body = await buildBody(entry.blob, ctor, signal);

    if (body.size > MAX_SIZE || body.csize > MAX_SIZE || offset > MAX_SIZE) {
      throw new RangeError("File or archive is too large for a non-ZIP64 archive (4 GB limit).");
    }

    const { time, date } = dosDateTime(entry.date ?? new Date());

    const head = new ByteWriter(30 + nameBytes.length);
    head.u32(0x04034b50); // local file header
    head.u16(20); // version needed: 2.0
    head.u16(0x0800); // bit 11: the name below is UTF-8
    head.u16(body.method);
    head.u16(time);
    head.u16(date);
    head.u32(body.crc);
    head.u32(body.csize);
    head.u32(body.size);
    head.u16(nameBytes.length);
    head.u16(0); // no extra field
    head.bytes(nameBytes);

    parts.push(head.done());
    parts.push(body.data);
    central.push({ nameBytes, body, time, date, offset });
    offset += 30 + nameBytes.length + body.csize;

    onProgress?.(i + 1, total);
  }

  abortIfNeeded(signal);

  const cdStart = offset;
  let cdSize = 0;
  for (const c of central) {
    const w = new ByteWriter(46 + c.nameBytes.length);
    w.u32(0x02014b50); // central directory file header
    w.u16(20); // version made by
    w.u16(20); // version needed
    w.u16(0x0800); // UTF-8 name
    w.u16(c.body.method);
    w.u16(c.time);
    w.u16(c.date);
    w.u32(c.body.crc);
    w.u32(c.body.csize);
    w.u32(c.body.size);
    w.u16(c.nameBytes.length);
    w.u16(0); // extra
    w.u16(0); // comment
    w.u16(0); // disk number
    w.u16(0); // internal attributes
    w.u32(0); // external attributes
    w.u32(c.offset); // where its local header starts
    w.bytes(c.nameBytes);
    parts.push(w.done());
    cdSize += 46 + c.nameBytes.length;
  }

  const end = new ByteWriter(22);
  end.u32(0x06054b50); // end of central directory
  end.u16(0); // this disk
  end.u16(0); // disk with the central directory
  end.u16(central.length);
  end.u16(central.length);
  end.u32(cdSize);
  end.u32(cdStart);
  end.u16(0); // no archive comment
  parts.push(end.done());

  return new Blob(parts, { type: "application/zip" });
}
