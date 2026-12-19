#!/usr/bin/env bash
set -euo pipefail
node bin/release.mjs verify
: "${NODE_AUTH_TOKEN:?Missing npm token}" "${UV_PUBLISH_TOKEN:?Missing Python token}"
: "${NPM_REGISTRY:?Set private npm registry}" "${PYTHON_UPLOAD_URL:?Set private Python upload endpoint}"
for url in "$NPM_REGISTRY" "$PYTHON_UPLOAD_URL"; do
  node -e 'const u=new URL(process.argv[1]); if ((u.protocol!=="https:" && !(u.protocol==="http:" && u.hostname==="127.0.0.1")) || u.username || u.password || u.search || u.hash || /(^|\.)(npmjs\.(org|com)|pypi\.org|python\.org)\.?$/.test(u.hostname)) process.exit(1)' "$url"
done
config=$(mktemp)
trap 'rm -f -- "$config"' EXIT
printf '//%s/:_authToken=${NODE_AUTH_TOKEN}\n' "$(node -p "new URL(process.argv[1]).host" "$NPM_REGISTRY")" > "$config"
npm publish ./dist/*.tgz --ignore-scripts --registry="$NPM_REGISTRY" --userconfig="$config"
uv publish --publish-url "$PYTHON_UPLOAD_URL" --trusted-publishing never dist/*.whl
