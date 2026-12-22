#!/usr/bin/env node

// 软件版本的唯一字段清单与读写helper。
//
// 覆盖范围（软件发布，不含基础镜像）：
//   - Web 前端、Windows 桌面端、Worker 三份 package.json
//   - 桌面端 tauri.conf.json 与 Cargo.toml / Cargo.lock
//   - Python 侧 apps 工作区根、core、web/backend 三份 pyproject.toml
//   - Python 侧 uv.lock 里三个工作区成员的版本条目
//   - Linux 安装脚本 scripts/linux/install.sh 的 RELEASE_TAG
//
// 基础镜像版本（base-image/Dockerfile 的 BASE_VERSION）独立演进，不在此清单内。

export const TAG_PATTERN = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
export const VERSION_PATTERN = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;

/** JSON 文件：顶层第一个 "version" 字段。 */
export const JSON_VERSION_FILES = [
  'apps/desktop/package.json',
  'apps/web/frontend/package.json',
  'infra/worker/package.json',
  'apps/desktop/src-tauri/tauri.conf.json',
];

/** TOML 文件：指定段内的 version 字段。 */
export const TOML_VERSION_FILES = [
  { path: 'apps/desktop/src-tauri/Cargo.toml', section: 'package' },
  { path: 'apps/pyproject.toml', section: 'project' },
  { path: 'apps/core/pyproject.toml', section: 'project' },
  { path: 'apps/web/backend/pyproject.toml', section: 'project' },
];

/** 锁文件里按包名定位的版本条目。 */
export const LOCK_VERSION_ENTRIES = [
  { path: 'apps/desktop/src-tauri/Cargo.lock', package: 'sandbox-console-desktop' },
  { path: 'apps/uv.lock', package: 'sandbox-apps' },
  { path: 'apps/uv.lock', package: 'sandbox-console-backend' },
  { path: 'apps/uv.lock', package: 'sandbox-platform-core' },
];

/** Python 源码里的版本常量：核心包的运行时版本号（对外展示的唯一来源）。 */
export const PYTHON_VERSION_FILES = [
  { path: 'apps/core/src/sandbox_platform/__init__.py', constant: '__version__' },
];

/** Linux 安装脚本：唯一版本出口 RELEASE_TAG。 */
export const INSTALL_SCRIPT_PATH = 'scripts/linux/install.sh';
// 行尾只允许空白：不能用 \s*，否则会跨行吞掉后面的空行（改写时破坏排版）。
export const INSTALL_SCRIPT_TAG_PATTERN = /^RELEASE_TAG=(['"])(v[^'"\n]+)\1[ \t]*$/m;

function firstVersionMatch(text) {
  return text.match(/^[ \t]*"version"[ \t]*:[ \t]*"([^"]*)"[ \t]*,?[ \t]*$/m);
}

/** 读取 JSON 文件里的版本字段；字段缺失时返回 null。 */
export function readJsonVersion(text) {
  return firstVersionMatch(text)?.[1] ?? null;
}

/** 替换 JSON 文件里的第一个版本字段；字段缺失时抛错。 */
export function replaceJsonVersion(text, version) {
  const match = firstVersionMatch(text);
  if (!match) {
    throw new Error('no top-level "version" field found');
  }
  const indent = match[0].match(/^[ \t]*/)[0];
  const trailingComma = /,?[ \t]*$/.test(match[0]) ? ',' : '';
  const replacement = `${indent}"version": "${version}"${trailingComma}`;
  return text.slice(0, match.index) + replacement + text.slice(match.index + match[0].length);
}

function sectionBounds(text, section) {
  const header = new RegExp(`^\\[${section}\\][ \\t]*$`, 'm');
  const match = header.exec(text);
  if (!match) {
    return null;
  }
  const start = match.index;
  const rest = text.slice(start + match[0].length);
  const nextHeader = rest.search(/^\[[^\n]*\][ \t]*$/m);
  const end = nextHeader === -1 ? text.length : start + match[0].length + nextHeader;
  return { start, end };
}

/** 读取 TOML 指定段内的 version 字段；段或字段缺失时返回 null。 */
export function readTomlSectionVersion(text, section) {
  const bounds = sectionBounds(text, section);
  if (!bounds) {
    return null;
  }
  const body = text.slice(bounds.start, bounds.end);
  return body.match(/^version[ \t]*=[ \t]*"([^"]*)"[ \t]*$/m)?.[1] ?? null;
}

/** 替换 TOML 指定段内的 version 字段；段或字段缺失时抛错。 */
export function replaceTomlSectionVersion(text, section, version) {
  const bounds = sectionBounds(text, section);
  if (!bounds) {
    throw new Error(`section [${section}] not found`);
  }
  const body = text.slice(bounds.start, bounds.end);
  const match = body.match(/^version[ \t]*=[ \t]*"([^"]*)"[ \t]*$/m);
  if (!match) {
    throw new Error(`no version field in section [${section}]`);
  }
  const absolute = bounds.start + match.index;
  return (
    text.slice(0, absolute) +
    `version = "${version}"` +
    text.slice(absolute + match[0].length)
  );
}

function lockPackageBlock(text, packageName) {
  // Git on Windows may materialize lock files with CRLF regardless of the
  // committed line endings. Scan the original text so that the offsets we
  // return stay valid for rewriting the same file, and tolerate the CR of a
  // CRLF pair at every line end.
  const pattern = /^\[\[package\]\][ \t]*\r?\n/gm;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    const start = match.index;
    const rest = text.slice(start + match[0].length);
    const nextHeader = rest.search(/^\[\[?[^\r\n]*\]\]?[ \t]*$/m);
    const end = nextHeader === -1 ? text.length : start + match[0].length + nextHeader;
    const block = text.slice(start, end);
    const name = block.match(/^name[ \t]*=[ \t]*"([^"]*)"[ \t]*$/m)?.[1];
    if (name === packageName) {
      return { start, end, block };
    }
  }
  return null;
}

/** 读取锁文件里指定包的版本；包条目缺失时返回 null。 */
export function readLockPackageVersion(text, packageName) {
  const block = lockPackageBlock(text, packageName);
  if (!block) {
    return null;
  }
  return block.block.match(/^version[ \t]*=[ \t]*"([^"]*)"[ \t]*$/m)?.[1] ?? null;
}

/** 替换锁文件里指定包的版本；包条目缺失时抛错。 */
export function replaceLockPackageVersion(text, packageName, version) {
  const block = lockPackageBlock(text, packageName);
  if (!block) {
    throw new Error(`package ${packageName} not found`);
  }
  const match = block.block.match(/^version[ \t]*=[ \t]*"([^"]*)"[ \t]*$/m);
  if (!match) {
    throw new Error(`package ${packageName} has no version field`);
  }
  const absolute = block.start + match.index;
  return (
    text.slice(0, absolute) +
    `version = "${version}"` +
    text.slice(absolute + match[0].length)
  );
}

/** 读取安装脚本里的 RELEASE_TAG；缺失或出现多次时抛错。 */
export function readInstallScriptTag(text) {
  const matches = [...text.matchAll(new RegExp(INSTALL_SCRIPT_TAG_PATTERN.source, 'gm'))];
  if (matches.length === 0) {
    throw new Error('no RELEASE_TAG assignment found');
  }
  if (matches.length > 1) {
    throw new Error(`${matches.length} RELEASE_TAG assignments found, expected exactly one`);
  }
  return matches[0][2];
}

/** 替换安装脚本里的 RELEASE_TAG；缺失或出现多次时抛错。 */
export function replaceInstallScriptTag(text, tag) {
  const matches = [...text.matchAll(new RegExp(INSTALL_SCRIPT_TAG_PATTERN.source, 'gm'))];
  if (matches.length === 0) {
    throw new Error('no RELEASE_TAG assignment found');
  }
  if (matches.length > 1) {
    throw new Error(`${matches.length} RELEASE_TAG assignments found, expected exactly one`);
  }
  const match = matches[0];
  const quote = match[1];
  const replacement = `RELEASE_TAG=${quote}${tag}${quote}`;
  return text.slice(0, match.index) + replacement + text.slice(match.index + match[0].length);
}

/** 统计安装脚本里 RELEASE_TAG 的出现次数（用于唯一性校验）。 */
export function countInstallScriptTags(text) {
  return [...text.matchAll(new RegExp(INSTALL_SCRIPT_TAG_PATTERN.source, 'gm'))].length;
}

/** 读取 Python 模块里的版本常量；缺失时返回 null。 */
export function readPythonConstantVersion(text, constant) {
  const pattern = new RegExp(`^${constant}[ \\t]*=[ \\t]*"([^"]*)"[ \\t]*$`, 'm');
  return text.match(pattern)?.[1] ?? null;
}

/** 替换 Python 模块里的版本常量；缺失时抛错。 */
export function replacePythonConstantVersion(text, constant, version) {
  const pattern = new RegExp(`^${constant}[ \\t]*=[ \\t]*"[^"]*"[ \\t]*$`, 'm');
  if (!pattern.test(text)) {
    throw new Error(`no ${constant} assignment found`);
  }
  return text.replace(pattern, `${constant} = "${version}"`);
}
