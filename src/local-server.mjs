import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { emit as typescript } from './emit-typescript.mjs';
import { emit as python } from './emit-python.mjs';
import { validate, diff } from './spec.mjs';
import { storedZip, bundleFilename } from './archive.mjs';

const languages = new Map([['typescript', typescript], ['python', python]]);
const isObject = (value) => value && typeof value === 'object' && !Array.isArray(value);
const MAX_BODY = 1024 * 1024;
const MAX_OUTPUT = 8 * 1024 * 1024;
const MAX_NODES = 50_000;
const MAX_DEPTH = 48;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function reply(res, status, payload, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    ...headers
  });
  res.end(JSON.stringify(payload));
}

function requireShape(json) {
  const stack = [[json, 0]];
  let visited = 0;
  while (stack.length) {
    const [value, depth] = stack.pop();
    if (++visited > MAX_NODES || depth > MAX_DEPTH) throw new HttpError(413, 'JSON is too complex');
    if (value !== null && typeof value === 'object') {
      for (const key of Object.keys(value)) stack.push([value[key], depth + 1]);
    }
  }
  if (!isObject(json)) throw new HttpError(400, 'Expected a JSON object');
  return json;
}

function readJson(req, maxBody) {
  const contentType = req.headers['content-type'] ?? '';
  if (!/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?\s*$/i.test(contentType) ||
      (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity')) {
    throw new HttpError(415, 'Send uncompressed application/json');
  }
  if (Number(req.headers['content-length']) > maxBody) throw new HttpError(413, 'Request body exceeds the size limit');
  return new Promise((resolve, reject) => {
    let count = 0;
    const chunks = [];
    const onData = (chunk) => {
      count += chunk.length;
      if (count > maxBody) {
        chunks.length = 0;
        req.pause();
        reject(new HttpError(413, 'Request body exceeds the size limit'));
      } else {
        chunks.push(chunk);
      }
    };
    req.on('data', onData);
    req.once('end', () => {
      try {
        resolve(requireShape(JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(Buffer.concat(chunks)))));
      } catch (error) {
        reject(error instanceof HttpError ? error : new HttpError(400, 'Invalid UTF-8 JSON'));
      }
    });
    req.once('error', () => reject(new HttpError(400, 'Request body could not be read')));
    req.once('aborted', () => reject(new HttpError(400, 'Request was interrupted')));
  });
}

export function makeLocalServer({ maxBody = MAX_BODY } = {}) {
  if (!Number.isSafeInteger(maxBody) || maxBody < 1 || maxBody > MAX_BODY) throw new Error('Invalid maximum body size');
  const server = createServer({
    requestTimeout: 15_000, headersTimeout: 5_000, keepAliveTimeout: 1_000,
    maxHeaderSize: 8192, insecureHTTPParser: false
  }, async (req, res) => {
    try {
      const port = req.socket.localPort;
      const expected = '127.0.0.1:' + port;
      // Reject alternate hosts and cross-origin browser requests, including DNS rebinding.
      if (req.headers.host !== expected ||
          (req.headers.origin !== undefined && req.headers.origin !== 'http://' + expected) ||
          (req.headers['sec-fetch-site'] !== undefined && !['same-origin','none'].includes(req.headers['sec-fetch-site']))) {
        return reply(res, 403, {error:'Use the local 127.0.0.1 origin'}, {Connection:'close'});
      }
      const route = req.url;
      if (route === '/' || route === '/example.json') {
        if (req.method !== 'GET') return reply(res,405,{error:'Use GET'},{Allow:'GET',Connection:'close'});
        const html = route === '/';
        let bytes;
        try {
          bytes = await readFile(new URL(html ? '../app/index.html' : '../examples/video-api.json', import.meta.url));
        } catch (error) {
          if (error.code === 'ENOENT') return reply(res,404,{error:'Local asset is not available'});
          throw error;
        }
        res.writeHead(200, {
          'Content-Type': html ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8',
          'Cache-Control':'no-store',
          'X-Content-Type-Options':'nosniff',
          'Content-Security-Policy': html
            ? "default-src 'none'; connect-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
            : "default-src 'none'; frame-ancestors 'none'"
        });
        return res.end(bytes);
      }
      if (route === '/api/health') {
        return req.method === 'GET'
          ? reply(res, 200, {status:'ok'})
          : reply(res, 405, {error:'Use GET'}, {Allow:'GET',Connection:'close'});
      }
      if (!['/api/generate','/api/archive','/api/diff'].includes(route)) return reply(res,404,{error:'Route not found'},{Connection:'close'});
      if (req.method !== 'POST') return reply(res,405,{error:'Use POST'},{Allow:'POST',Connection:'close'});
      const json = await readJson(req,maxBody);
      let output;
      try {
        if (route === '/api/diff') {
          if (!isObject(json.oldSpec) || !isObject(json.newSpec)) throw new Error('Provide oldSpec and newSpec objects');
          output = diff(validate(json.oldSpec), validate(json.newSpec));
        } else {
          const {language,name,version,spec} = json;
          if (!languages.has(language)) throw new Error('Choose typescript or python');
          if (typeof name !== 'string' || !name || name.length > 128) throw new Error('Provide a package name, at most 128 characters');
          if (typeof version !== 'string' || !version || version.length > 64) throw new Error('Provide a package version, at most 64 characters');
          if (!isObject(spec)) throw new Error('Provide an OpenAPI spec object');
          output = {language,name,version,files:languages.get(language)(validate(spec),{name,version})};
        }
      } catch (error) {
        throw new HttpError(422, 'Cannot process spec: ' + String(error.message ?? 'validation failed').slice(0, 240));
      }
      if (Buffer.byteLength(JSON.stringify(output)) > MAX_OUTPUT) throw new HttpError(413,'Generated output exceeds the size limit');
      if (route === '/api/archive') {
        let archive;
        try { archive = storedZip(output.files, {limit:MAX_OUTPUT}); }
        catch (error) { throw new HttpError(error.message.includes('size limit') ? 413 : 422,error.message); }
        res.writeHead(200, {
          'Content-Type':'application/zip',
          'Content-Disposition':'attachment; filename=' + bundleFilename(output.name,output.version),
          'Content-Length':archive.length,
          'Cache-Control':'no-store',
          'X-Content-Type-Options':'nosniff',
        });
        return res.end(archive);
      }
      return reply(res,200,output);
    } catch (error) {
      if (res.destroyed || res.headersSent) return;
      if (error instanceof HttpError) return reply(res,error.status,{error:error.message},{Connection:'close'});
      return reply(res,500,{error:'Internal server error'},{Connection:'close'});
    }
  });
  server.maxConnections = 24;
  server.setTimeout(20_000);
  return server;
}

export async function startLocalServer({ port = 4317, maxBody } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid local server port');
  const server = makeLocalServer({maxBody});
  return new Promise((resolve, reject) => {
    server.once('error',reject);
    server.listen({port,host:'127.0.0.1',exclusive:true},() => {
      server.off('error',reject);
      resolve(server);
    });
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const raw = process.argv[2] ?? '4317';
  const port = /^\d+$/.test(raw) && process.argv.length < 4 ? Number(raw) : Number.NaN;
  startLocalServer({port}).then(server => {
    const base = 'http://127.0.0.1:' + server.address().port;
    console.log('Kachori local API: ' + base);
  }).catch(error => {
    console.error('Local API could not start: ' + error.message);
    process.exitCode = 1;
  });
}
