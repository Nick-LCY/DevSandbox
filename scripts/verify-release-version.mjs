#!/usr/bin/env node

// 软件发布版本一致性门禁：tag 版本必须与全部软件版本字段逐一相等。
//
// 用法：
//   node scripts/verify-release-version.mjs v0.7.0
//   node scripts/verify-release-version.mjs            # 取环境变量 GITHUB_REF_NAME
//   node scripts/verify-release-version.mjs v0.7.0 --skip-linux
//        --skip-linux 只跳过 Linux 安装脚本相关检查（本地开发用；发布链不允许跳过）
//
// 覆盖字段见 scripts/release-version-fields.mjs。基础镜像版本独立，不在此门禁内。

import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import process from 'node:process';
import {
  JSON_VERSION_FILES,
  TOML_VERSION_FILES,
  LOCK_VERSION_ENTRIES,
  PYTHON_VERSION_FILES,
  INSTALL_SCRIPT_PATH,
  TAG_PATTERN,
  readJsonVersion,
  readTomlSectionVersion,
  readLockPackageVersion,
  readPythonConstantVersion,
  countInstallScriptTags,
  readInstallScriptTag,
} from './release-version-fields.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flags = new Set(args.filter((argument) => argument.startsWith('--')));
const skipLinux = flags.has('--skip-linux');
const requestedTag = args.find((argument) => !argument.startsWith('--')) ?? process.env.GITHUB_REF_NAME;

if (!requestedTag || !TAG_PATTERN.test(requestedTag)) {
  throw new Error('release tag must have the exact form vX.Y.Z');
}

const expectedVersion = requestedTag.slice(1);
const versions = new Map();
/** 字段的期望值。默认是版本号（不含 v），个别字段按自己的口径覆盖。 */
const expectations = new Map();

function expect(relativePath, value = expectedVersion) {
  expectations.set(relativePath, value);
}

async function readText(relativePath) {
  return readFile(resolve(repoRoot, relativePath), 'utf8');
}

for (const relativePath of JSON_VERSION_FILES) {
  const text = await readText(relativePath);
  versions.set(relativePath, readJsonVersion(text));
}

for (const { path: relativePath, section } of TOML_VERSION_FILES) {
  const text = await readText(relativePath);
  versions.set(`${relativePath}#${section}`, readTomlSectionVersion(text, section));
}

for (const { path: relativePath, package: packageName } of LOCK_VERSION_ENTRIES) {
  const text = await readText(relativePath);
  versions.set(`${relativePath}#${packageName}`, readLockPackageVersion(text, packageName));
}

for (const { path: relativePath, constant } of PYTHON_VERSION_FILES) {
  const text = await readText(relativePath);
  versions.set(`${relativePath}#${constant}`, readPythonConstantVersion(text, constant));
}

if (!skipLinux) {
  // Linux 安装脚本：文件必须存在，且 RELEASE_TAG 唯一并等于 tag。
  let installScript = null;
  try {
    installScript = await readText(INSTALL_SCRIPT_PATH);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error;
    }
  }
  if (installScript === null) {
    versions.set(`${INSTALL_SCRIPT_PATH}#RELEASE_TAG`, '<file missing>');
  } else {
    const occurrences = countInstallScriptTags(installScript);
    if (occurrences !== 1) {
      throw new Error(
        `${INSTALL_SCRIPT_PATH} must declare exactly one RELEASE_TAG assignment, found ${occurrences}`,
      );
    }
    versions.set(`${INSTALL_SCRIPT_PATH}#RELEASE_TAG`, readInstallScriptTag(installScript));
    // RELEASE_TAG 是带 v 的 tag，与 tag 口径比。
    expect(`${INSTALL_SCRIPT_PATH}#RELEASE_TAG`, requestedTag);
  }

  // scripts/linux 下的 Python 模块：显式声明了版本常量的必须等于 tag 版本。
  let entries = [];
  try {
    entries = await readdir(resolve(repoRoot, 'scripts/linux'));
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error;
    }
  }
  for (const entry of entries.filter((name) => name.endsWith('.py')).sort()) {
    const relativePath = `scripts/linux/${entry}`;
    const text = await readFile(resolve(repoRoot, relativePath), 'utf8');
    const match = text.match(/^(RELEASE_VERSION|__version__)[ \t]*=[ \t]*"([^"]*)"[ \t]*$/m);
    if (match) {
      versions.set(`${relativePath}#${match[1]}`, match[2]);
    }
  }
}

const mismatches = [...versions].filter(
  ([file, version]) => version !== (expectations.get(file) ?? expectedVersion),
);
if (mismatches.length > 0) {
  const details = mismatches.map(([file, version]) => `${file}=${version ?? '<missing>'}`).join(', ');
  throw new Error(`release version ${expectedVersion} does not match: ${details}`);
}

console.log(`release version ${requestedTag} matches ${versions.size} version files`);
