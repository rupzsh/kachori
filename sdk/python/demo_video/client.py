from __future__ import annotations

import base64
import json
import re
from typing import Any, Mapping
from urllib.error import HTTPError
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

_METADATA = json.loads("{\"baseUrl\":\"http://127.0.0.1:8641\",\"schemes\":{\"ApiToken\":{\"type\":\"bearer\"}},\"ops\":{\"get_health\":{\"method\":\"GET\",\"path\":\"/health\",\"params\":[],\"security\":[],\"bodyRequired\":false},\"create_video\":{\"method\":\"POST\",\"path\":\"/videos\",\"params\":[],\"security\":[{\"ApiToken\":[]}],\"bodyRequired\":true},\"get_video\":{\"method\":\"GET\",\"path\":\"/videos/{video_id}\",\"params\":[{\"in\":\"path\",\"name\":\"video_id\",\"required\":true,\"explode\":false},{\"in\":\"query\",\"name\":\"include_preview\",\"required\":false,\"explode\":true}],\"security\":[{\"ApiToken\":[]}],\"bodyRequired\":false}}}")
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

    def get_health(self) -> Any:
        """Make a GET API request."""
        return self._send("get_health", {}, _MISSING)

    def create_video(self, *, body: Any = _MISSING) -> Any:
        """Make a POST API request."""
        return self._send("create_video", {}, body)

    def get_video(self, *, path_params: Mapping[str, Any] | None = None, query_params: Mapping[str, Any] | None = None) -> Any:
        """Make a GET API request."""
        return self._send("get_video", {"path": path_params, "query": query_params}, _MISSING)
