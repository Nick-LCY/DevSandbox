#!/usr/bin/env node

// 统一版本更新命令：一条命令把所有软件版本字段改成同一个版本。
//
// 用法：
//   node scripts/set-release-version.mjs 0.7.0          # 更新
//   node scripts/set-release-version.mjs v0.7.0         # 更新（带 v 前缀也行）
//   node scripts/set-release-version.mjs 0.7.0 --check  # 只校验不改写
//   node scripts/set-release-version.mjs 0.7.0 --dry-run # 打印将要改什么
//
// 覆盖字段见 scripts/release-version-fields.mjs：
//   package.json × 3、tauri.conf.json、Cargo.toml、Cargo.lock、
//   pyproject.toml × 3、uv.lock 工作区条目、scripts/linux/install.sh 的 RELEASE_TAG、
//   scripts/linux/*.py 里显式声明的 RELEASE_VERSION / __version__。
//
// 基础镜像版本（base-image/Dockerfile 的 BASE_VERSION）独立发布，本命令不动它。

import { readFile, readdir, writeFile } from 'node:fs/promises';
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
  VERSION_PATTERN,
  readJsonVersion,
  replaceJsonVersion,
  readTomlSectionVersion,
  replaceTomlSectionVersion,
  readLockPackageVersion,
  replaceLockPackageVersion,
  readPythonConstantVersion,
  replacePythonConstantVersion,
  readInstallScriptTag,
  replaceInstallScriptTag,
} from './release-version-fields.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const args = process.argv.slice(2);
const flags = new Set(args.filter((argument) => argument.startsWith('--')));
const positional = args.filter((argument) => !argument.startsWith('--'));

if (positional.length !== 1) {
  console.error('usage: node scripts/set-release-version.mjs <X.Y.Z> [--check] [--dry-run]');
  process.exit(2);
}

const rawVersion = positional[0];
const version = rawVersion.startsWith('v') ? rawVersion.slice(1) : rawVersion;
const tag = `v${version}`;

if (!VERSION_PATTERN.test(version)) {
  console.error(`invalid version: ${rawVersion} (expected X.Y.Z)`);
  process.exit(2);
}
if (!TAG_PATTERN.test(tag)) {
  console.error(`invalid tag: ${tag} (expected vX.Y.Z)`);
  process.exit(2);
}

const checkOnly = flags.has('--check');
const dryRun = flags.has('--dry-run');

/** 读取文件；文件不存在时返回 null。 */
async function readIfPresent(relativePath) {
  try {
    return await readFile(resolve(repoRoot, relativePath), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

const changes = [];
const mismatches = [];
const errors = [];

async function applyJson(relativePath) {
  const original = await readIfPresent(relativePath);
  if (original === null) {
    errors.push(`${relativePath}: file missing`);
    return;
  }
  const current = readJsonVersion(original);
  if (current === version) {
    return;
  }
  mismatches.push(`${relativePath}=${current ?? '<missing>'}`);
  if (!checkOnly && !dryRun) {
    await writeFile(resolve(repoRoot, relativePath), replaceJsonVersion(original, version), 'utf8');
  }
  changes.push(relativePath);
}

async function applyToml(relativePath, section) {
  const original = await readIfPresent(relativePath);
  if (original === null) {
    errors.push(`${relativePath}: file missing`);
    return;
  }
  const current = readTomlSectionVersion(original, section);
  if (current === version) {
    return;
  }
  mismatches.push(`${relativePath}=${current ?? '<missing>'}`);
  if (!checkOnly && !dryRun) {
    await writeFile(
      resolve(repoRoot, relativePath),
      replaceTomlSectionVersion(original, section, version),
      'utf8',
    );
  }
  changes.push(relativePath);
}

async function applyLock(relativePath, packageName) {
  const original = await readIfPresent(relativePath);
  if (original === null) {
    errors.push(`${relativePath}: file missing`);
    return;
  }
  const current = readLockPackageVersion(original, packageName);
  if (current === version) {
    return;
  }
  const label = `${relativePath}#${packageName}`;
  mismatches.push(`${label}=${current ?? '<missing>'}`);
  if (!checkOnly && !dryRun) {
    await writeFile(
      resolve(repoRoot, relativePath),
      replaceLockPackageVersion(original, packageName, version),
      'utf8',
    );
  }
  changes.push(label);
}

async function applyPythonConstant(relativePath, constant) {
  const original = await readIfPresent(relativePath);
  if (original === null) {
    errors.push(`${relativePath}: file missing`);
    return;
  }
  const current = readPythonConstantVersion(original, constant);
  if (current === version) {
    return;
  }
  mismatches.push(`${relativePath}#${constant}=${current ?? '<missing>'}`);
  if (!checkOnly && !dryRun) {
    await writeFile(
      resolve(repoRoot, relativePath),
      replacePythonConstantVersion(original, constant, version),
      'utf8',
    );
  }
  changes.push(`${relativePath}#${constant}`);
}

async function applyInstallScript() {
  const original = await readIfPresent(INSTALL_SCRIPT_PATH);
  if (original === null) {
    console.warn(`skip ${INSTALL_SCRIPT_PATH}: file missing`);
    return;
  }
  let current;
  try {
    current = readInstallScriptTag(original);
  } catch (error) {
    errors.push(`${INSTALL_SCRIPT_PATH}: ${error.message}`);
    return;
  }
  if (current === tag) {
    return;
  }
  mismatches.push(`${INSTALL_SCRIPT_PATH}#RELEASE_TAG=${current}`);
  if (!checkOnly && !dryRun) {
    await writeFile(
      resolve(repoRoot, INSTALL_SCRIPT_PATH),
      replaceInstallScriptTag(original, tag),
      'utf8',
    );
  }
  changes.push(`${INSTALL_SCRIPT_PATH}#RELEASE_TAG`);
}

/** scripts/linux/*.py 里显式声明的版本常量（存在才改）。 */
const PYTHON_MODULE_VERSION_PATTERN = /^(RELEASE_VERSION|__version__)[ \t]*=[ \t]*"([^"]*)"[ \t]*$/m;

async function applyPythonModules() {
  const directory = resolve(repoRoot, 'scripts/linux');
  let entries;
  try {
    entries = await readdir(directory);
  } catch (error) {
    if (error.code === 'ENOENT') {
      console.warn('skip scripts/linux: directory missing');
      return;
    }
    throw error;
  }
  for (const entry of entries.filter((name) => name.endsWith('.py')).sort()) {
    const relativePath = `scripts/linux/${entry}`;
    const original = await readFile(resolve(repoRoot, relativePath), 'utf8');
    const match = original.match(PYTHON_MODULE_VERSION_PATTERN);
    if (!match) {
      continue;
    }
    if (match[2] === version) {
      continue;
    }
    mismatches.push(`${relativePath}#${match[1]}=${match[2]}`);
    if (!checkOnly && !dryRun) {
      await writeFile(
        resolve(repoRoot, relativePath),
        original.replace(PYTHON_MODULE_VERSION_PATTERN, `$1 = "${version}"`),
        'utf8',
      );
    }
    changes.push(`${relativePath}#${match[1]}`);
  }
}

for (const relativePath of JSON_VERSION_FILES) {
  await applyJson(relativePath);
}
for (const { path: relativePath, section } of TOML_VERSION_FILES) {
  await applyToml(relativePath, section);
}
for (const { path: relativePath, package: packageName } of LOCK_VERSION_ENTRIES) {
  await applyLock(relativePath, packageName);
}
for (const { path: relativePath, constant } of PYTHON_VERSION_FILES) {
  await applyPythonConstant(relativePath, constant);
}
await applyInstallScript();
await applyPythonModules();

if (errors.length > 0) {
  console.error(`release version update failed: ${errors.join(', ')}`);
  process.exit(1);
}

if (checkOnly) {
  if (mismatches.length > 0) {
    console.error(`version ${version} does not match: ${mismatches.join(', ')}`);
    process.exit(1);
  }
  console.log(`version ${version} matches all release version fields`);
  process.exit(0);
}

if (dryRun) {
  console.log(`would set ${version}:`);
  for (const change of changes) {
    console.log(`  ${change}`);
  }
  process.exit(0);
}

console.log(`set release version to ${version} (${tag})`);
for (const change of changes) {
  console.log(`  updated ${change}`);
}
if (changes.length === 0) {
  console.log('  no field needed to change');
}
console.log('run `node scripts/verify-release-version.mjs ' + tag + '` to confirm');
