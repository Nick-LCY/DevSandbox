#!/usr/bin/env node

import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const configPath = resolve(repoRoot, 'apps/desktop/src-tauri/tauri.conf.json');

function fail(message) {
  throw new Error(message);
}

function stripJson5LineComments(contents) {
  let result = '';
  let inString = false;
  let escaped = false;

  for (let index = 0; index < contents.length; index += 1) {
    const character = contents[index];
    const nextCharacter = contents[index + 1];

    if (inString) {
      result += character;
      if (escaped) {
        escaped = false;
      } else if (character === '\\') {
        escaped = true;
      } else if (character === '"') {
        inString = false;
      }
      continue;
    }

    if (character === '"') {
      inString = true;
      result += character;
    } else if (character === '/' && nextCharacter === '/') {
      while (index < contents.length && contents[index] !== '\n') {
        index += 1;
      }
      result += '\n';
    } else {
      result += character;
    }
  }

  return result;
}

async function main() {
  let contents;
  try {
    contents = await readFile(configPath, 'utf8');
  } catch (error) {
    fail(`无法读取 Tauri 配置：${configPath}（${error.message}）`);
  }

  let config;
  try {
    config = JSON.parse(stripJson5LineComments(contents));
  } catch (error) {
    fail(`Tauri 配置不是可解析的 JSON5 子集：${error.message}`);
  }

  const security = config?.app?.security;
  if (!security || typeof security !== 'object') {
    fail('apps/desktop/src-tauri/tauri.conf.json 缺少 app.security 配置');
  }

  const cspModificationSetting =
    security.dangerousDisableAssetCspModification;
  const disablesStyleModification =
    cspModificationSetting === true ||
    (Array.isArray(cspModificationSetting) &&
      cspModificationSetting.includes('style-src'));
  if (!disablesStyleModification) {
    fail(
      "app.security.dangerousDisableAssetCspModification 必须为 true 或包含 'style-src' 的字符串数组；" +
        '否则 Tauri 可能向 style-src 注入 nonce，禁用 unsafe-inline，拦截运行时样式',
    );
  }

  if (typeof security.csp !== 'string') {
    fail('app.security.csp 必须是字符串');
  }
  const styleSourceDirective = security.csp
    .split(';')
    .map((directive) => directive.trim())
    .find((directive) => /^style-src(?:\s|$)/.test(directive));
  if (!styleSourceDirective?.split(/\s+/).includes("'unsafe-inline'")) {
    fail("app.security.csp 的 style-src 必须包含 'unsafe-inline'");
  }

  const settingDescription =
    cspModificationSetting === true
      ? '全部 CSP 修改已禁用'
      : `已禁用 ${cspModificationSetting.join(', ')} 修改`;
  console.log(`桌面 CSP 校验通过：${settingDescription}；style-src 含 'unsafe-inline'`);
}

try {
  await main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`桌面 CSP 校验失败：${message}`);
  process.exitCode = 1;
}
