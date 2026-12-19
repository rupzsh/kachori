import test from 'node:test';
import assert from 'node:assert/strict';
import { validate, diff } from '../src/spec.mjs';

const op = {operationId:'listJobs', responses:{200:{description:'OK'}}};
const spec = () => ({openapi:'3.1.0',info:{title:'Jobs',version:'1.0'},paths:{'/jobs':{get:structuredClone(op)}}});
test('validates and preserves input identity',()=> {
  const a=spec(); a.components={schemas:{'A/B':{type:'string'},B:{$ref:'#/components/schemas/A~1B'}}};
  assert.strictEqual(validate(a),a);
});
test('rejects external and missing references',()=> {
  const a=spec(); a.components={schemas:{A:{$ref:'https://example.invalid/schema'}}};
  assert.throws(()=>validate(a),/only local/);
  a.components.schemas.A.$ref='#/components/schemas/missing';
  assert.throws(()=>validate(a),/unresolved/);
});
test('rejects bad versions, missing responses and duplicate ids',()=> {
  const a=spec();
  assert.throws(()=>validate({...a,openapi:'2.0'}),/versions/);
  assert.throws(()=>validate({...a,paths:{'/bad':{get:{}}}}),/HTTP response/);
  a.paths['/dup']={get:structuredClone(op)};
  assert.throws(()=>validate(a),/duplicate/);
});
test('supports cyclic schema references but rejects cyclic JS values',()=> {
  const a=spec(); a.components={schemas:{Tree:{properties:{child:{$ref:'#/components/schemas/Tree'}}}}};
  assert.strictEqual(validate(a),a);
  a.components.schemas.A=a.components;
  assert.throws(()=>validate(a),/cyclic JavaScript/);
});
test('recognizes endpoint additions and removals, ignores narrative metadata',()=> {
  const a=spec(); const b=spec();
  b.info.version='1.1'; b.paths['/jobs'].get.summary='new summary';
  b.paths['/job']={post:{...structuredClone(op),operationId:'newJob'}};
  const delta=diff(a,b); assert.equal(delta.breaking,false);
  assert.deepEqual(delta.changes.map(x=>x.kind),['endpoint_added']);
  assert.equal(diff(b,a).breaking,true);
});
test('flags structural and security changes conservatively',()=> {
  const a=spec(); const b=spec(); b.paths['/jobs'].get.security=[{token:[]}];
  assert.equal(diff(a,b).breaking,true);
  a.components={schemas:{Obj:{properties:{description:{type:'string'}}}}};
  b.components={schemas:{Obj:{properties:{description:{type:'number'}}}}};
  assert.ok(diff(a,b).changes.some(x=>x.path.endsWith('/properties/description/type')));
});
test('allows property names that resemble reference keywords',()=> {
  const a=spec();
  a.components={schemas:{Obj:{properties:{'$ref':{type:'string'},'x-field':{$ref:'#/components/schemas/Obj'}}}}};
  assert.strictEqual(validate(a),a);
  a.components.schemas.Obj.properties['x-field'].$ref='https://example.invalid/outside';
  assert.throws(()=>validate(a),/only local/);
});
