const own = (obj, key) => Object.hasOwn(obj ?? {}, key);
const methods = new Set(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']);
const pyKeywords = new Set('and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield'.toLowerCase().split(' '));
const identifier = (name) => {
  let id = name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase();
  if (!id || /^\d/.test(id) || pyKeywords.has(id)) id = 'op_' + id;
  return id;
};
function resolve(spec, object) {
  const visited = new Set();
  while (object?.$ref !== undefined) {
    const ref = object.$ref;
    if (typeof ref !== 'string' || !ref.startsWith('#/') || visited.has(ref)) throw new Error('Unsupported Python SDK reference: ' + ref);
    visited.add(ref);
    const keys = decodeURIComponent(ref.slice(2)).split('/').map((key) => key.replace(/~1/g, '/').replace(/~0/g, '~'));
    object = keys.reduce((value, key) => own(value, key) ? value[key] : undefined, spec);
    if (!object) throw new Error('Missing Python SDK reference: ' + ref);
  }
  return object;
}

export function emit(spec, options = {}) {
  const name = options.name ?? 'generated-sdk';
  const version = options.version ?? '0.1.0';
  if (!/^[a-zA-Z0-9](?:[a-zA-Z0-9_.-]*[a-zA-Z0-9])?$/.test(name)) throw new Error('Invalid Python distribution name: ' + name);
  if (!/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:(?:a|b|rc)\d+)?$/.test(version)) throw new Error('Python SDK version must be X.Y.Z or a PEP 440 a/b/rc prerelease.');
  const moduleName = name.replace(/[-.]+/g, '_').toLowerCase();
  const mod = /^\d/.test(moduleName) || pyKeywords.has(moduleName) ? 'sdk_' + moduleName : moduleName;
  const names = new Set(['request', 'base_url', 'credentials', 'timeout', 'op_']);
  const operations = {};
  const securitySchemes = Object.fromEntries(Object.entries(spec.components?.securitySchemes ?? {}).map(([key, val]) => {
    const s = resolve(spec, val);
    if (s.type === 'http' && ['bearer', 'basic'].includes(s.scheme?.toLowerCase())) return [key, {type: s.scheme.toLowerCase()}];
    if (s.type === 'apiKey' && ['query', 'header', 'cookie'].includes(s.in)) return [key, {type: 'apiKey', in: s.in, name: s.name}];
    if (s.type === 'oauth2' || s.type === 'openIdConnect') return [key, {type: 'bearer'}];
    return [key, {type: 'unsupported'}];
  }));
  const definitions = [];
  for (const path of Object.keys(spec.paths ?? {}).sort()) {
    if (!path.startsWith('/') || path.startsWith('//')) throw new Error('Invalid Python SDK operation path: ' + path);
    const pathItem = resolve(spec, spec.paths[path]);
    for (const method of Object.keys(pathItem).sort().filter(k => methods.has(k))) {
      const op = pathItem[method];
      const id = identifier(op.operationId || (method + ' ' + path));
      if (names.has(id)) throw new Error('Duplicate or reserved Python method: ' + id);
      names.add(id);
      const params = new Map();
      for (const value of [...(pathItem.parameters ?? []), ...(op.parameters ?? [])]) {
        const param = resolve(spec, value);
        if (!['path', 'query', 'header', 'cookie'].includes(param.in)) throw new Error('Unsupported Python parameter location: ' + param.in);
        const defaults = {path:'simple', query:'form', header:'simple', cookie:'form'};
        const style = param.style ?? defaults[param.in];
        const explode = param.explode ?? style === 'form';
        if (param.content || param.allowReserved || style !== defaults[param.in]) throw new Error('Unsupported Python parameter encoding: ' + param.name);
        params.set(JSON.stringify([param.in, param.name]), {in:param.in, name:param.name, required:param.in === 'path' || param.required === true, explode});
      }
      const body = resolve(spec, op.requestBody);
      if (body && !own(body.content, 'application/json')) throw new Error('Unsupported Python request content for ' + id + '; expected application/json');
      const paramsList = Array.from(params.values());
      const locations = ['path', 'query', 'header', 'cookie'].filter(loc => paramsList.some(param => param.in === loc));
      const args = locations.map(loc => loc + '_params: Mapping[str, Any] | None = None');
      const values = locations.map(loc => JSON.stringify(loc) + ': ' + loc + '_params');
      if (body) args.push('body: Any = _MISSING');
      const security = op.security ?? spec.security ?? [];
      if (security.length && !security.some(option => Object.keys(option).every(key => own(securitySchemes, key) && securitySchemes[key].type !== 'unsupported'))) throw new Error('No supported Python auth option for ' + id);
      operations[id] = {method:method.toUpperCase(), path, params:paramsList, security, bodyRequired:body?.required === true};
      definitions.push('    def ' + id + '(self' + (args.length ? ', *, ' + args.join(', ') : '') + ') -> Any:\n' +
        '        """Make a ' + method.toUpperCase() + ' API request."""\n' +
        '        return self._send(' + JSON.stringify(id) + ', {' + values.join(', ') + '}, ' + (body ? 'body' : '_MISSING') + ')');
    }
  }
  function defaultServer() {
    const server = spec.servers?.[0];
    if (!server?.url) return null;
    const serverUrl = server.url.replace(/\{([^{}]+)\}/g, (_m, key) => server.variables?.[key]?.default ?? '{' + key + '}');
    try { const url = new URL(serverUrl); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash && !/[{}]/.test(serverUrl) ? serverUrl : null; }
    catch { return null; }
  }
  const meta = JSON.stringify({baseUrl:defaultServer(), schemes:securitySchemes, ops:operations});
  const files = {
    'pyproject.toml': '[build-system]\nrequires = ["setuptools>=61"]\nbuild-backend = "setuptools.build_meta"\n\n[project]\nname = ' + JSON.stringify(name) + '\nversion = ' + JSON.stringify(version) + '\nrequires-python = ">=3.10"\nreadme = "README.md"\n\n[tool.setuptools.packages.find]\nwhere = ["."]\ninclude = [' + JSON.stringify(mod) + ']\n\n[tool.setuptools.package-data]\n' + JSON.stringify(mod) + ' = ["py.typed"]\n',
    'README.md': '# ' + name + '\n\nPython SDK generated from an OpenAPI contract.\n\nInstall locally with pip install . and import Client from ' + mod + '. Pass base_url explicitly for specs without a valid absolute HTTP(S) server, and credentials as a dictionary keyed by the OpenAPI security scheme name. Bearer/OAuth values are existing tokens; Basic uses a (username, password) tuple. No tokens are persisted. OAuth acquisition is not implemented. Requests use Python standard-library HTTP, do not follow redirects, and return decoded JSON, bytes, or None. Non-2xx responses raise ApiError with status and raw body. Parameters are passed by location as dictionaries. Supports JSON request bodies and standard form/simple parameter encodings. Operation-level server overrides are not used; use separate Client instances if needed.\n',
    [mod + '/py.typed']: '',
    [mod + '/__init__.py']: 'from .client import ApiError, Client\n\n__all__ = ["ApiError", "Client"]\n',
    [mod + '/client.py']: runtime.replace('__METADATA__', () => JSON.stringify(meta)).replace('__OPERATIONS__', () => definitions.join('\n\n'))
  };
  return files;
}

const runtime = String.raw
`from __future__ import annotations

import base64
import json
import re
from typing import Any, Mapping
from urllib.error import HTTPError
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

_METADATA = json.loads(__METADATA__)
_MISSING = object()


class ApiError(Exception):
    """HTTP error returned by the API."""

    def __init__(self, status: int, body: bytes):
        super().__init__(f"API request failed with status {status}")
        self.status = status
        self.body = body


class _NoRedirect(HTTPRedirectHandler):
    # Do not send caller credentials to another destination on redirect.
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _scalar(value: Any) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (str, int, float)):
        return str(value)
    raise TypeError("An API parameter must contain primitive values")


def _serial(value: Any, explode: bool) -> str:
    if isinstance(value, Mapping):
        if explode:
            return ",".join(f"{_scalar(k)}={_scalar(v)}" for k, v in value.items())
        return ",".join(_scalar(part) for item in value.items() for part in item)
    if isinstance(value, (list, tuple)):
        return ",".join(_scalar(x) for x in value)
    return _scalar(value)


def _pairs(name: str, value: Any, explode: bool) -> list[tuple[str, str]]:
    if explode and isinstance(value, Mapping):
        return [(_scalar(k), _scalar(v)) for k, v in value.items()]
    if explode and isinstance(value, (list, tuple)):
        return [(name, _scalar(v)) for v in value]
    return [(name, _serial(value, explode))]


class Client:
    """Synchronous API client with no third-party runtime dependencies."""

    def __init__(self, base_url: str | None = None, *,
                 credentials: Mapping[str, Any] | None = None,
                 timeout: float = 30.0):
        server = base_url if base_url is not None else _METADATA["baseUrl"]
        if not isinstance(server, str):
            raise ValueError("An absolute HTTP(S) base_url is required")
        parsed = urlsplit(server)
        if (parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username
                or parsed.password or parsed.query or parsed.fragment or any(c in server for c in "\r\n")):
            raise ValueError("base_url must be an absolute HTTP(S) URL without credentials, query, or fragment")
        if isinstance(timeout, bool) or not isinstance(timeout, (int, float)) or not 0 < timeout < float("inf"):
            raise ValueError("timeout must be a positive finite number")
        self.base_url = server.rstrip("/")
        self.credentials = dict(credentials or {})
        self.timeout = timeout
        self._opener = build_opener(_NoRedirect())

    def _auth(self, requirements, headers, query, cookies):
        if not requirements:
            return
        schemes = _METADATA["schemes"]
        for alternative in requirements:
            if not all(key in self.credentials and self.credentials[key] is not None and
                       schemes.get(key, {}).get("type", "unsupported") != "unsupported"
                       for key in alternative):
                continue
            for key in alternative:
                scheme = schemes[key]
                value = self.credentials[key]
                if scheme["type"] == "bearer":
                    headers["Authorization"] = "Bearer " + _scalar(value)
                elif scheme["type"] == "basic":
                    if not isinstance(value, (list, tuple)) or len(value) != 2:
                        raise TypeError("Basic credentials must be a (username, password) pair")
                    token = f"{_scalar(value[0])}:{_scalar(value[1])}".encode()
                    headers["Authorization"] = "Basic " + base64.b64encode(token).decode("ascii")
                elif scheme["in"] == "header":
                    headers[scheme["name"]] = _scalar(value)
                elif scheme["in"] == "query":
                    query.append((scheme["name"], _scalar(value)))
                else:
                    cookies.append((scheme["name"], _scalar(value)))
            return
        raise ValueError("Credentials required for this API operation")

    def _send(self, operation: str, given: Mapping[str, Any], body: Any) -> Any:
        op = _METADATA["ops"][operation]
        template = op["path"]
        path_values = {}
        query, cookies = [], []
        headers = {"Accept": "application/json"}
        declared = {}
        for param in op["params"]:
            location, name = param["in"], param["name"]
            declared.setdefault(location, set()).add(name)
            values = given.get(location) or {}
            if name not in values or values[name] is None:
                if param["required"]:
                    raise ValueError(f"Missing {location} parameter: {name}")
                continue
            value = values[name]
            if location == "path":
                path_values[name] = quote(_serial(value, param["explode"]), safe="")
            elif location == "header":
                headers[name] = _serial(value, param["explode"])
            else:
                (query if location == "query" else cookies).extend(_pairs(name, value, param["explode"]))
        for location, values in given.items():
            if values and set(values) - declared.get(location, set()):
                raise ValueError(f"Unexpected {location} parameter(s): {', '.join(sorted(set(values) - declared.get(location, set())))}")
        if any(name not in path_values for name in re.findall(r"\{([^{}]+)\}", template)):
            raise ValueError("A URL path placeholder is missing a matching parameter")
        path = re.sub(r"\{([^{}]+)\}", lambda match: path_values[match.group(1)], template)
        if op["bodyRequired"] and body is _MISSING:
            raise ValueError("A JSON request body is required")
        data = None
        if body is not _MISSING:
            headers["Content-Type"] = "application/json"
            data = json.dumps(body, allow_nan=False).encode("utf-8")
        self._auth(op["security"], headers, query, cookies)
        if cookies:
            headers["Cookie"] = "; ".join(f"{quote(k, safe='')}={quote(v, safe='')}" for k, v in cookies)
        url = self.base_url + path
        if query:
            url += "?" + urlencode(query)
        request = Request(url, data=data, headers=headers, method=op["method"])
        try:
            with self._opener.open(request, timeout=self.timeout) as response:
                raw = response.read()
                if not raw:
                    return None
                mime = response.headers.get_content_type()
                if mime == "application/json" or mime.endswith("+json"):
                    return json.loads(raw)
                return raw
        except HTTPError as exc:
            try:
                raise ApiError(exc.code, exc.read()) from exc
            finally:
                exc.close()

__OPERATIONS__
`
