import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareRelease } from '../src/proposal.mjs';

function makeSpec() {
  return {
    openapi: '3.0.3', info: {title:'Proposal tests', version:'1.0.0'},
    servers: [{url:'https://example.invalid'}],
    paths: {'/jobs': {get:{operationId:'getJobs',responses:{'200': { description:'OK' }}}}},
  };
}

test('keeps the version for unchanged specs and treats documentation as a patch', () => {
  const a = makeSpec(), b = structuredClone(a);
  const same = prepareRelease(a, b, {currentVersion:'1.4.9'});
  assert.equal(same.kind, 'unchanged');
  assert.equal(same.bump, 'none');
  assert.equal(same.version, '1.4.9');
  b.info.description = 'New description';
  const docs = prepareRelease(a, b, {currentVersion:'1.4.9'});
  assert.equal(docs.kind, 'metadata');
  assert.equal(docs.bump, 'patch');
  assert.equal(docs.version, '1.4.10');
});

test('recommends a minor for an additive path and generates both SDKs at that version', () => {
  const a = makeSpec(), b = structuredClone(a);
  b.paths['/status'] = structuredClone(b.paths['/jobs']);
  b.paths['/status'].get.operationId = 'getStatus';
  const p = prepareRelease(a, b, {currentVersion:'1.4.9'});
  assert.equal(p.kind, 'additive');
  assert.equal(p.version, '1.5.0');
  assert.equal(JSON.parse(p.files.typescript['package.json']).version, '1.5.0');
  assert.match(p.files.python['pyproject.toml'], /version\s*=\s*["']1\.5\.0["']/);
  assert.match(p.prBody, /endpoint added/);
  assert.match(p.prBody, /did not create a pull request/);
});

test('flags removal, uses a major for stable and minor for 0.x', () => {
  const a = makeSpec(), b = structuredClone(a);
  delete b.paths['/jobs'];
  b.paths['/replacement'] = a.paths['/jobs'];
  const p = prepareRelease(a, b, {currentVersion:'1.4.9'});
  assert.equal(p.kind, 'breaking');
  assert.equal(p.version, '2.0.0');
  assert.match(p.prBody, /Potentially breaking/);
  assert.equal(prepareRelease(a, b, {currentVersion:'0.4.9'}).version, '0.5.0');
  for (const currentVersion of ['v1.0.0','1.01.0','1.0.0-alpha','1.0.0\n']) {
    assert.throws(() => prepareRelease(a, b, {currentVersion}), /stable X.Y.Z/);
  }
});
