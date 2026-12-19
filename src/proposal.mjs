import { isDeepStrictEqual } from 'node:util';
import { diff } from './spec.mjs';
import { emit as typescript } from './emit-typescript.mjs';
import { emit as python } from './emit-python.mjs';

const stableVersion = /^(0|[1-9]\d{0,14})\.(0|[1-9]\d{0,14})\.(0|[1-9]\d{0,14})$/;
const maxShownChanges = 40;

function nextVersion(version, kind) {
  const parsed = stableVersion.exec(version);
  if (!parsed || parsed[0] !== version) throw new TypeError('Current SDK version must be stable X.Y.Z');
  const [major, minor, patch] = parsed.slice(1).map(BigInt);
  if (kind === 'breaking' && major > 0n) return { bump: 'major', version: `${major + 1n}.0.0` };
  if (kind === 'breaking' || kind === 'additive') return { bump: 'minor', version: `${major}.${minor + 1n}.0` };
  if (kind === 'metadata') return { bump: 'patch', version: `${major}.${minor}.${patch + 1n}` };
  return { bump: 'none', version };
}

function inline(value) {
  const content = String(value).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ');
  const longest = Math.max(0, ...[...content.matchAll(/`+/g)].map(match => match[0].length));
  const delimiter = '`'.repeat(longest + 1);
  return delimiter + ' ' + content + ' ' + delimiter;
}

/** Generate a review-only release proposal; performs no I/O. */
export function prepareRelease(oldSpec, newSpec, {
  currentVersion = '0.1.0', typescriptName = 'generated-api', pythonName = 'generated-api',
} = {}) {
  const comparison = diff(oldSpec, newSpec);
  const kind = comparison.breaking ? 'breaking' : comparison.changes.length ? 'additive'
    : isDeepStrictEqual(oldSpec, newSpec) ? 'unchanged' : 'metadata';
  const { bump, version } = nextVersion(currentVersion, kind);
  const files = {
    typescript: typescript(newSpec, { name: typescriptName, version }),
    python: python(newSpec, { name: pythonName, version }),
  };
  const shown = comparison.changes.slice(0, maxShownChanges).map(({ severity, kind, path }) =>
    '- ' + (severity === 'breaking' ? 'Potentially breaking' : 'Additive') + ': '
    + kind.replaceAll('_', ' ') + ' at ' + inline(path));
  if (comparison.changes.length > maxShownChanges) {
    shown.push(`- ${comparison.changes.length - maxShownChanges} more; inspect the full comparison before merging.`);
  }
  if (!shown.length) shown.push(kind === 'metadata' ? 'Only metadata or documentation differences detected.' : 'No contract changes detected.');
  const prTitle = bump === 'none' ? `Verify SDKs at ${version}` : `Update SDKs to ${version}`;
  const prBody = [
    '## Release proposal',
    '',
    `- Classification: **${kind}**`,
    `- Suggested version: ${inline(currentVersion)} → ${inline(version)} (${bump})`,
    `- Generated: TypeScript (${Object.keys(files.typescript).length} files) and Python (${Object.keys(files.python).length} files)`,
    '',
    '## Contract changes',
    '',
    ...shown,
    '',
    '## Review before merging',
    '',
    '- [ ] Review compatibility and confirm the version bump. Detection is conservative and is not a compatibility guarantee.',
    '- [ ] Review the generated files and run the SDK checks.',
    '- [ ] Publish only from an approved release workflow after merge.',
    '',
    'This proposal did not create a pull request or publish packages.',
    '',
  ].join('\n');
  return { kind, bump, currentVersion, version, comparison, files, prTitle, prBody };
}
