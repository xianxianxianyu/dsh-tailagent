import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  copyFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  isRoomId,
  isSha256Hex,
  TailAgentError,
  type RoomAttachment,
  type RoomAttachmentKind,
  type RoomId,
} from './types.ts';

export const DEFAULT_MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;
export const DEFAULT_ORPHAN_BLOB_GRACE_MS = 24 * 60 * 60 * 1000;

export const SAFE_INLINE_IMAGE_MIME_TYPES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

export const SAFE_INLINE_VIDEO_MIME_TYPES: ReadonlySet<string> = new Set([
  'video/mp4',
  'video/webm',
  'video/quicktime',
]);

export const SAFE_INLINE_AUDIO_MIME_TYPES: ReadonlySet<string> = new Set([
  'audio/mpeg',
  'audio/wav',
  'audio/mp4',
  'audio/ogg',
  'audio/webm',
]);

export const SAFE_INLINE_MEDIA_MIME_TYPES: ReadonlySet<string> = new Set([
  ...SAFE_INLINE_IMAGE_MIME_TYPES,
  ...SAFE_INLINE_VIDEO_MIME_TYPES,
  ...SAFE_INLINE_AUDIO_MIME_TYPES,
]);

const EXT_MIME_MAP: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.weba': 'audio/webm',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
  '.log': 'text/plain; charset=utf-8',
  '.ts': 'text/plain; charset=utf-8',
  '.tsx': 'text/plain; charset=utf-8',
  '.js': 'text/plain; charset=utf-8',
  '.mjs': 'text/plain; charset=utf-8',
  '.py': 'text/plain; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
  '.yml': 'text/yaml; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.xhtml': 'application/xhtml+xml',
};

export function resolveMaxAttachmentBytes(configured?: number): number {
  if (typeof configured === 'number' && Number.isFinite(configured) && configured > 0) {
    return Math.floor(configured);
  }
  const envRaw = process.env.TAILAGENT_MAX_ATTACHMENT_BYTES;
  if (envRaw) {
    const parsed = Number(envRaw);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.floor(parsed);
    }
  }
  return DEFAULT_MAX_ATTACHMENT_BYTES;
}

export function sanitizeAttachmentFilename(raw: string): string {
  const withoutDirs = raw.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  let cleaned = withoutDirs.replace(/[\x00-\x1f\x7f]+/g, '');
  cleaned = cleaned.replace(/[<>:"/\\|?*]+/g, '_');
  cleaned = cleaned.replace(/\s+/g, ' ').trim();
  cleaned = cleaned.replace(/^\.+/, '').trim();
  if (!cleaned) return 'file';
  if (cleaned.length <= 120) return cleaned;

  const lastDot = cleaned.lastIndexOf('.');
  if (lastDot > 0 && cleaned.length - lastDot <= 16) {
    const ext = cleaned.slice(lastDot);
    const stem = cleaned.slice(0, Math.max(1, 120 - ext.length));
    return `${stem}${ext}`;
  }
  return cleaned.slice(0, 120);
}

export function guessMimeTypeFromName(name: string): string {
  const clean = sanitizeAttachmentFilename(name).toLowerCase();
  const dot = clean.lastIndexOf('.');
  if (dot === -1) return 'application/octet-stream';
  const ext = clean.slice(dot);
  return EXT_MIME_MAP[ext] ?? 'application/octet-stream';
}

export function normalizeMimeType(raw: string | undefined, fallbackName: string): string {
  const base = (raw ?? '').split(';', 1)[0]?.trim().toLowerCase() ?? '';
  if (!base || base === 'application/octet-stream') {
    const guessed = guessMimeTypeFromName(fallbackName);
    return guessed.split(';', 1)[0] ?? 'application/octet-stream';
  }
  if (/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(base) && base.length <= 128) {
    return base;
  }
  return guessMimeTypeFromName(fallbackName).split(';', 1)[0] ?? 'application/octet-stream';
}

function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(/['()*]/g, (ch) =>
    `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

export function classifyAttachmentKind(mimeType: string): RoomAttachmentKind {
  const base = mimeType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  if (
    SAFE_INLINE_IMAGE_MIME_TYPES.has(base) ||
    base === 'image/heic' ||
    base === 'image/heif' ||
    base === 'image/avif'
  ) {
    return 'image';
  }
  if (base.startsWith('video/')) return 'video';
  if (base.startsWith('audio/')) return 'audio';
  return 'file';
}

function asciiAt(buf: Uint8Array, start: number, len: number): string {
  if (buf.byteLength < start + len) return '';
  let out = '';
  for (let i = 0; i < len; i++) {
    out += String.fromCharCode(buf[start + i] ?? 0);
  }
  return out;
}

function getLowerExtension(name: string | undefined): string {
  if (!name) return '';
  const clean = sanitizeAttachmentFilename(name).toLowerCase();
  const dot = clean.lastIndexOf('.');
  return dot === -1 ? '' : clean.slice(dot);
}

export function sniffMimeFromMagicBytes(
  buf: Uint8Array,
  fallbackName?: string,
  declaredMime?: string,
): string | undefined {
  if (buf.byteLength < 2) return undefined;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.byteLength >= 8 &&
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) {
    return 'image/png';
  }

  // JPEG: FF D8 FF
  if (buf.byteLength >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }

  // GIF: GIF87a / GIF89a
  if (buf.byteLength >= 6) {
    const sig6 = asciiAt(buf, 0, 6);
    if (sig6 === 'GIF87a' || sig6 === 'GIF89a') {
      return 'image/gif';
    }
  }

  // RIFF container: WEBP or WAVE
  if (buf.byteLength >= 12 && asciiAt(buf, 0, 4) === 'RIFF') {
    const form = asciiAt(buf, 8, 4);
    if (form === 'WEBP') return 'image/webp';
    if (form === 'WAVE') return 'audio/wav';
  }

  // ISO BMFF (MP4 / MOV / M4A / HEIC / AVIF): 'ftyp' at byte offset 4
  if (buf.byteLength >= 12 && asciiAt(buf, 4, 4) === 'ftyp') {
    const brand = asciiAt(buf, 8, 4);
    const ext = getLowerExtension(fallbackName);
    if (brand === 'qt  ') return 'video/quicktime';
    if (brand === 'M4A ') return 'audio/mp4';
    if (
      brand === 'heic' || brand === 'heix' || brand === 'heim' ||
      brand === 'heis' || brand === 'mif1' || brand === 'msf1'
    ) {
      return 'image/heic';
    }
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
    if (ext === '.m4a') return 'audio/mp4';
    if (ext === '.mov') return 'video/quicktime';
    return 'video/mp4';
  }

  // EBML (WebM / Matroska): 1A 45 DF A3
  if (
    buf.byteLength >= 4 &&
    buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3
  ) {
    const asciiScan = asciiAt(buf, 0, Math.min(buf.byteLength, 64)).toLowerCase();
    const ext = getLowerExtension(fallbackName);
    const declaredBase = (declaredMime ?? '').split(';', 1)[0]?.trim().toLowerCase() ?? '';
    if (asciiScan.includes('matroska') || ext === '.mkv') return 'video/x-matroska';
    if (ext === '.weba' || declaredBase === 'audio/webm') return 'audio/webm';
    return 'video/webm';
  }

  // OGG: OggS
  if (buf.byteLength >= 4 && asciiAt(buf, 0, 4) === 'OggS') {
    return 'audio/ogg';
  }

  // FLAC: fLaC
  if (buf.byteLength >= 4 && asciiAt(buf, 0, 4) === 'fLaC') {
    return 'audio/flac';
  }

  // MP3: ID3 tag or MPEG audio frame sync
  if (
    (buf.byteLength >= 3 && buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) ||
    (buf[0] === 0xff && (buf[1] === 0xfb || buf[1] === 0xf3 || buf[1] === 0xf2 || buf[1] === 0xe3))
  ) {
    return 'audio/mpeg';
  }

  // PDF: %PDF-
  if (buf.byteLength >= 5 && asciiAt(buf, 0, 5) === '%PDF-') {
    return 'application/pdf';
  }

  // ZIP: PK\x03\x04 / PK\x05\x06 / PK\x07\x08
  if (
    buf.byteLength >= 4 &&
    buf[0] === 0x50 && buf[1] === 0x4b &&
    ((buf[2] === 0x03 && buf[3] === 0x04) ||
      (buf[2] === 0x05 && buf[3] === 0x06) ||
      (buf[2] === 0x07 && buf[3] === 0x08))
  ) {
    return 'application/zip';
  }

  // GZIP: 1F 8B
  if (buf[0] === 0x1f && buf[1] === 0x8b) {
    return 'application/gzip';
  }

  return undefined;
}

export type ParsedByteRange =
  | { readonly kind: 'none' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'valid'; readonly start: number; readonly end: number };

export function parseByteRangeHeader(rangeHeader: string | null | undefined, totalSize: number): ParsedByteRange {
  if (!rangeHeader || !rangeHeader.trim()) {
    return { kind: 'none' };
  }
  const trimmed = rangeHeader.trim();
  const match = /^bytes=(\d*)-(\d*)$/i.exec(trimmed);
  if (!match) {
    return { kind: 'invalid' };
  }
  if (!Number.isInteger(totalSize) || totalSize <= 0) {
    return { kind: 'invalid' };
  }
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) {
    return { kind: 'invalid' };
  }

  // Suffix range: bytes=-<suffixLength>
  if (!rawStart && rawEnd) {
    const suffixLength = Number(rawEnd);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
      return { kind: 'invalid' };
    }
    const start = Math.max(0, totalSize - suffixLength);
    return { kind: 'valid', start, end: totalSize - 1 };
  }

  const start = Number(rawStart);
  if (!Number.isSafeInteger(start) || start < 0 || start >= totalSize) {
    return { kind: 'invalid' };
  }

  if (!rawEnd) {
    return { kind: 'valid', start, end: totalSize - 1 };
  }

  const requestedEnd = Number(rawEnd);
  if (!Number.isSafeInteger(requestedEnd) || requestedEnd < start) {
    return { kind: 'invalid' };
  }
  return { kind: 'valid', start, end: Math.min(requestedEnd, totalSize - 1) };
}

export function contentDispositionFor(
  mimeType: string,
  safeName: string,
  forceDownload = false,
): string {
  const baseMime = mimeType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  const disposition = !forceDownload && SAFE_INLINE_MEDIA_MIME_TYPES.has(baseMime)
    ? 'inline'
    : 'attachment';
  const sanitized = sanitizeAttachmentFilename(safeName);
  const asciiFallback = sanitized.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'file';
  return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encodeRfc5987(sanitized)}`;
}

function readU16BE(buf: Uint8Array, offset: number): number {
  return ((buf[offset] ?? 0) << 8) | (buf[offset + 1] ?? 0);
}

function readU16LE(buf: Uint8Array, offset: number): number {
  return (buf[offset] ?? 0) | ((buf[offset + 1] ?? 0) << 8);
}

function readU32BE(buf: Uint8Array, offset: number): number {
  return (
    (((buf[offset] ?? 0) << 24) >>> 0) +
    ((buf[offset + 1] ?? 0) << 16) +
    ((buf[offset + 2] ?? 0) << 8) +
    (buf[offset + 3] ?? 0)
  );
}

function readU24LE(buf: Uint8Array, offset: number): number {
  return (buf[offset] ?? 0) | ((buf[offset + 1] ?? 0) << 8) | ((buf[offset + 2] ?? 0) << 16);
}

export function detectImageDimensions(
  buf: Uint8Array,
  mimeType: string,
): { readonly width: number; readonly height: number } | undefined {
  try {
    const baseMime = mimeType.split(';', 1)[0]?.trim().toLowerCase() ?? '';

    if (baseMime === 'image/png' && buf.byteLength >= 24) {
      if (
        buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
        buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
      ) {
        const width = readU32BE(buf, 16);
        const height = readU32BE(buf, 20);
        if (width > 0 && height > 0) return { width, height };
      }
      return undefined;
    }

    if (baseMime === 'image/gif' && buf.byteLength >= 10) {
      if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) {
        const width = readU16LE(buf, 6);
        const height = readU16LE(buf, 8);
        if (width > 0 && height > 0) return { width, height };
      }
      return undefined;
    }

    if (baseMime === 'image/webp' && buf.byteLength >= 30) {
      const riff = String.fromCharCode(buf[0] ?? 0, buf[1] ?? 0, buf[2] ?? 0, buf[3] ?? 0);
      const webp = String.fromCharCode(buf[8] ?? 0, buf[9] ?? 0, buf[10] ?? 0, buf[11] ?? 0);
      const chunk = String.fromCharCode(buf[12] ?? 0, buf[13] ?? 0, buf[14] ?? 0, buf[15] ?? 0);
      if (riff !== 'RIFF' || webp !== 'WEBP') return undefined;
      if (chunk === 'VP8X' && buf.byteLength >= 30) {
        const width = 1 + readU24LE(buf, 24);
        const height = 1 + readU24LE(buf, 27);
        if (width > 0 && height > 0) return { width, height };
      } else if (chunk === 'VP8 ' && buf.byteLength >= 30) {
        if (buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
          const width = readU16LE(buf, 26) & 0x3fff;
          const height = readU16LE(buf, 28) & 0x3fff;
          if (width > 0 && height > 0) return { width, height };
        }
      } else if (chunk === 'VP8L' && buf.byteLength >= 25) {
        if (buf[20] === 0x2f) {
          const bits =
            (buf[21] ?? 0) |
            ((buf[22] ?? 0) << 8) |
            ((buf[23] ?? 0) << 16) |
            ((buf[24] ?? 0) << 24);
          const width = (bits & 0x3fff) + 1;
          const height = ((bits >> 14) & 0x3fff) + 1;
          if (width > 0 && height > 0) return { width, height };
        }
      }
      return undefined;
    }

    if (baseMime === 'image/jpeg' && buf.byteLength >= 4) {
      if (buf[0] !== 0xff || buf[1] !== 0xd8) return undefined;
      let offset = 2;
      while (offset + 4 <= buf.byteLength) {
        if (buf[offset] !== 0xff) break;
        const marker = buf[offset + 1] ?? 0;
        offset += 2;
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
        if (marker === 0xd9 || marker === 0xda) break;
        const len = readU16BE(buf, offset);
        if (len < 2 || offset + len > buf.byteLength) break;
        if (
          marker === 0xc0 || marker === 0xc1 || marker === 0xc2 ||
          marker === 0xc3 || marker === 0xc5 || marker === 0xc6 || marker === 0xc7 ||
          marker === 0xc9 || marker === 0xca || marker === 0xcb ||
          marker === 0xcd || marker === 0xce || marker === 0xcf
        ) {
          if (offset + 7 <= buf.byteLength) {
            const height = readU16BE(buf, offset + 3);
            const width = readU16BE(buf, offset + 5);
            if (width > 0 && height > 0) return { width, height };
          }
          return undefined;
        }
        offset += len;
      }
      return undefined;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function buildBlobRequestAuthPayload(input: {
  readonly sha256: string;
  readonly roomId: string;
  readonly timestampMs: string;
  readonly nonce: string;
}): string {
  return `GET\n/tailagent-peer/blob/${input.sha256}\n${input.roomId}\n${input.timestampMs}\n${input.nonce}`;
}

export interface PutBlobResult {
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly path: string;
  readonly deduplicated: boolean;
}

export interface PruneOrphanBlobsResult {
  readonly removed: readonly string[];
  readonly kept: number;
  readonly bytesFreed: number;
}

function hashFileSync(filePath: string): string {
  const fd = openSync(filePath, 'r');
  try {
    const hash = createHash('sha256');
    const chunk = Buffer.allocUnsafe(64 * 1024);
    let bytesRead = 0;
    while ((bytesRead = readSync(fd, chunk, 0, chunk.byteLength, null)) > 0) {
      hash.update(chunk.subarray(0, bytesRead));
    }
    return hash.digest('hex');
  } finally {
    closeSync(fd);
  }
}

export class BlobStore {
  readonly blobsDir: string;
  readonly roomFilesDir: string;
  readonly maxAttachmentBytes: number;
  private readonly now: () => number;

  constructor(options: {
    readonly dataDir: string;
    readonly maxAttachmentBytes?: number;
    readonly now?: () => number;
  }) {
    this.blobsDir = join(options.dataDir, 'blobs');
    this.roomFilesDir = join(options.dataDir, 'room-files');
    this.maxAttachmentBytes = resolveMaxAttachmentBytes(options.maxAttachmentBytes);
    this.now = options.now ?? Date.now;
  }

  getBlobPath(sha256: string): string {
    if (!isSha256Hex(sha256)) {
      throw new TailAgentError('INVALID_SHA256', `Invalid blob sha256 digest: ${String(sha256)}`, 400);
    }
    return join(this.blobsDir, sha256);
  }

  hasBlob(sha256: string): boolean {
    if (!isSha256Hex(sha256)) return false;
    return existsSync(join(this.blobsDir, sha256));
  }

  statBlob(sha256: string): { readonly path: string; readonly sizeBytes: number } | undefined {
    const path = this.getBlobPath(sha256);
    if (!existsSync(path)) return undefined;
    const st = statSync(path);
    if (!st.isFile()) return undefined;
    return { path, sizeBytes: st.size };
  }

  async putStream(
    source: AsyncIterable<Uint8Array>,
    options?: {
      readonly expectedSha256?: string;
      readonly maxBytes?: number;
    },
  ): Promise<PutBlobResult> {
    if (options?.expectedSha256 !== undefined && !isSha256Hex(options.expectedSha256)) {
      throw new TailAgentError('INVALID_SHA256', `Invalid expected sha256 digest: ${options.expectedSha256}`, 400);
    }
    const limit = options?.maxBytes !== undefined && Number.isFinite(options.maxBytes) && options.maxBytes > 0
      ? Math.floor(options.maxBytes)
      : this.maxAttachmentBytes;

    mkdirSync(this.blobsDir, { recursive: true, mode: 0o700 });
    const tmpPath = join(this.blobsDir, `.tmp-${randomBytes(12).toString('hex')}`);
    const writer = createWriteStream(tmpPath, { mode: 0o600 });
    const hash = createHash('sha256');
    let sizeBytes = 0;

    const removeTmp = () => {
      try {
        if (existsSync(tmpPath)) unlinkSync(tmpPath);
      } catch {
        // Ignore best-effort temp cleanup errors.
      }
    };

    try {
      for await (const rawChunk of source) {
        const chunk = rawChunk instanceof Uint8Array ? rawChunk : new Uint8Array(rawChunk);
        sizeBytes += chunk.byteLength;
        if (sizeBytes > limit) {
          writer.destroy();
          await new Promise<void>((resolve) => {
            if (writer.closed) resolve();
            else writer.once('close', () => resolve());
          });
          removeTmp();
          throw new TailAgentError(
            'ATTACHMENT_TOO_LARGE',
            `Attachment exceeds maximum allowed size (${limit} bytes)`,
            413,
          );
        }
        if (chunk.byteLength === 0) continue;
        hash.update(chunk);
        if (!writer.write(chunk)) {
          await new Promise<void>((resolve, reject) => {
            const onDrain = () => {
              writer.off('error', onError);
              resolve();
            };
            const onError = (err: Error) => {
              writer.off('drain', onDrain);
              reject(err);
            };
            writer.once('drain', onDrain);
            writer.once('error', onError);
          });
        }
      }

      await new Promise<void>((resolve, reject) => {
        writer.once('error', reject);
        writer.end(() => resolve());
      });

      const sha256 = hash.digest('hex');
      if (options?.expectedSha256 && sha256 !== options.expectedSha256) {
        removeTmp();
        throw new TailAgentError(
          'BLOB_HASH_MISMATCH',
          `Downloaded blob digest ${sha256} did not match expected ${options.expectedSha256}`,
          502,
        );
      }

      const finalPath = this.getBlobPath(sha256);
      if (existsSync(finalPath)) {
        removeTmp();
        return { sha256, sizeBytes, path: finalPath, deduplicated: true };
      }
      chmodSync(tmpPath, 0o600);
      renameSync(tmpPath, finalPath);
      return { sha256, sizeBytes, path: finalPath, deduplicated: false };
    } catch (err) {
      if (!writer.destroyed && !writer.closed) {
        writer.destroy();
        await new Promise<void>((resolve) => {
          if (writer.closed) resolve();
          else writer.once('close', () => resolve());
        });
      }
      removeTmp();
      throw err;
    }
  }

  async putBuffer(
    data: Uint8Array,
    options?: {
      readonly expectedSha256?: string;
      readonly maxBytes?: number;
    },
  ): Promise<PutBlobResult> {
    const limit = options?.maxBytes !== undefined && Number.isFinite(options.maxBytes) && options.maxBytes > 0
      ? Math.floor(options.maxBytes)
      : this.maxAttachmentBytes;
    if (data.byteLength > limit) {
      throw new TailAgentError(
        'ATTACHMENT_TOO_LARGE',
        `Attachment exceeds maximum allowed size (${limit} bytes)`,
        413,
      );
    }
    async function* singleChunk(): AsyncIterable<Uint8Array> {
      if (data.byteLength > 0) yield data;
    }
    return this.putStream(singleChunk(), options);
  }

  peekHeader(sha256: string, maxBytes = 64): Uint8Array | undefined {
    const blobPath = this.getBlobPath(sha256);
    if (!existsSync(blobPath)) return undefined;
    const fd = openSync(blobPath, 'r');
    try {
      const header = Buffer.allocUnsafe(Math.max(1, Math.min(4096, maxBytes)));
      const bytesRead = readSync(fd, header, 0, header.byteLength, 0);
      return header.subarray(0, bytesRead);
    } catch {
      return undefined;
    } finally {
      closeSync(fd);
    }
  }

  sniffBlobMime(
    sha256: string,
    fallbackName: string,
    declaredMime?: string,
  ): { readonly mimeType: string; readonly kind: RoomAttachmentKind } {
    const header = this.peekHeader(sha256, 64);
    const sniffed = header ? sniffMimeFromMagicBytes(header, fallbackName, declaredMime) : undefined;
    const normalizedDeclared = normalizeMimeType(declaredMime, fallbackName);
    const ext = getLowerExtension(fallbackName);
    const isOfficeZip =
      sniffed === 'application/zip' &&
      (ext === '.docx' || ext === '.xlsx' || ext === '.pptx' || ext === '.odt' || ext === '.ods');
    const mimeType = sniffed && !isOfficeZip ? sniffed : normalizedDeclared;
    return {
      mimeType,
      kind: classifyAttachmentKind(mimeType),
    };
  }

  peekImageDimensions(
    sha256: string,
    mimeType: string,
  ): { readonly width: number; readonly height: number } | undefined {
    const baseMime = mimeType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
    if (!SAFE_INLINE_IMAGE_MIME_TYPES.has(baseMime)) return undefined;
    const blobPath = this.getBlobPath(sha256);
    if (!existsSync(blobPath)) return undefined;
    const fd = openSync(blobPath, 'r');
    try {
      const header = Buffer.allocUnsafe(64 * 1024);
      const bytesRead = readSync(fd, header, 0, header.byteLength, 0);
      return detectImageDimensions(header.subarray(0, bytesRead), baseMime);
    } catch {
      return undefined;
    } finally {
      closeSync(fd);
    }
  }

  materializeToRoomFile(input: {
    readonly roomId: RoomId;
    readonly seq: number;
    readonly attachment: RoomAttachment;
  }): string {
    if (!isRoomId(input.roomId)) {
      throw new TailAgentError('INVALID_ROOM_ID', `Invalid roomId: ${String(input.roomId)}`, 400);
    }
    const blobPath = this.getBlobPath(input.attachment.sha256);
    if (!existsSync(blobPath)) {
      throw new TailAgentError('BLOB_NOT_FOUND', `Blob not present locally: ${input.attachment.sha256}`, 404);
    }
    const seq = Math.max(0, Math.floor(input.seq));
    const safeName = sanitizeAttachmentFilename(input.attachment.name);
    const roomDir = join(this.roomFilesDir, input.roomId);
    mkdirSync(roomDir, { recursive: true, mode: 0o700 });

    let destPath = join(roomDir, `${seq}-${safeName}`);
    if (existsSync(destPath)) {
      try {
        if (hashFileSync(destPath) === input.attachment.sha256) {
          return destPath;
        }
      } catch {
        // Fall through to disambiguated path.
      }
      destPath = join(roomDir, `${seq}-${input.attachment.sha256.slice(0, 8)}-${safeName}`);
      if (existsSync(destPath)) {
        return destPath;
      }
    }

    const tmpPath = join(roomDir, `.tmp-${randomBytes(8).toString('hex')}`);
    try {
      copyFileSync(blobPath, tmpPath);
      chmodSync(tmpPath, 0o600);
      renameSync(tmpPath, destPath);
      return destPath;
    } catch (err) {
      try {
        if (existsSync(tmpPath)) unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup failure.
      }
      throw err;
    }
  }

  pruneOrphanBlobs(
    referencedSha256s: ReadonlySet<string>,
    options?: {
      readonly graceMs?: number;
      readonly nowMs?: number;
    },
  ): PruneOrphanBlobsResult {
    if (!existsSync(this.blobsDir)) {
      return { removed: [], kept: 0, bytesFreed: 0 };
    }
    const graceMs = options?.graceMs !== undefined && Number.isFinite(options.graceMs) && options.graceMs >= 0
      ? options.graceMs
      : DEFAULT_ORPHAN_BLOB_GRACE_MS;
    const nowMs = options?.nowMs ?? this.now();
    const cutoffMs = nowMs - graceMs;
    const removed: string[] = [];
    let kept = 0;
    let bytesFreed = 0;

    for (const entry of readdirSync(this.blobsDir)) {
      const fullPath = join(this.blobsDir, entry);
      let st;
      try {
        st = statSync(fullPath);
      } catch {
        continue;
      }
      if (!st.isFile()) continue;

      if (entry.startsWith('.tmp-')) {
        if (st.mtimeMs < cutoffMs) {
          try {
            unlinkSync(fullPath);
            bytesFreed += st.size;
          } catch {
            // Ignore race.
          }
        }
        continue;
      }

      if (!isSha256Hex(entry)) continue;
      if (referencedSha256s.has(entry) || st.mtimeMs >= cutoffMs) {
        kept += 1;
        continue;
      }
      try {
        unlinkSync(fullPath);
        removed.push(entry);
        bytesFreed += st.size;
      } catch {
        kept += 1;
      }
    }

    return { removed, kept, bytesFreed };
  }
}
