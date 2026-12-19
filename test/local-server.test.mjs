import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { spawnSync } from 'node:child_process';
import { storedZip } from '../src/archive.mjs';
import { startLocalServer } from '../src/local-server.mjs';

const spec = {
  openapi:'3.0.3',info:{title:'Pictures',version:'1.0.0'},
  paths:{'/pictures':{get:{operationId:'listPictures',responses:{200:{description:'OK'}}}}}
};

async function setup(t, options) {
  const server = await startLocalServer({port:0,...options});
  assert.equal(server.address().address,'127.0.0.1');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const base = 'http://127.0.0.1:' + server.address().port;
  const send = (route, input, options={}) => fetch(base+route, {
    method:'POST', headers:{'content-type':'application/json',origin:base,...options.headers},
    body:options.raw ? input : JSON.stringify(input)
  });
  return {server,base,send};
}

test('actual local HTTP requests generate both languages and diff a breaking change',async t=>{
  const {base,send} = await setup(t);
  assert.deepEqual(await (await fetch(base+'/api/health')).json(),{status:'ok'});
  for (const language of ['typescript','python']) {
    const res=await send('/api/generate',{spec,language,name:'pics',version:'0.1.0'});
    const json=await res.json();
    assert.equal(res.status,200,JSON.stringify(json));
    assert.equal(res.headers.get('cache-control'),'no-store');
    assert.equal(json.language,language);
    assert.ok(Object.keys(json.files).length>2);
    assert.ok(Object.hasOwn(json.files,language==='typescript'?'package.json':'pyproject.toml'));
  }
  const diff=await send('/api/diff',{oldSpec:spec,newSpec:{...spec,paths:{}}});
  assert.equal(diff.status,200);
  assert.equal((await diff.json()).breaking,true);
});

test('rejects cross-site, wrong hosts, unexpected methods, and invalid input',async t=>{
  const {base,send}=await setup(t,{maxBody:1024});
  assert.equal((await send('/api/diff',{}, {headers:{origin:'https://not-local.invalid'}})).status,403);
  assert.equal((await send('/api/diff',{}, {headers:{'sec-fetch-site':'cross-site'}})).status,403);
  const otherHost = await new Promise((resolve,reject)=>{
    const req=request(base+'/api/health',{headers:{Host:'evil.example'}},res=>{res.resume();resolve(res.statusCode);});
    req.on('error',reject);req.end();
  });
  assert.equal(otherHost,403);
  assert.equal((await fetch(base+'/api/diff')).status,405);
  assert.equal((await send('/api/diff',{}, {headers:{'content-type':'text/plain'}})).status,415);
  assert.equal((await send('/api/diff','[', {raw:true})).status,400);
  assert.equal((await send('/api/diff',{text:'x'.repeat(2048)})).status,413);
  assert.equal((await send('/api/diff',{oldSpec:spec,newSpec:{...spec,paths:{$ref:'https://not-local.invalid'}}})).status,422);
  assert.equal((await fetch(base+'/src/local-server.mjs')).status,404);
  const example=await fetch(base+'/example.json');
  assert.equal(example.status,200);
  assert.match((await example.json()).openapi,/^3\./);
});

test('archive is safe, bounded, deterministic, and readable by Python ZIP tooling',async t=>{
  const {send}=await setup(t);
  const payload={language:'typescript',name:'@example/sdk',version:'0.1.0',spec};
  const response=await send('/api/archive',payload);
  assert.equal(response.status,200,await response.clone().text());
  assert.equal(response.headers.get('content-type'),'application/zip');
  assert.equal(response.headers.get('content-disposition'),'attachment; filename=example-sdk-0.1.0.zip');
  const bytes=Buffer.from(await response.arrayBuffer());
  const second=await send('/api/archive',payload);
  assert.deepEqual(bytes,Buffer.from(await second.arrayBuffer()));
  const py=spawnSync('python3',['-B','-c',[
    'import io, json, sys, zipfile',
    'with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as archive:',
    '    assert archive.testzip() is None',
    '    assert json.loads(archive.read("package.json"))["name"] == "@example/sdk"',
    '    assert all(not n.startswith("/") and ".." not in n.split("/") for n in archive.namelist())'
  ].join('\n')],{encoding:'utf8',input:bytes});
  assert.ifError(py.error);
  assert.equal(py.status,0,py.stderr);
  for (const path of ['../hello','/abs','nest\\oops','CON','a/..','bad.']) assert.throws(()=>storedZip({[path]:'x'}),/Unsafe/);
  assert.throws(()=>storedZip({'Demo.md':'a','demo.md':'b'}),/Unsafe/);
  assert.throws(()=>storedZip({'t.txt':'1234'},{limit:32}),/size limit/);
});
