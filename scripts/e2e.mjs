import { execFileSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, cpSync, writeFileSync, readFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';

const root=mkdtempSync(join(tmpdir(),'kachori-'));
const cwd=join(root,'repo');
const env={...process.env,PATH:root+':'+process.env.PATH, npm_config_prefer_offline:'true', UV_LINK_MODE:'copy'};
const run=(file,...args)=>execFileSync(file,args,{cwd,env,encoding:'utf8',stdio:'pipe'});
const git=(...args)=>run('git',...args);
const read=path=>readFileSync(join(cwd,path));
const write=(path,body)=>writeFileSync(join(cwd,path),body);
const uploads=[];
const server=createServer(async(req,res)=>{
  if(req.method==='GET') return res.writeHead(404).end('{}');
  const parts=[];
  for await (const chunk of req) parts.push(chunk);
  uploads.push({method:req.method, body:Buffer.concat(parts),auth:req.headers.authorization});
  res.writeHead(201,{'content-type':'application/json'}).end('{"ok":true}');
});
try {
  for (const path of ['api.json','sdk','src','bin','scripts','app','examples','test','package.json','.github']) {
    cpSync(path,join(cwd,path),{recursive:true});
  }
  writeFileSync(join(root,'gh'),`#!/bin/bash
set -eu
[[ "$1" == pr ]]
if [[ "$2" == list ]]; then
  if [[ -f ../pr ]]; then echo 1; fi
  exit 0
fi
[[ ! -f ../pr ]]
[[ "$2" == create && "$4" == main && "$6" == kachori/sdk-* ]]
cp "\${10}" ../pr
`,{mode:0o755});
  git('init','-b','main');
  git('config','user.name','Local test');
  git('config','user.email','test@example.invalid');
  git('init','--bare','../remote.git');
  git('remote','add','origin','../remote.git');
  git('add','.');
  git('commit','-m','Baseline');
  git('push','origin','main');
  const spec=JSON.parse(read('api.json'));
  spec.paths['/kachori-test']={get:{operationId:'kachoriTest',responses:{200:{description:'ok'}}}};
  write('api.json',JSON.stringify(spec));
  git('commit','-am','Add endpoint');
  git('push','origin','main');
  assert.throws(()=>run('node','bin/release.mjs','verify'),/Pending API/);
  run('bash','scripts/propose.sh');
  assert.match(read('../pr').toString(),/additive/);
  const branch=git('branch','--show-current').trim();
  assert.equal(git('rev-parse','origin/'+branch),git('rev-parse','HEAD'));
  git('switch','main');
  git('branch','-D',branch);
  run('bash','scripts/propose.sh');
  assert.equal(git('rev-parse','origin/'+branch),git('rev-parse','HEAD'));
  git('switch','main');
  git('merge','--no-ff','--no-edit',branch);
  git('push','origin','main');
  assert.match(run('bash','scripts/propose.sh'),/Already current/);
  const version=JSON.parse(read('sdk/state.json')).version;
  console.log('PR stub, real Git push and merge, no-op retry passed:',version);
  run('bash','scripts/build.sh');
  const files=readdirSync(join(cwd,'dist')).filter(f=>!f.startsWith('.'));
  assert.equal(files.length,2);
  assert.ok(files.every(f=>f.includes(version)));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+server.address().port+'/';
  Object.assign(env,{NODE_AUTH_TOKEN:'test-only',UV_PUBLISH_TOKEN:'test-only',NPM_REGISTRY:url,PYTHON_UPLOAD_URL:url});
  await promisify(execFile)('bash',['scripts/publish.sh'],{cwd,env,timeout:60000});
  assert.deepEqual(uploads.map(u=>u.method),['PUT','POST']);
  assert.ok(uploads.every(u=>u.auth));
  const pkg=JSON.parse(uploads[0].body);
  const tar=files.find(f=>f.endsWith('.tgz'));
  assert.deepEqual(Buffer.from(pkg._attachments[tar].data,'base64'),read('dist/'+tar));
  assert.ok(uploads[1].body.includes(read('dist/'+files.find(f=>f.endsWith('.whl')))));
  console.log('Both authenticated loopback uploads matched installed archives');
  write('sdk/typescript/src/index.ts','drift');
  assert.throws(()=>run('bash','scripts/publish.sh'),/drift/);
  console.log('Modified SDK blocked');
} catch(error) {
  console.error(error.stderr?.slice(-1500) || error);
  process.exitCode=1;
} finally {
  server.close();
  rmSync(root,{recursive:true,force:true});
}
