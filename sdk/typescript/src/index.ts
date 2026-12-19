export interface ClientOptions {
  baseUrl?: string;
  credentials?: Readonly<Record<string, string>>;
  headers?: HeadersInit;
  fetch?: typeof globalThis.fetch;
}

export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  readonly headers: Headers;
  constructor(status: number, body: unknown, headers: Headers) {
    super('API returned HTTP ' + status);
    this.status = status;
    this.body = body;
    this.headers = headers;
    this.name = 'ApiError';
  }
}

type Parameters = {
  path?: object;
  query?: object;
  header?: object;
  body?: unknown;
  signal?: AbortSignal;
};

type Operation = {
  method: string;
  path: string;
  body?: string;
  bodyRequired: boolean;
  params: Array<{ in: 'path' | 'query' | 'header'; name: string; required: boolean; explode: boolean }>;
  auth: Array<Array<{key: string; in: 'header' | 'query'; name: string; prefix: string}>>;
};

function field(values: object | undefined, name: string): unknown {
  return values && Object.hasOwn(values, name) ? (values as Record<string, unknown>)[name] : undefined;
}
function scalar(value: unknown): string {
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string') return String(value);
  if (value === null) return '';
  throw new TypeError('Expected a scalar parameter');
}

async function request(config: ClientOptions, op: Operation, args: Parameters): Promise<unknown> {
  const rawBase = config.baseUrl;
  if (!rawBase) throw new TypeError('Specify an absolute HTTP(S) baseUrl');
  const base = new URL(rawBase);
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.hash || base.search) {
    throw new TypeError('Expected an HTTP(S) baseUrl without credentials, a query, or a fragment');
  }
  const search = new URLSearchParams();
  const headers = new Headers(config.headers);
  const defaults = new Headers();
  defaults.set('accept', 'application/json');
  if (!headers.has('accept')) headers.set('accept', defaults.get('accept')!);
  let path = op.path;
  for (const p of op.params) {
    const value = field(args[p.in], p.name);
    if (value === undefined) {
      if (p.required) throw new TypeError('Missing ' + p.in + ' parameter: ' + p.name);
      continue;
    }
    const items = Array.isArray(value) ? value.map(scalar) : [scalar(value)];
    if (p.in === 'query') {
      if (p.explode) for (const item of items) search.append(p.name, item);
      else search.append(p.name, items.join(','));
    } else if (p.in === 'header') headers.set(p.name, items.join(','));
    else path = path.replaceAll('{' + p.name + '}', () => items.map(encodeURIComponent).join(','));
  }
  if (path.split('/').some(segment => /^(?:\.|%2e){1,2}$/i.test(segment))) {
    throw new TypeError('Dot segments are not permitted in operation paths');
  }
  const credentials = config.credentials;
  if (op.auth.length) {
    const selected = op.auth.find(group => group.every(rule => {
      const value = field(credentials, rule.key);
      return typeof value === 'string' && value.length > 0;
    }));
    if (!selected) throw new TypeError('Missing credentials for operation');
    for (const rule of selected) {
      const value = rule.prefix + String(field(credentials, rule.key));
      if (rule.in === 'header') headers.set(rule.name, value);
      else search.set(rule.name, value);
    }
  }
  const url = new URL(base.origin);
  url.pathname = base.pathname.replace(/\/$/, '') + path;
  url.search = search.toString();
  let body: string | undefined;
  if (op.bodyRequired && args.body === undefined) throw new TypeError('Missing request body');
  if (op.body && args.body !== undefined) {
    headers.set('content-type', op.body);
    body = JSON.stringify(args.body);
  }
  const response = await (config.fetch ?? globalThis.fetch)(url, { method: op.method, headers, body, signal: args.signal, redirect: 'error' });
  const payloadText = await response.text();
  let payload: unknown;
  if (payloadText) {
    if (/[/+]json(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
      try { payload = JSON.parse(payloadText); }
      catch (err) {
        if (response.ok) throw new TypeError('API returned invalid JSON', { cause: err });
        payload = payloadText;
      }
    } else payload = payloadText;
  }
  if (!response.ok) throw new ApiError(response.status, payload, response.headers);
  return payload;
}
export type Schema_createVideoRequest = { "prompt": string; "seconds"?: number };
export type Schema_error = { "message": string };
export type Schema_videoJob = { "preview_url"?: string; "state": "queued" | "complete"; "video_id": string };
export class Client {
  private readonly config: ClientOptions;
  constructor(config: ClientOptions = {}) { this.config = { ...config, baseUrl: config.baseUrl ?? "http://127.0.0.1:8641" }; }
  getHealth(args: { signal?: AbortSignal } = {}): Promise<undefined> { return request(this.config, {"method":"GET","path":"/health","bodyRequired":false,"params":[],"auth":[]}, args) as Promise<undefined>; }
  createVideo(args: { body: Schema_createVideoRequest; signal?: AbortSignal }): Promise<Schema_videoJob> { return request(this.config, {"method":"POST","path":"/videos","body":"application/json","bodyRequired":true,"params":[],"auth":[[{"key":"ApiToken","in":"header","name":"Authorization","prefix":"Bearer "}]]}, args) as Promise<Schema_videoJob>; }
  getVideo(args: { path: { "video_id": string }; query?: { "include_preview"?: boolean }; signal?: AbortSignal }): Promise<Schema_videoJob> { return request(this.config, {"method":"GET","path":"/videos/{video_id}","bodyRequired":false,"params":[{"name":"video_id","in":"path","required":true,"explode":false},{"name":"include_preview","in":"query","required":false,"explode":true}],"auth":[[{"key":"ApiToken","in":"header","name":"Authorization","prefix":"Bearer "}]]}, args) as Promise<Schema_videoJob>; }
}
