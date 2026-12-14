import { describe, expect, it } from 'vitest';

import { resolvePreviewKind } from './file-preview';
import {
  MediaFormatError,
  detectImageMime,
  hasPdfSignature,
  resolveImageMime,
  validateMediaSignature,
} from './media-preview';

const ascii = (text: string) => new TextEncoder().encode(text);
const jpeg = new Uint8Array([0xff, 0xd8, 0xff]);
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe('图片扩展名和签名', () => {
  it.each([
    ['a.jpg', jpeg, 'image/jpeg'],
    ['a.JPEG', jpeg, 'image/jpeg'],
    ['a.jFiF', jpeg, 'image/jpeg'],
    ['a.pdf.PNG', png, 'image/png'],
    ['a.gif', ascii('GIF87a'), 'image/gif'],
    ['a.gif', ascii('GIF89a'), 'image/gif'],
    ['a.WebP', ascii('RIFF1234WEBP'), 'image/webp'],
    ['a.bmp', ascii('BM'), 'image/bmp'],
    ['a.ico', new Uint8Array([0, 0, 1, 0]), 'image/x-icon'],
    ['a.avif', ascii('\x00\x00\x00\x10ftypavif0000'), 'image/avif'],
    ['a.avif', ascii('\x00\x00\x00\x10ftypavis0000'), 'image/avif'],
    ['a.avif', ascii('prefix\x00\x00\x00\x14ftypmif10000avif').subarray(6), 'image/avif'],
  ] as const)('%s 映射与签名应一致', (fileName, bytes, mime) => {
    expect(resolveImageMime(fileName)).toBe(mime);
    expect(detectImageMime(bytes)).toBe(mime);
    expect(validateMediaSignature('image', bytes, fileName)).toBe(mime);
  });

  it('拒绝空头、残缺签名、其他 RIFF 容器、版本号或 ftyp 范围外的 avif 字样', () => {
    for (const bytes of [new Uint8Array(), jpeg.subarray(0, 2), png.subarray(0, 7),
      ascii('GIF89'), ascii('RIFF1234WAVE'), ascii('12345678WEBP'), ascii('B'),
      new Uint8Array([0, 0, 1]), ascii('\x00\x00\x00\x10ftypmif1avif'),
      ascii('\x00\x00\x00\x10ftypmif10000avif'), ascii('1234ftypavi')]) {
      expect(detectImageMime(bytes)).toBeNull();
      expect(() => validateMediaSignature('image', bytes)).toThrow(MediaFormatError);
    }
  });

  it('拒绝伪装为图片的 HTML 和扩展名冲突（包括同为图片的不同格式）', () => {
    expect(() => validateMediaSignature('image', ascii('<html>photo</html>'), 'a.jpg'))
      .toThrow(MediaFormatError);
    expect(() => validateMediaSignature('image', jpeg, 'a.png')).toThrow(MediaFormatError);
    expect(() => validateMediaSignature('image', ascii('%PDF'), 'a.png')).toThrow(MediaFormatError);
    expect(() => validateMediaSignature('pdf', png, 'a.pdf')).toThrow(MediaFormatError);
    expect(() => validateMediaSignature('pdf', ascii('%PDF'), 'a.jpg')).toThrow(MediaFormatError);
  });

  it('SVG 留给文本通道', () => {
    expect(resolvePreviewKind('vector.SvG')).toBe('text');
    expect(resolveImageMime('vector.SvG')).toBeNull();
    expect(detectImageMime(ascii('<svg/>'))).toBeNull();
    expect(() => validateMediaSignature('image', png, 'vector.svg')).toThrow(MediaFormatError);
  });
});

describe('PDF 签名', () => {
  it('允许前导字节，签名必须完整落在前 1 KiB 内', () => {
    expect(validateMediaSignature('pdf', ascii(' %PDF-1.7'), 'a.PDF')).toBe('application/pdf');
    expect(hasPdfSignature(ascii(' '.repeat(1020) + '%PDF'))).toBe(true);
    expect(hasPdfSignature(ascii(' '.repeat(1021) + '%PDF'))).toBe(false);
    for (const text of ['', '%PD', 'PDF', '%pdf']) {
      expect(hasPdfSignature(ascii(text))).toBe(false);
      expect(() => validateMediaSignature('pdf', ascii(text))).toThrow(MediaFormatError);
    }
  });
});
