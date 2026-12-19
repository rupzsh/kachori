const q = JSON.stringify;
const methods = ['get','post','put','patch','delete','head','options','trace'];
const reserved = new Set('await break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with yield arguments constructor request then config prototype __proto__'.split(' '));
const own=(obj,key)=>obj != null && Object.hasOwn(obj,key);
const get=(obj,key)=>own(obj,key)?obj[key]:undefined;
const nameOf=(label,fallback)=>{const words=String(label??'').match(/[a-zA-Z0-9]+/g)??[]; const joined=words.map((w,i)=>i?w[0].toUpperCase()+w.slice(1):w[0].toLowerCase()+w.slice(1)).join('')||fallback;return /^[A-Za-z]/.test(joined)&&!reserved.has(joined)?joined:'api'+joined[0].toUpperCase()+joined.slice(1);};
const compare=(a,b)=>a<b?-1:a>b?1:0;
const keys=(o)=>Object.keys(o??{}).sort(compare);
const entries=(o)=>keys(o).map(k=>[k,o[k]]);
function resolve(doc, obj, seen=new Set()) {
  if (!obj?.$ref) return obj;
  const ref=obj.$ref; if(typeof ref!=='string'||!ref.startsWith('#/')||seen.has(ref)) throw Error('Unsupported or circular reference: '+ref);
  let v=doc; for(const token of decodeURIComponent(ref.slice(2)).split('/'))v=get(v,token.replace(/~1/g,'/').replace(/~0/g,'~'));
  if(v===undefined) throw Error('Missing reference: '+ref);
  return resolve(doc,v,new Set([...seen,ref]));
}
export function emit(spec,{name='generated-api',version='1.0.0'}={}) {
 if(!/^3\./.test(spec?.openapi??''))throw Error('Expected OpenAPI 3');
 if(!/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name)||name.length>214)throw Error('Invalid npm package name');
 if(!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version))throw Error('Invalid package version');
 const allocations=new Set(); const aliases=new Map();
 for(const k of keys(spec.components?.schemas)){let s='Schema_'+nameOf(k,'model');while(allocations.has(s))s+='_';allocations.add(s);aliases.set(k,s);}
 function schema(s,depth=0){
  if(depth>40)throw Error('Schema nesting exceeds limit');
  if(!s||s===true)return 'unknown';if(s===false)return 'never';
  if(s.$ref){const m=typeof s.$ref==='string'&&s.$ref.match(/^#\/components\/schemas\/([^/]+)$/);const k=m&&decodeURIComponent(m[1]).replace(/~1/g,'/').replace(/~0/g,'~'); if(k&&aliases.has(k))return aliases.get(k);return schema(resolve(spec,s),depth+1);}
  const of=x=>schema(x,depth+1); let t;
  const enumType=(x)=>['string','number','boolean'].includes(typeof x)||x===null?q(x):'unknown';
  if(own(s,'const'))t=enumType(s.const);else if(Array.isArray(s.enum))t=s.enum.map(enumType).join(' | ')||'never';
  else if(s.oneOf||s.anyOf||s.allOf){const group=s.oneOf||s.anyOf||s.allOf;t=group.map(x=>'('+of(x)+')').join(s.oneOf||s.anyOf?' | ':' & ')||'unknown';}
  else if(Array.isArray(s.type)){t=s.type.map(type=>'('+of({...s,type,nullable:false})+')').join(' | ')||'never';}
  else if(s.type==='array')t='Array<'+of(s.items)+'>';
  else if(s.type==='object'||s.properties||s.additionalProperties){const props=entries(s.properties).map(([k,v])=>q(k)+(s.required?.includes(k)?'':'?')+': '+of(v));
    t=props.length?'{ '+props.join('; ')+' }':s.additionalProperties===false?'Record<string, never>':'Record<string, '+of(s.additionalProperties)+'>';if(props.length&&s.additionalProperties)t='('+t+' & Record<string, unknown>)';
  } else t=({integer:'number',number:'number',string:'string',boolean:'boolean',null:'null'})[s.type]??'unknown';
  return s.nullable?'('+t+') | null':t;
 }
 const emitted=[];const names=new Set();
 const servers=(spec.servers??[]).map(s=>s.url?.replace(/\{([^{}]+)\}/g,(_,key)=>String(get(s.variables,key)?.default??'{'+key+'}')));
 for(const [path,raw] of entries(spec.paths)){
  if(!path.startsWith('/')||path.startsWith('//')||/[\\?#\x00-\x20]/.test(path))throw Error('Invalid operation path: '+path);
  const item=resolve(spec,raw);
  for(const method of methods){
   const op=item?.[method];if(!op)continue;
   let fn=nameOf(op.operationId??method+' '+path,'operation');while(names.has(fn))fn+='_';names.add(fn);
   const params=new Map();for(const r of [...(item.parameters??[]),...(op.parameters??[])]){const p=resolve(spec,r);if(!['path','query','header'].includes(p.in))throw Error('Unsupported parameter location: '+p.in);
     if(typeof p.name!=='string'||!p.name)throw Error('Invalid parameter name');
     const defaultStyle=p.in==='query'?'form':'simple';if(p.style&&p.style!==defaultStyle)throw Error('Unsupported parameter style: '+p.style);
     if(p.content||p.allowReserved||p.schema?.type==='object'||p.in!=='query'&&p.explode)throw Error('Unsupported parameter serialization: '+p.name);
     params.set(p.in+'\0'+p.name,{...p,required:p.in==='path'||p.required});}
   for(const match of path.matchAll(/\{([^{}]+)\}/g)){if(!params.has('path\0'+match[1]))throw Error('Missing path parameter: '+match[1]);}
   const body=resolve(spec,op.requestBody);const media=body&&entries(body.content).find(([k])=>isJson(k));
   if(body&&!media)throw Error('Only JSON request bodies are supported');
   const responses=entries(op.responses).filter(([k])=>/^2[0-9X]{2}$/.test(k)).map(([,v])=>resolve(spec,v));
   const success=responses.flatMap(v=>{const media=entries(v?.content).filter(([k])=>isJson(k)); return media.length?media.map(([,v])=>schema(v.schema)):Object.keys(v?.content??{}).length?['string']:['undefined'];});
   const security=op.security??spec.security??[];
   const auth=security.map(group=>entries(group).map(([k])=>{const v=resolve(spec,get(spec.components?.securitySchemes,k));if(v?.type==='http'&&/^bearer$/i.test(v.scheme))return{key:k,in:'header',name:'Authorization',prefix:'Bearer '};
     if(v?.type==='apiKey'&&['header','query'].includes(v.in)&&typeof v.name==='string')return{key:k,in:v.in,name:v.name,prefix:''};throw Error('Unsupported security scheme: '+k);}));
   const fields=[];for(const group of ['path','query','header']){const p=[...params.values()].filter(v=>v.in===group);if(p.length)fields.push([p.some(v=>v.required),group,'{ '+p.map(v=>q(v.name)+(v.required?'':'?')+': '+schema(v.schema)).join('; ')+' }']);}
   if(media)fields.push([Boolean(body.required),'body',schema(media[1].schema)]);fields.push([false,'signal','AbortSignal']);
   const signature='{ '+fields.map(([required,k,t])=>k+(required?'':'?')+': '+t).join('; ')+' }';
   const meta={method:method.toUpperCase(),path,body:media?.[0],bodyRequired:Boolean(body?.required),params:[...params.values()].map(p=>({name:p.name,in:p.in,required:Boolean(p.required),explode:p.explode??p.in==='query'})),auth};
   emitted.push({fn,signature,isRequired:fields.some(v=>v[0]),returnType:[...new Set(success)].join(' | ')||'unknown',meta});
  }
 }
 const source=runtime+ '\n'+[...aliases].map(([k,v])=>'export type '+v+' = '+schema(spec.components.schemas[k])+';').join('\n')+'\n'+
 'export class Client {\n  private readonly config: ClientOptions;\n  constructor(config: ClientOptions = {}) { this.config = { ...config, baseUrl: config.baseUrl ?? '+q(servers[0]??'')+' }; }\n'+
 emitted.map(({fn,signature,isRequired,returnType,meta})=>'  '+fn+'(args: '+signature+(isRequired?'':' = {}')+'): Promise<'+returnType+'> { return request(this.config, '+q(meta)+', args) as Promise<'+returnType+'>; }').join('\n')+'\n}\n';
 const pkg={name,version,type:'module',main:'./dist/index.js',types:'./dist/index.d.ts',exports:{'.':{types:'./dist/index.d.ts',import:'./dist/index.js'}},files:['dist'],scripts:{build:'tsc',prepack:'npm run build'},engines:{node:'>=18'},devDependencies:{typescript:'^5.6.0'}};
 return {'package.json':qPretty(pkg),'tsconfig.json':qPretty({compilerOptions:{target:'ES2022',module:'NodeNext',moduleResolution:'NodeNext',declaration:true,strict:true,outDir:'dist',rootDir:'src',noEmitOnError:true},include:['src']}),'src/index.ts':source,'README.md':'# '+name+'\n\nGenerated OpenAPI client. Run `npm install` then `npm run build`.\n\nImport `Client` and `ApiError` from `'+name+'`; set `baseUrl` explicitly if the spec does not include an absolute server URL. Pass credentials by OpenAPI scheme name in `credentials`.\n\nSupported: JSON request/response bodies, scalar and array path/query/header parameters, bearer tokens and header/query API keys. Text responses are returned as strings. No automatic retries or credentials discovery.\n'};
}
function qPretty(v){return JSON.stringify(v,null,2)+'\n';}
function isJson(s){return /^application\/(?:json|[^;]+\+json)(?:;|$)/i.test(s);}
const runtime = "export interface ClientOptions {\n  baseUrl?: string;\n  credentials?: Readonly<Record<string, string>>;\n  headers?: HeadersInit;\n  fetch?: typeof globalThis.fetch;\n}\n\nexport class ApiError extends Error {\n  readonly status: number;\n  readonly body: unknown;\n  readonly headers: Headers;\n  constructor(status: number, body: unknown, headers: Headers) {\n    super('API returned HTTP ' + status);\n    this.status = status;\n    this.body = body;\n    this.headers = headers;\n    this.name = 'ApiError';\n  }\n}\n\ntype Parameters = {\n  path?: object;\n  query?: object;\n  header?: object;\n  body?: unknown;\n  signal?: AbortSignal;\n};\n\ntype Operation = {\n  method: string;\n  path: string;\n  body?: string;\n  bodyRequired: boolean;\n  params: Array<{ in: 'path' | 'query' | 'header'; name: string; required: boolean; explode: boolean }>;\n  auth: Array<Array<{key: string; in: 'header' | 'query'; name: string; prefix: string}>>;\n};\n\nfunction field(values: object | undefined, name: string): unknown {\n  return values && Object.hasOwn(values, name) ? (values as Record<string, unknown>)[name] : undefined;\n}\nfunction scalar(value: unknown): string {\n  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string') return String(value);\n  if (value === null) return '';\n  throw new TypeError('Expected a scalar parameter');\n}\n\nasync function request(config: ClientOptions, op: Operation, args: Parameters): Promise<unknown> {\n  const rawBase = config.baseUrl;\n  if (!rawBase) throw new TypeError('Specify an absolute HTTP(S) baseUrl');\n  const base = new URL(rawBase);\n  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.hash || base.search) {\n    throw new TypeError('Expected an HTTP(S) baseUrl without credentials, a query, or a fragment');\n  }\n  const search = new URLSearchParams();\n  const headers = new Headers(config.headers);\n  const defaults = new Headers();\n  defaults.set('accept', 'application/json');\n  if (!headers.has('accept')) headers.set('accept', defaults.get('accept')!);\n  let path = op.path;\n  for (const p of op.params) {\n    const value = field(args[p.in], p.name);\n    if (value === undefined) {\n      if (p.required) throw new TypeError('Missing ' + p.in + ' parameter: ' + p.name);\n      continue;\n    }\n    const items = Array.isArray(value) ? value.map(scalar) : [scalar(value)];\n    if (p.in === 'query') {\n      if (p.explode) for (const item of items) search.append(p.name, item);\n      else search.append(p.name, items.join(','));\n    } else if (p.in === 'header') headers.set(p.name, items.join(','));\n    else path = path.replaceAll('{' + p.name + '}', () => items.map(encodeURIComponent).join(','));\n  }\n  if (path.split('/').some(segment => /^(?:\\.|%2e){1,2}$/i.test(segment))) {\n    throw new TypeError('Dot segments are not permitted in operation paths');\n  }\n  const credentials = config.credentials;\n  if (op.auth.length) {\n    const selected = op.auth.find(group => group.every(rule => {\n      const value = field(credentials, rule.key);\n      return typeof value === 'string' && value.length > 0;\n    }));\n    if (!selected) throw new TypeError('Missing credentials for operation');\n    for (const rule of selected) {\n      const value = rule.prefix + String(field(credentials, rule.key));\n      if (rule.in === 'header') headers.set(rule.name, value);\n      else search.set(rule.name, value);\n    }\n  }\n  const url = new URL(base.origin);\n  url.pathname = base.pathname.replace(/\\/$/, '') + path;\n  url.search = search.toString();\n  let body: string | undefined;\n  if (op.bodyRequired && args.body === undefined) throw new TypeError('Missing request body');\n  if (op.body && args.body !== undefined) {\n    headers.set('content-type', op.body);\n    body = JSON.stringify(args.body);\n  }\n  const response = await (config.fetch ?? globalThis.fetch)(url, { method: op.method, headers, body, signal: args.signal, redirect: 'error' });\n  const payloadText = await response.text();\n  let payload: unknown;\n  if (payloadText) {\n    if (/[/+]json(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {\n      try { payload = JSON.parse(payloadText); }\n      catch (err) {\n        if (response.ok) throw new TypeError('API returned invalid JSON', { cause: err });\n        payload = payloadText;\n      }\n    } else payload = payloadText;\n  }\n  if (!response.ok) throw new ApiError(response.status, payload, response.headers);\n  return payload;\n}";
