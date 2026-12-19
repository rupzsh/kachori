# demo-video

Python SDK generated from an OpenAPI contract.

Install locally with pip install . and import Client from demo_video. Pass base_url explicitly for specs without a valid absolute HTTP(S) server, and credentials as a dictionary keyed by the OpenAPI security scheme name. Bearer/OAuth values are existing tokens; Basic uses a (username, password) tuple. No tokens are persisted. OAuth acquisition is not implemented. Requests use Python standard-library HTTP, do not follow redirects, and return decoded JSON, bytes, or None. Non-2xx responses raise ApiError with status and raw body. Parameters are passed by location as dictionaries. Supports JSON request bodies and standard form/simple parameter encodings. Operation-level server overrides are not used; use separate Client instances if needed.
