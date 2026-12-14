import { describe, expect, it } from 'vitest';

import { resolveObsidianImageSource } from './obsidian-image';

const note = { notePath: '/vault/notes/today.md', vaultRoot: '/vault' };

describe('resolveObsidianImageSource', () => {
  it.each([
    ['photo.png', '/vault/notes/photo.png'],
    ['./assets/photo.png', '/vault/notes/assets/photo.png'],
    ['../assets/photo.png', '/vault/assets/photo.png'],
    ['/assets/photo.png', '/vault/assets/photo.png'],
    ['../assets/会议%20记录.png', '/vault/assets/会议 记录.png'],
    ['目录//./会议 记录.JPEG', '/vault/notes/目录/会议 记录.JPEG'],
    ['%E5%9B%BE%20%23%3F+%25.webp?v=1#top', '/vault/notes/图 #?+%.webp'],
    ['a%252Fb.gif#section?x', '/vault/notes/a%2Fb.gif'],
    ['../a/../b.avif', '/vault/b.avif'],
  ])('解析 %s', (src, path) => {
    expect(resolveObsidianImageSource({ ...note, src })).toEqual({ kind: 'containerPath', path });
  });

  it.each([
    '../../outside.png', '../../vault2/a.png', '../../vault/back.png', '/../a.png',
    '%2e%2e/a.png', '.%2E/out.png', '../%2E%2E/out.png', '%2e%2e%2f%2e%2e%2fout.png',
    'a%2Fb.png', '%2F%2Fhost/x.png', 'a%5cb.png', '..\\a.png', '\0a.png', '%00a.png',
    '%00/../x.png', '%5c/../x.png', 'x.png?bad=%x', 'x.png#%FF',
    '%E4%BD.png', '%.png', '%XY.png', '', '#a.png', '?a.png', 'a.png/', 'a.png/.',
    'a.md', 'file.svg', 'file.pdf?f=a.png', 'file', '//host/x.png', '///host/a.png',
    'javascript:alert(1)', 'JaVaScRiPt:x.png', 'javascript%3Ax.png', 'data:image/png;base64,x.png',
    'file:///a.png', 'blob:https://host/a.png', 'ftp://host/a.png', 'mailto:a.png',
    'https:/host/a.png', 'https://[invalid/a.png', 'x?:a.png', '1bad://host/a.png',
  ])('拒绝 %s 并给出原因', (src) => {
    expect(resolveObsidianImageSource({ ...note, src })).toEqual({
      kind: 'rejected', reason: expect.any(String),
    });
  });

  it.each(['https://example.com/a.png', 'http://example.org/path?x=1#x', 'HTTPS://host/a.webp'])('外链原样返回 %s', (src) => {
    expect(resolveObsidianImageSource({ ...note, src })).toEqual({ kind: 'external', url: src });
  });

  it('根为 / 仍禁止跨出根目录', () => {
    const root = { vaultRoot: '/', notePath: '/notes/today.md' };
    for (const src of ['/a.png', '../a.png']) {
      expect(resolveObsidianImageSource({ ...root, src })).toEqual({ kind: 'containerPath', path: '/a.png' });
    }
    expect(resolveObsidianImageSource({ ...root, src: '../../a.png' }).kind).toBe('rejected');
  });

  it.each(['/vault2/today.md', '/vault/../vault/today.md', 'today.md'])('拒绝不属于 vault 的笔记 %s', (notePath) => {
    expect(resolveObsidianImageSource({ ...note, notePath, src: 'x.png' }).kind).toBe('rejected');
  });
});
