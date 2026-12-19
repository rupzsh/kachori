import { isDeepStrictEqual } from 'node:util';

const methods = new Set('get put post delete options head patch trace'.split(' '));
const keyMaps = new Set(['properties','patternProperties','$defs','definitions','schemas','headers','content','responses','securitySchemes','requestBodies','pathItems','callbacks','links','examples','dependentSchemas','mapping']);
const own = (o,k) => Object.hasOwn(o,k);
const object = o => o !== null && typeof o === 'object' && !Array.isArray(o);
const string = s => typeof s === 'string' && s.trim().length > 0;
const escape = s => String(s).replaceAll('~','~0').replaceAll('/','~1');
const error = (p,m) => { throw new TypeError(p + ': ' + m); };
const expect = (condition,p,m) => { if (!condition) error(p,m); };

function reference(root, ref, path) {
  expect(typeof ref === 'string' && ref.startsWith('#/'),path,'only local JSON Pointer references (#/...) are supported');
  let fragment;
  try { fragment = decodeURIComponent(ref.slice(1)); } catch { error(path,'invalid URI fragment'); }
  let current = root;
  for (const part of fragment.slice(1).split('/')) {
    expect(!/~(?:[^01]|$)/u.test(part),path,'invalid JSON Pointer escape');
    const key = part.replaceAll('~1','/').replaceAll('~0','~');
    expect(current !== null && typeof current === 'object' && own(current,key)
      && (!Array.isArray(current) || /^(0|[1-9][0-9]*)$/u.test(key)),path,'unresolved reference ' + ref);
    current = current[key];
  }
  return current;
}

export function validate(spec) {
  const visiting = new Set();
  function walk(value,p,depth,opaque=false,map=false) {
    expect(depth <= 128,p,'JSON nesting exceeds 128 levels');
    if (value === null || typeof value === 'boolean' || typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))) return;
    expect(typeof value === 'object' && value !== null,p,'expected a JSON value');
    expect(Array.isArray(value) || [Object.prototype,null].includes(Object.getPrototypeOf(value)),p,'expected a JSON object');
    expect(!visiting.has(value),p,'cyclic JavaScript objects are not JSON');
    visiting.add(value);
    if (Array.isArray(value)) {
      for (let i=0;i<value.length;i++) walk(value[i],p+'/'+i,depth+1,opaque);
    } else {
      for (const [key,child] of Object.entries(value)) {
        const cp=p+'/'+escape(key);
        if (!opaque && !map && (key === '$ref' || key === '$dynamicRef' || key === '$recursiveRef')) {
          expect(key === '$ref',cp,'dynamic and recursive reference keywords are not supported');
          reference(spec,child,cp);
        }
        if (!opaque && !map && key === '$id') error(cp,'schema base URI overrides are not supported');
        walk(child,cp,depth+1,opaque || (!map && (key.startsWith('x-') || ['example','default','const','enum'].includes(key))), !map && keyMaps.has(key));
      }
    }
    visiting.delete(value);
  }
  expect(object(spec),'#','expected an OpenAPI JSON object');
  expect(typeof spec.openapi === 'string' && /^3\.[01]\.\d+$/u.test(spec.openapi),'#/openapi','supported versions are OpenAPI 3.0.x and 3.1.x');
  expect(object(spec.info),'#/info','expected an info object');
  expect(string(spec.info.title),'#/info/title','expected a nonempty title');
  expect(string(spec.info.version),'#/info/version','expected a nonempty version');
  expect(object(spec.paths),'#/paths','expected a paths object');
  walk(spec,'#',0);
  const ids=new Set();
  for (const [path,item] of Object.entries(spec.paths)) {
    if (path.startsWith('x-')) continue;
    const p='#/paths/'+escape(path);
    expect(path.startsWith('/'),p,'expected an endpoint path starting with /');
    expect(object(item),p,'expected a path item object');
    let resolved=item;
    const refs=new Set();
    while (own(resolved,'$ref')) {
      expect(!refs.has(resolved.$ref),p,'circular path item reference');
      refs.add(resolved.$ref);
      resolved=reference(spec,resolved.$ref,p+'/$ref');
      expect(object(resolved),p,'path item reference must resolve to an object');
    }
    for (const [method,op] of Object.entries(resolved)) {
      if (!methods.has(method)) continue;
      const mp=p+'/'+method;
      expect(object(op),mp,'expected an operation object');
      expect(object(op.responses) && Object.keys(op.responses).some(k=>k==='default'||/^[1-5](?:\d{2}|XX)$/u.test(k)),mp+'/responses','expected at least one HTTP response');
      if (own(op,'operationId')) {
        expect(string(op.operationId),mp+'/operationId','expected a nonempty operationId');
        expect(!ids.has(op.operationId),mp+'/operationId','duplicate operationId '+op.operationId);
        ids.add(op.operationId);
      }
    }
  }
  return spec;
}

const ignored = new Set(['description','summary','example','examples','externalDocs','tags','title','$comment']);
const metadataContext = p => /(?:^#\/?$|\/info$|\/(?:get|put|post|delete|options|head|patch|trace)$)/u.test(p);
const maps = new Set([...keyMaps,'parameters']);
function documentationKey(parent,key) {
  if (key.startsWith('x-')) return !Array.from(maps).some(k => parent.endsWith('/'+k));
  if (key === 'version' && parent === '#/info') return true;
  if (!ignored.has(key)) return false;
  if (metadataContext(parent)) return true;
  const last = parent.slice(parent.lastIndexOf('/')+1);
  return !maps.has(last) && (key==='description' || key==='summary' || key==='example' || key==='$comment');
}

export function diff(oldSpec,newSpec) {
  validate(oldSpec); validate(newSpec);
  const changes = [];
  function add(severity,kind,path) { changes.push({severity,kind,path,message:kind.replaceAll('_',' ') + ' at ' + path}); }
  function visit(before,after,path) {
    if (isDeepStrictEqual(before,after)) return;
    if (!(object(before) && object(after))) {
      add('breaking','changed',path);
      return;
    }
    for (const key of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
      if (documentationKey(path,key)) continue;
      const p=path+'/'+escape(key);
      const endpoint=path==='#/paths' || (path.startsWith('#/paths/') && path.split('/').length===3 && methods.has(key));
      if (!own(after,key)) add('breaking', endpoint?'endpoint_removed':'removed', p);
      else if (!own(before,key)) add(endpoint?'non-breaking':'breaking',endpoint?'endpoint_added':'added',p);
      else visit(before[key],after[key],p);
    }
  }
  visit(oldSpec,newSpec,'#');
  return {breaking:changes.some(item=>item.severity==='breaking'),changes};
}
