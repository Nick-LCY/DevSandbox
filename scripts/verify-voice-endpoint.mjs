#!/usr/bin/env node

import { readdir, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function fail(message) {
  throw new Error(message);
}

function parseEnvValue(contents, name) {
  const line = contents
    .split(/\r?\n/)
    .find((candidate) => new RegExp(`^\\s*${name}\\s*=`).test(candidate));
  if (!line) {
    fail(`apps/web/frontend/.env.production 缺少 ${name}`);
  }
  const value = line.slice(line.indexOf('=') + 1).trim();
  if (!value) {
    fail(`apps/web/frontend/.env.production 中 ${name} 为空`);
  }
  return value.replace(/^("|')(.*)\1$/, '$2');
}

function parseDefaultVoiceEndpoint(contents) {
  const match = contents.match(
    /pub\s+const\s+DEFAULT_VOICE_ENDPOINT\s*:\s*&str\s*=\s*"([^"]+)"\s*;/,
  );
  if (!match) {
    fail('apps/desktop/src-tauri/src/csp.rs 缺少 DEFAULT_VOICE_ENDPOINT 常量');
  }
  return match[1];
}

function parseHttpsUrl(value, label) {
  let url;
  try {
    url = new URL(value);
  } catch {
    fail(`${label} 不是绝对 URL：${value}`);
  }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) {
    fail(`${label} 必须是绝对 https 地址：${value}`);
  }
  return url;
}

async function findJavaScriptAssets(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const nestedAssets = await Promise.all(
    entries.map((entry) => {
      const entryPath = resolve(directory, entry.name);
      if (entry.isDirectory()) {
        return findJavaScriptAssets(entryPath);
      }
      return entry.name.endsWith('.js') ? [entryPath] : [];
    }),
  );
  return nestedAssets.flat();
}

async function main() {
  const envPath = resolve(repoRoot, 'apps/web/frontend/.env.production');
  const cspPath = resolve(repoRoot, 'apps/desktop/src-tauri/src/csp.rs');
  const distPath = resolve(repoRoot, 'apps/web/frontend/dist');

  const envContents = await readFile(envPath, 'utf8');
  const configuredEndpoint = parseEnvValue(envContents, 'VITE_VOICE_ENDPOINT');
  const configuredUrl = parseHttpsUrl(
    configuredEndpoint,
    'VITE_VOICE_ENDPOINT',
  );

  const cspContents = await readFile(cspPath, 'utf8');
  const defaultEndpoint = parseDefaultVoiceEndpoint(cspContents);
  const defaultUrl = parseHttpsUrl(defaultEndpoint, 'DEFAULT_VOICE_ENDPOINT');
  if (defaultUrl.origin !== configuredUrl.origin) {
    fail(
      `语音端点 origin 不一致：VITE_VOICE_ENDPOINT=${configuredUrl.origin}，` +
        `DEFAULT_VOICE_ENDPOINT=${defaultUrl.origin}`,
    );
  }

  let javascriptAssets;
  try {
    javascriptAssets = await findJavaScriptAssets(distPath);
  } catch {
    fail(`找不到构建产物目录：${distPath}（请先完成前端/Tauri 构建）`);
  }
  if (javascriptAssets.length === 0) {
    fail(`构建产物目录没有 *.js 文件：${distPath}`);
  }
  const assetContents = await Promise.all(
    javascriptAssets.map((assetPath) => readFile(assetPath, 'utf8')),
  );
  if (!assetContents.some((contents) => contents.includes(configuredEndpoint))) {
    fail(`构建产物中未找到官方语音端点：${configuredEndpoint}`);
  }

  console.log(
    `语音端点校验通过：${configuredEndpoint}；CSP 同源；${javascriptAssets.length} 个 JS 产物已扫描`,
  );
}

try {
  await main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`语音端点校验失败：${message}`);
  process.exitCode = 1;
}
