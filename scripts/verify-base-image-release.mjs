#!/usr/bin/env node

import { appendFile, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import process from 'node:process';

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const requestedVersion = process.argv[2] ?? process.env.VERSION;

const stableVersionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function parseVersion(value, label, { allowVPrefix = false } = {}) {
  const normalized = allowVPrefix && value.startsWith('v') ? value.slice(1) : value;
  if (!stableVersionPattern.test(normalized)) {
    const prefixNote = allowVPrefix ? ' with an optional v prefix' : '';
    throw new Error(
      `${label} must be a stable version in MAJOR.MINOR.PATCH form${prefixNote}; `
        + 'prerelease (-...) and build metadata (+...) suffixes are not allowed; '
        + `received ${JSON.stringify(value)}`,
    );
  }

  return { normalized };
}

if (!requestedVersion) {
  throw new Error('version is required (expected X.Y.Z or vX.Y.Z)');
}

const release = parseVersion('' + requestedVersion, 'version', { allowVPrefix: true });
const dockerfilePath = resolve(repoRoot, 'base-image/Dockerfile');
const dockerfile = await readFile(dockerfilePath, 'utf8');
const baseVersionMatch = dockerfile.match(/^[ \t]*ARG[ \t]+BASE_VERSION[ \t]*=[ \t]*([^\s#]+)[ \t]*(?:#.*)?$/m);

if (!baseVersionMatch) {
  throw new Error('base-image/Dockerfile must declare ARG BASE_VERSION=<stable MAJOR.MINOR.PATCH>');
}

const baseVersion = baseVersionMatch[1];
const base = parseVersion(baseVersion, 'base-image/Dockerfile ARG BASE_VERSION');

if (release.normalized !== base.normalized) {
  throw new Error(
    `version ${requestedVersion} resolves to ${release.normalized}, `
      + `but BASE_VERSION is ${base.normalized}; all three version segments must match`,
  );
}

const promoteLatest = process.env.INPUT_PROMOTE_LATEST ?? process.env.PROMOTE_LATEST;
if (promoteLatest !== undefined && promoteLatest !== 'true' && promoteLatest !== 'false') {
  throw new Error(`promote_latest must be true or false; received ${JSON.stringify(promoteLatest)}`);
}

const pushLatest = promoteLatest === 'true';

const outputs = [
  `base_version=${base.normalized}`,
  'image=nicklin9907/sandbox-platform-base',
  `push_latest=${pushLatest}`,
];

if (process.env.GITHUB_OUTPUT) {
  await appendFile(process.env.GITHUB_OUTPUT, `${outputs.join('\n')}\n`);
} else {
  console.log(outputs.join('\n'));
}
