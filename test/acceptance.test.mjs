import assert from 'node:assert/strict';
import { execFile as execFileCallback } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { promisify } from 'node:util';

const execFile = promisify(execFileCallback);
const root = fileURLToPath(new URL('..', import.meta.url));
const cli = join(root, 'bin/sdk.mjs');
const spec = join(root, 'examples/video-api.json');
const name = 'demo-video';
const version = '0.4.1';

async function run(bin, argv, options = {}) {
  return execFile(bin, argv, { cwd: root, timeout: 8_000, ...options });
}

function generate(language, out, input = spec) {
  return run(process.execPath, [
    cli, 'generate', '--spec', input, '--out', out,
    '--language', language, '--name', name, '--version', version,
  ]);
}

async function snapshot(directory, prefix = '') {
  const result = {};
  const entries = (await readdir(join(directory, prefix), { withFileTypes: true }))
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const relative = join(prefix, entry.name);
    if (entry.isDirectory()) Object.assign(result, await snapshot(directory, relative));
    else result[relative] = await readFile(join(directory, relative), 'utf8');
  }
  return result;
}

async function scratch(t) {
  const directory = await mkdtemp(join(tmpdir(), 'foundry-integration-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

async function startMock(t) {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const record = {
      method: req.method,
      url: req.url,
      authorization: req.headers.authorization,
      contentType: req.headers['content-type'],
      body: Buffer.concat(chunks).toString('utf8'),
    };
    requests.push(record);
    const reply = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (record.authorization !== 'Bearer synthetic-test-token') {
      return reply(401, { message: 'Unauthorized' });
    }
    if (record.url === '/videos' && record.method === 'POST') {
      return reply(201, { video_id: 'a/b +', state: 'queued' });
    }
    if (record.url.startsWith('/videos/a%2Fb%20%2B?') && record.method === 'GET') {
      return reply(200, { video_id: 'a/b +', state: 'complete' });
    }
    return reply(404, { message: 'No such video' });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return { requests, baseUrl: 'http://127.0.0.1:' + server.address().port };
}

function verifyRequests(requests) {
  assert.equal(requests.length, 3, JSON.stringify(requests));
  const [post, get, missing] = requests;
  assert.deepEqual(
    [post.method, post.url, get.method, missing.method, missing.url],
    ['POST', '/videos', 'GET', 'GET', '/videos/missing'],
    JSON.stringify(requests),
  );
  assert.match(post.contentType, /^application\/json(?:\s*;|$)/i);
  assert.deepEqual(JSON.parse(post.body), { prompt: 'Sunrise over Mumbai', seconds: 8 });
  const getUrl = new URL(get.url, 'http://127.0.0.1');
  assert.equal(getUrl.pathname, '/videos/a%2Fb%20%2B', JSON.stringify(requests));
  assert.equal(getUrl.searchParams.get('include_preview'), 'true');
  for (const request of requests) assert.equal(request.authorization, 'Bearer synthetic-test-token');
}

test('CLI builds a deterministic TypeScript package whose SDK can call a real local endpoint', async t => {
  const directory = await scratch(t);
  const first = join(directory, 'ts-one');
  const second = join(directory, 'ts-two');
  await generate('typescript', first);
  await generate('typescript', second);
  assert.deepEqual(await snapshot(first), await snapshot(second));
  const pkg = JSON.parse(await readFile(join(first, 'package.json'), 'utf8'));
  assert.equal(pkg.name, name);
  assert.equal(pkg.version, version);
  const { requests, baseUrl } = await startMock(t);
  const smoke = join(first, 'smoke.mjs');
  await writeFile(smoke, [
    "import assert from 'node:assert/strict';",
    "import { Client, ApiError } from './src/index.ts';",
    "const client = new Client({baseUrl: process.argv[2], credentials: {ApiToken: 'synthetic-test-token'}});",
    "const created = await client.createVideo({body: {prompt: 'Sunrise over Mumbai', seconds: 8}});",
    "assert.equal(created.state, 'queued');",
    "const finished = await client.getVideo({path:{video_id: created.video_id}, query:{include_preview:true}});",
    "assert.equal(finished.state, 'complete');",
    "await assert.rejects(client.getVideo({path:{video_id:'missing'}}), ApiError);",
    "",
  ].join('\n'));
  await run(process.execPath, [smoke, baseUrl]);
  verifyRequests(requests);
});

test('CLI builds a deterministic Python package whose SDK can call a real local endpoint', async t => {
  const directory = await scratch(t);
  const first = join(directory, 'py-one');
  const second = join(directory, 'py-two');
  await generate('python', first);
  await generate('python', second);
  const packageFiles = await snapshot(first);
  assert.deepEqual(packageFiles, await snapshot(second));
  const packageInit = Object.keys(packageFiles).find(key => /(^|\/)demo_video\/__init__\.py$/.test(key));
  assert.ok(packageInit, 'expected generated demo_video module');
  assert.match(packageFiles['pyproject.toml'], /^version\s*=\s*["']0\.4\.1["']/m);
  const { requests, baseUrl } = await startMock(t);
  const smoke = [
    "import sys",
    "from demo_video import Client, ApiError",
    "client = Client(base_url=sys.argv[1], credentials={'ApiToken':'synthetic-test-token'})",
    "created = client.create_video(body={'prompt':'Sunrise over Mumbai','seconds':8})",
    "assert created['state'] == 'queued', created",
    "finished = client.get_video(path_params={'video_id':created['video_id']}, query_params={'include_preview':True})",
    "assert finished['state'] == 'complete', finished",
    "try:",
    "    client.get_video(path_params={'video_id':'missing'})",
    "except ApiError:",
    "    pass",
    "else:",
    "    raise AssertionError('expected an API error for unknown video')",
  ].join('\n');
  const env = {
    ...process.env, PYTHONPATH: join(first, dirname(dirname(packageInit))), PYTHONDONTWRITEBYTECODE: '1',
    NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost',
  };
  await run('python3', ['-c', smoke, baseUrl], { env });
  verifyRequests(requests);
});

test('CLI reports a breaking API change and makes it optional to block the release', async t => {
  const directory = await scratch(t);
  const newer = join(directory, 'newer.json');
  const changed = JSON.parse(await readFile(spec, 'utf8'));
  delete changed.paths['/videos/{video_id}'];
  await writeFile(newer, JSON.stringify(changed));
  const args = [cli, 'diff', spec, newer];
  const diff = JSON.parse((await run(process.execPath, args)).stdout);
  assert.equal(diff.breaking, true);
  assert.ok(diff.changes.some(change => change.kind === 'endpoint_removed' && change.path.endsWith('~1videos~1{video_id}')));
  await assert.rejects(run(process.execPath, [...args, '--fail-on-breaking']), { code: 2 });
  const same = JSON.parse((await run(process.execPath, [cli, 'diff', spec, spec])).stdout);
  assert.equal(same.breaking, false);
  assert.deepEqual(same.changes, []);
});
