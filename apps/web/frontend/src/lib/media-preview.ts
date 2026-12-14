import type { MediaPreviewKind } from './file-preview';

export const IMAGE_MIME_BY_EXTENSION = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.jfif': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
} as const;

type ImageExtension = keyof typeof IMAGE_MIME_BY_EXTENSION;
export type ImageMime = (typeof IMAGE_MIME_BY_EXTENSION)[ImageExtension];

export function resolveImageMime(fileName: string): ImageMime | null {
  const dot = fileName.lastIndexOf('.');
  if (dot < 0) return null;
  const extension = fileName.slice(dot).toLowerCase();
  return IMAGE_MIME_BY_EXTENSION[extension as ImageExtension] ?? null;
}

/** 仅查看开头 1 KiB，subarray 与原始字节共用缓冲区。 */
const SIGNATURE_WINDOW = 1024;

function matchesAscii(bytes: Uint8Array, offset: number, signature: string): boolean {
  for (let i = 0; i < signature.length; i++) {
    if (bytes[offset + i] !== signature.charCodeAt(i)) return false;
  }
  return true;
}

function hasAvifBrand(head: Uint8Array): boolean {
  if (head.length < 12 || !matchesAscii(head, 4, 'ftyp')) return false;
  // ftyp 包含主品牌、版本和 4 字节对齐的兼容品牌，不能跨盒子搜索。
  const boxSize = new DataView(head.buffer, head.byteOffset, head.byteLength).getUint32(0);
  const end = boxSize === 0 ? head.length : Math.min(boxSize, head.length);
  for (let offset = 8; offset + 4 <= end; offset += 4) {
    if (offset === 12) continue; // minor_version
    if (matchesAscii(head, offset, 'avif') || matchesAscii(head, offset, 'avis')) return true;
  }
  return false;
}

export function detectImageMime(bytes: Uint8Array): ImageMime | null {
  const head = bytes.subarray(0, SIGNATURE_WINDOW);
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  if (head[0] === 0x89 && matchesAscii(head, 1, 'PNG\r\n\x1a\n')) return 'image/png';
  if (matchesAscii(head, 0, 'GIF87a') || matchesAscii(head, 0, 'GIF89a')) return 'image/gif';
  if (matchesAscii(head, 0, 'RIFF') && matchesAscii(head, 8, 'WEBP')) return 'image/webp';
  if (matchesAscii(head, 0, 'BM')) return 'image/bmp';
  if (hasAvifBrand(head)) return 'image/avif';
  if (matchesAscii(head, 0, '\x00\x00\x01\x00')) return 'image/x-icon';
  return null;
}

export function hasPdfSignature(bytes: Uint8Array): boolean {
  const head = bytes.subarray(0, SIGNATURE_WINDOW);
  for (let offset = 0; offset + 4 <= head.length; offset++) {
    if (matchesAscii(head, offset, '%PDF')) return true;
  }
  return false;
}

export class MediaFormatError extends Error {
  constructor() {
    super('文件格式不支持或与扩展名不符，无法预览');
    this.name = 'MediaFormatError';
  }
}

/** 有文件名时还要逐个核对图片子类型。只检查签名，完整解码由查看器负责。 */
export function validateMediaSignature(
  kind: MediaPreviewKind,
  bytes: Uint8Array,
  fileName?: string,
): ImageMime | 'application/pdf' {
  if (kind === 'pdf') {
    if (hasPdfSignature(bytes) && (fileName === undefined || fileName.toLowerCase().endsWith('.pdf'))) {
      return 'application/pdf';
    }
  } else {
    const mime = detectImageMime(bytes);
    if (mime && (fileName === undefined || resolveImageMime(fileName) === mime)) return mime;
  }
  throw new MediaFormatError();
}
