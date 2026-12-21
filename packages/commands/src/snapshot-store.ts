import { unzlibSync, zlibSync } from 'fflate';

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
  const view = new Uint8Array(digest);
  let out = '';
  for (let i = 0; i < view.length; i++) {
    out += view[i].toString(16).padStart(2, '0');
  }
  return out;
}

interface SnapshotEntry {
  readonly hash: string;
  readonly compressed: Uint8Array;
  readonly rawByteLength: number;
  refCount: number;
}

export class CompressedSnapshotStore {
  private readonly entries = new Map<string, SnapshotEntry>();
  private totalCompressedBytes = 0;

  async acquire(bytes: Uint8Array): Promise<string> {
    const hash = await sha256Hex(bytes);
    const existing = this.entries.get(hash);
    if (existing) {
      existing.refCount += 1;
      return hash;
    }

    const compressed = zlibSync(bytes, { level: 6 });
    this.entries.set(hash, {
      hash,
      compressed,
      rawByteLength: bytes.byteLength,
      refCount: 1,
    });
    this.totalCompressedBytes += compressed.byteLength;
    return hash;
  }

  retain(hash: string): void {
    const entry = this.entries.get(hash);
    if (entry) {
      entry.refCount += 1;
    }
  }

  release(hash: string): void {
    const entry = this.entries.get(hash);
    if (!entry) return;
    entry.refCount -= 1;
    if (entry.refCount <= 0) {
      this.totalCompressedBytes -= entry.compressed.byteLength;
      this.entries.delete(hash);
    }
  }

  restore(hash: string): Uint8Array {
    const entry = this.entries.get(hash);
    if (!entry) {
      throw new Error(`Missing compressed byte snapshot for hash ${hash}`);
    }
    return unzlibSync(entry.compressed);
  }

  getCompressedBytes(): number {
    return this.totalCompressedBytes;
  }

  getEntryCount(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
    this.totalCompressedBytes = 0;
  }
}
