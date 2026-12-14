import {
  joinContainerPath,
  normalizeContainerPath,
  parentContainerPath,
  splitContainerPath,
} from './file-transfer';
import { resolveImageMime } from './media-preview';
import { isPathWithinVaultRoot } from './obsidian-vault';

export type ObsidianImageSource =
  | { kind: 'external'; url: string }
  | { kind: 'containerPath'; path: string }
  | { kind: 'rejected'; reason: 'protocol' | 'encoding' | 'outside-vault' | 'invalid-path' | 'format' };

export function resolveObsidianImageSource({ src, notePath, vaultRoot }: {
  src: string;
  notePath: string;
  vaultRoot: string;
}): ObsidianImageSource {
  // 1. 只有明确的 HTTP(S) URL 交给浏览器。协议相对地址和其他协议都不能回落到本地读取。
  if (/^https?:\/\/[^/\\\s]/i.test(src)) {
    try {
      new URL(src);
      return { kind: 'external', url: src };
    } catch {
      return { kind: 'rejected', reason: 'protocol' };
    }
  }
  if (/^\s*\/\/|^[^/?#]*:/.test(src)) return { kind: 'rejected', reason: 'protocol' };

  // 2. 记住原始 ?/# 边界，解码前拒绝路径中编码的 /，避免它变成新的分隔符。
  const parts = src.split(/([?#].*)/s, 2);
  if (/%2f/i.test(parts[0])) return { kind: 'rejected', reason: 'invalid-path' };
  let decoded: string[];
  try {
    decoded = parts.map(decodeURIComponent);
  } catch {
    return { kind: 'rejected', reason: 'encoding' };
  }
  // 3. 单次解码后只取路径，丢弃原始查询和片段。%3F、%23 仍是文件名字符。
  const [imagePath] = decoded;
  const rawSegments = parts[0].split('/');
  const segments = imagePath.split('/');
  if (segments[0].includes(':')) return { kind: 'rejected', reason: 'protocol' };

  // 4. / 表示 vault 根，其余相对当前笔记目录。先校验上下文，避免非法根被当成 /。
  const root = normalizeContainerPath(vaultRoot);
  const note = normalizeContainerPath(notePath);
  if (!root || !note || note === root || !isPathWithinVaultRoot(root, note)) {
    return { kind: 'rejected', reason: 'outside-vault' };
  }
  const base = splitContainerPath(imagePath.startsWith('/') ? root : parentContainerPath(note));
  const depth = splitContainerPath(root).length;

  // 5. 只允许明文 .. 在根内退一级。即便后续段能回到 vault，也不能中途越界。
  for (const [index, part] of segments.entries()) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (rawSegments[index] !== '..' || base.length <= depth) {
        return { kind: 'rejected', reason: 'outside-vault' };
      }
      base.pop();
    } else {
      base.push(part);
    }
  }

  // 6. 对规范化结果再按完整路径段检查边界。
  const path = normalizeContainerPath(joinContainerPath(base));
  if (!path || !isPathWithinVaultRoot(root, path)) {
    return { kind: 'rejected', reason: 'outside-vault' };
  }
  // 7. 即使后续 .. 已消去某段，也不允许原路径中出现 NUL 或反斜杠。
  const last = segments.at(-1);
  if (/[\\\0]/.test(imagePath) || path.includes('\\') || !last || last === '.' || last === '..') {
    return { kind: 'rejected', reason: 'invalid-path' };
  }
  // 8. 白名单与媒体读取 API 共用。
  if (!resolveImageMime(path)) return { kind: 'rejected', reason: 'format' };
  return { kind: 'containerPath', path };
}
