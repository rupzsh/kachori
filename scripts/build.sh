#!/usr/bin/env bash
set -euo pipefail
node bin/release.mjs verify
out=${1:-dist}
mkdir "$out"
out=$(realpath "$out")
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cp -R sdk/{python,typescript} "$work/"
name=$(node -p "require('./sdk/state.json').typescriptName")
module=$(sed -n 's/^include = \["\(.*\)"\]/\1/p' sdk/python/pyproject.toml)
(
  cd "$work/typescript"
  npm install --prefer-offline --ignore-scripts --no-audit --no-fund
  npm pack --pack-destination "$out"
)
uv build --wheel "$work/python" --out-dir "$out"
mkdir "$work/consumer"
cd "$work/consumer"
echo '{"private":true}' > package.json
npm install --prefer-offline --ignore-scripts --no-audit --no-fund "$out"/*.tgz
node --input-type=module -e 'const sdk = await import(process.argv[1]); if(typeof sdk.Client !== "function") process.exit(1)' "$name"
uv venv .venv
uv pip install --no-index "$out"/*.whl
.venv/bin/python -I -c 'import importlib,sys; assert callable(importlib.import_module(sys.argv[1]).Client)' "$module"
