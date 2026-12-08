// Minimal zip reader for the browser. It reads only the entries asked for, so a
// large export (heart rate files run to hundreds of MB) never loads whole.
// Supports stored and deflated entries and Zip64 sizes. No dependencies.

const SIG_EOCD = 0x06054b50;
const SIG_EOCD64_LOC = 0x07064b50;
const SIG_CEN = 0x02014b50;
const SIG_LOC = 0x04034b50;

async function bytes(blob, start, end) {
  return new Uint8Array(await blob.slice(start, end).arrayBuffer());
}

function u64(view, off) {
  return Number(view.getBigUint64(off, true));
}

async function findDirectory(blob) {
  const tailLen = Math.min(blob.size, 22 + 0xffff + 20);
  const tail = await bytes(blob, blob.size - tailLen, blob.size);
  const v = new DataView(tail.buffer);
  for (let i = tail.length - 22; i >= 0; i--) {
    if (v.getUint32(i, true) !== SIG_EOCD) continue;
    let count = v.getUint16(i + 10, true);
    let size = v.getUint32(i + 12, true);
    let offset = v.getUint32(i + 16, true);
    if (i >= 20 && v.getUint32(i - 20, true) === SIG_EOCD64_LOC) {
      const at = u64(v, i - 12);
      const rec = new DataView((await bytes(blob, at, at + 56)).buffer);
      count = u64(rec, 32);
      size = u64(rec, 40);
      offset = u64(rec, 48);
    }
    return { count, size, offset };
  }
  throw new Error("This file is not a zip archive.");
}

/** List entries: [{ name, method, compressedSize, size, localOffset }]. */
export async function listZip(blob) {
  const dir = await findDirectory(blob);
  const buf = await bytes(blob, dir.offset, dir.offset + dir.size);
  const v = new DataView(buf.buffer);
  const dec = new TextDecoder();
  const out = [];
  let p = 0;
  for (let n = 0; n < dir.count && p + 46 <= buf.length; n++) {
    if (v.getUint32(p, true) !== SIG_CEN) throw new Error("Corrupt zip directory.");
    const method = v.getUint16(p + 10, true);
    let compressedSize = v.getUint32(p + 20, true);
    let size = v.getUint32(p + 24, true);
    const nameLen = v.getUint16(p + 28, true);
    const extraLen = v.getUint16(p + 30, true);
    const commentLen = v.getUint16(p + 32, true);
    let localOffset = v.getUint32(p + 42, true);
    const name = dec.decode(buf.subarray(p + 46, p + 46 + nameLen));
    // Zip64 extra field: values appear only for fields set to 0xFFFFFFFF, in this order.
    let e = p + 46 + nameLen;
    const eEnd = e + extraLen;
    while (e + 4 <= eEnd) {
      const id = v.getUint16(e, true), len = v.getUint16(e + 2, true);
      if (id === 0x0001) {
        let q = e + 4;
        if (size === 0xffffffff) { size = u64(v, q); q += 8; }
        if (compressedSize === 0xffffffff) { compressedSize = u64(v, q); q += 8; }
        if (localOffset === 0xffffffff) { localOffset = u64(v, q); q += 8; }
      }
      e += 4 + len;
    }
    out.push({ name, method, compressedSize, size, localOffset });
    p = eEnd + commentLen;
  }
  return out;
}

/** Return one entry's contents as a Uint8Array. */
export async function readEntry(blob, entry) {
  const head = new DataView((await bytes(blob, entry.localOffset, entry.localOffset + 30)).buffer);
  if (head.getUint32(0, true) !== SIG_LOC) throw new Error(`Corrupt zip entry: ${entry.name}`);
  const start = entry.localOffset + 30 + head.getUint16(26, true) + head.getUint16(28, true);
  const data = blob.slice(start, start + entry.compressedSize);
  if (entry.method === 0) return new Uint8Array(await data.arrayBuffer());
  if (entry.method !== 8) throw new Error(`Unsupported compression in ${entry.name}`);
  const stream = data.stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
