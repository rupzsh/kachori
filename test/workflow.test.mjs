import test from 'node:test';
import assert from 'node:assert/strict';
import { renderWorkflow } from '../src/workflow.mjs';

test('renders a read-only checked-in SDK verification workflow', () => {
  const workflow = renderWorkflow();
  assert.match(workflow, /contents: read/);
  assert.match(workflow, /persist-credentials: false/);
  assert.match(workflow, /actions\/checkout@[a-f0-9]{40}\b/);
  assert.match(workflow, /actions\/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020/);
  assert.match(workflow, /node-version: '24\.x'/);
  assert.match(workflow, /--language typescript/);
  assert.match(workflow, /--language python/);
  assert.match(workflow, /diff --brief --recursive --no-dereference/);
  assert.doesNotMatch(workflow, /pull_request_target|contents: write|packages: write|npm publish|git push/);
});

test('writes safe custom configuration as scalar values', () => {
  const workflow = renderWorkflow({ spec: 'specs/v2.json', output: 'clients', typescriptName: '@acme/sdk', pythonName: 'acme-sdk', version: '1.2.3' });
  assert.match(workflow, /SPEC: 'specs\/v2.json'/);
  assert.match(workflow, /SDK_DIR: 'clients'/);
  assert.match(workflow, /TYPESCRIPT_NAME: '@acme\/sdk'/);
  assert.match(workflow, /SDK_VERSION: '1.2.3'/);
});

test('rejects unsafe or unsupported workflow settings', () => {
  for (const options of [
    { spec: '../spec.json' }, { spec: 'api.yaml' }, { spec: 'sdk/spec.json' },
    { output: '-o' }, { output: 'nested/../../etc' },
    { typescriptName: 'sdk\n  fake: true' }, { version: '01.1.0' }, { version: "1.2.3' true" },
    { pythonName: 'a $ b' }, { runner: 'self-hosted' },
  ]) assert.throws(() => renderWorkflow(options));
});
