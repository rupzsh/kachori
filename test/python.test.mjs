import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { emit } from '../src/emit-python.mjs';

const spec = {
  openapi: '3.0.3', servers: [{url:'https://api.example.invalid/v1'}],
  components:{securitySchemes:{token:{type:'http',scheme:'bearer'}}},
  security:[{token:[]}],
  paths:{
    '/videos/{video_id}':{get:{operationId:'getVideo', parameters:[
      {name:'video_id', in:'path', required:true}, {name:'labels',in:'query'}
    ]}},
    '/videos':{post:{operationId:'createVideo',requestBody:{required:true,content:{'application/json':{}}}}},
    '/public':{get:{operationId:'readPublic',security:[]}}
  }
};

test('emits a deterministic importable SDK and performs operations through an HTTP boundary', () => {
  const result = emit(spec, {name:'example-video',version:'0.3.1'});
  assert.deepEqual(result, emit(spec, {name:'example-video',version:'0.3.1'}));
  assert.match(result['pyproject.toml'], /version = "0.3.1"/);
  const temp = mkdtempSync(join(tmpdir(),'generated-sdk-'));
  try {
    for (const [path, data] of Object.entries(result)) {
      const full = join(temp,path); mkdirSync(dirname(full), {recursive:true}); writeFileSync(full,data);
    }
    const program = [
      'import io, json',
      'from email.message import Message',
      'from urllib.error import HTTPError',
      'from example_video import Client, ApiError',
      'client = Client(credentials={"token":"abc"}, timeout=8)',
      'class Response:',
      '    headers = Message()',
      '    headers["content-type"] = "application/json"',
      '    def __enter__(self): return self',
      '    def __exit__(self, *args): pass',
      '    def read(self): return b\'{"result": true}\'',
      'class Fake:',
      '    def open(self, req, timeout):',
      '        self.last = req',
      '        assert timeout == 8',
      '        if req.full_url.endswith("/public"):',
      '            assert req.get_header("Authorization") is None',
      '            raise HTTPError(req.full_url, 429, "", Message(), io.BytesIO(b"rate limit"))',
      '        assert req.get_header("Authorization") == "Bearer abc"',
      '        return Response()',
      'client._opener = fake = Fake()',
      'assert client.get_video(path_params={"video_id":"a/b ?"}, query_params={"labels":["red","dark blue"]}) == {"result":True}',
      'assert fake.last.full_url == "https://api.example.invalid/v1/videos/a%2Fb%20%3F?labels=red&labels=dark+blue"',
      'assert fake.last.get_method() == "GET"',
      'assert client.create_video(body={"prompt":"rain"}) == {"result":True}',
      'assert fake.last.get_method() == "POST" and json.loads(fake.last.data) == {"prompt":"rain"}',
      'try: client.read_public()',
      'except ApiError as exc: assert exc.status == 429 and exc.body == b"rate limit"',
      'else: raise AssertionError("Expected ApiError")',
      'for operation in (lambda: client.get_video(), lambda: client.create_video(), lambda: Client().create_video(body={})):',
      '    try: operation()',
      '    except ValueError: pass',
      '    else: raise AssertionError("Expected ValueError")',
    ].join('\n');
    const python = spawnSync('python3',['-B','-c',program],{cwd:temp,encoding:'utf8'});
    assert.ifError(python.error);
    assert.equal(python.status,0,python.stderr);
  } finally {
    rmSync(temp,{recursive:true,force:true});
  }
});

test('rejects unsafe package names and unsupported request serialization', () => {
  assert.throws(()=>emit(spec,{name:'../../bad'}),/distribution name/);
  assert.throws(()=>emit(spec,{version:'0.1.0"; nope'}),/PEP 440/);
  const changed = structuredClone(spec);
  changed.paths['/videos'].post.requestBody.content = {'multipart/form-data':{}};
  assert.throws(()=>emit(changed),/expected application\/json/);
});
