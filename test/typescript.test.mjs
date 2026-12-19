import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {emit} from '../src/emit-typescript.mjs';

const spec={openapi:'3.1.0',servers:[{url:'https://example.test/v1'}],components:{
  schemas:{Video:{type:'object',required:['id'],properties:{id:{type:'string'}}}},
  securitySchemes:{token:{type:'http',scheme:'bearer'}}
},security:[{token:[]}],paths:{
  '/videos/{video_id}':{get:{operationId:'getVideo',parameters:[
    {name:'video_id',in:'path',required:true,schema:{type:'string'}},
    {name:'names',in:'query',schema:{type:'array',items:{type:'string'}}}
  ],responses:{200:{content:{'application/json':{schema:{$ref:'#/components/schemas/Video'}}}}}}},
  '/videos':{post:{operationId:'createVideo',requestBody:{required:true,content:{'application/json':{schema:{type:'object',properties:{prompt:{type:'string'}},required:['prompt']}}}},responses:{201:{content:{'application/json':{schema:{$ref:'#/components/schemas/Video'}}}}}}}
}};

test('deterministic package and validated unsupported input',()=>{
  assert.deepEqual(emit(spec),emit(structuredClone(spec)));
  assert.match(emit(spec)['src/index.ts'],/export type Schema_video = \{ "id": string \}/);
  assert.throws(()=>emit(spec,{name:'bad name'}),/Invalid npm/);
  assert.throws(()=>emit({...spec, paths:{'//host':{}}}),/Invalid operation path/);
  assert.throws(()=>emit({...spec,components:{...spec.components,securitySchemes:{token:{type:'http',scheme:'basic'}}}}),/Unsupported security/);
});

test('generated TS runtime: path encoding, auth, JSON, errors and no cross-origin path',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sdk-foundry-ts-'));
  try {
    for(const [rel,data] of Object.entries(emit(spec))){
      const file=join(dir,rel);await mkdir(dirname(file),{recursive:true});await writeFile(file,data);
    }
    const {Client,ApiError}=await import(pathToFileURL(join(dir,'src/index.ts')).href);
    const calls=[];
    const client=new Client({credentials:{token:'demo'},fetch:async (url, options)=>{
      calls.push([url,options]);
      return String(url).includes('missing')? Response.json({error:'no'},{status:404}):Response.json({id:'v1'});
    }});
    assert.deepEqual(await client.getVideo({path:{video_id:'a/b'},query:{names:['a,a','b']}}),{id:'v1'});
    assert.equal(calls[0][0].href,'https://example.test/v1/videos/a%2Fb?names=a%2Ca&names=b');
    assert.equal(calls[0][1].headers.get('authorization'),'Bearer demo');
    assert.deepEqual(await client.createVideo({body:{prompt:'clouds'}}),{id:'v1'});
    assert.equal(calls[1][1].body,'{"prompt":"clouds"}');
    await assert.rejects(client.getVideo({path:{video_id:'missing'}}),e=>e instanceof ApiError && e.status===404 && e.body.error==='no');
    await assert.rejects(client.getVideo({path:{video_id:'..'}}),/Dot segments/);
    await assert.rejects(new Client().getVideo({path:{video_id:'v1'}}),/Missing credentials/);
    const guarded=new Client({baseUrl:'https://example.test//wrong.test',credentials:{token:'demo'},fetch:async url=>{assert.equal(url.origin,'https://example.test');return Response.json({id:'v1'});}});
    assert.deepEqual(await guarded.createVideo({body:{prompt:'clouds'}}),{id:'v1'});
  } finally {await rm(dir,{recursive:true,force:true});}
});
