import yauzl from 'yauzl';

const MAX_ENTRIES = 500;
const MAX_TOTAL = 30 * 1024 * 1024;

export interface ZipEntry {
  name: string;
  size: number;
  /** Null when the file is bigger than `maxFile`, which is then never unpacked. */
  data: Buffer | null;
}

/** Reads an uploaded zip in memory. Nothing touches the disk and entry paths are ignored. */
export async function readZip(zip: Buffer, maxFile: number): Promise<ZipEntry[]> {
  const file = await yauzl.fromBufferPromise(zip, { lazyEntries: true });
  const entries: ZipEntry[] = [];
  let total = 0;
  let seen = 0;
  for await (const entry of file.eachEntry()) {
    if (++seen > MAX_ENTRIES) throw new Error('Too many files');
    const name = entry.fileName.split('/').at(-1)!;
    if (!name) continue;
    const size = entry.uncompressedSize;
    if (size > maxFile) {
      entries.push({ name, size, data: null });
      continue;
    }
    // yauzl fails the stream if an entry unpacks to more than it declares.
    total += size;
    if (total > MAX_TOTAL) throw new Error('Too large');
    const chunks: Buffer[] = [];
    for await (const chunk of await file.openReadStreamPromise(entry)) chunks.push(chunk as Buffer);
    entries.push({ name, size, data: Buffer.concat(chunks) });
  }
  return entries;
}
