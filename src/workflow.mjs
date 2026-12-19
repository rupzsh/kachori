const quote = (value) => `'${value}'`;
const allowedRunners = new Set(['ubuntu-24.04', 'ubuntu-22.04']);

function projectPath(value, field) {
  if (typeof value !== 'string' || value.length > 250 || value.split('/').some(
    (part) => !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(part),
  )) throw new Error(`Invalid ${field}: expected a safe, repository-relative path`);
  return value;
}

export function renderWorkflow({
  spec = 'openapi.json', typescriptName = 'example-sdk', pythonName = 'example-sdk',
  version = '0.1.0', output = 'sdk', runner = 'ubuntu-24.04',
} = {}) {
  projectPath(spec, 'spec');
  projectPath(output, 'output');
  if (!/\.json$/i.test(spec)) throw new Error('The API spec must be a JSON file');
  if (spec === output || spec.startsWith(`${output}/`)) throw new Error('Spec cannot be inside the generated directory');
  if (!/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(typescriptName)) throw new Error('Invalid TypeScript package name');
  if (!/^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*$/.test(pythonName)) throw new Error('Invalid Python package name');
  if (!/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(version)) throw new Error('Use an explicit X.Y.Z package version');
  if (!allowedRunners.has(runner)) throw new Error('Use a supported GitHub-hosted Ubuntu runner');
  return `# Change these inputs together with the generated SDKs.
name: Verify generated SDKs
'on':
  pull_request:
  push:
    branches: [main]
  workflow_dispatch:
permissions:
  contents: read
jobs:
  verify:
    runs-on: ${runner}
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2
        with:
          persist-credentials: false
      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0
        with:
          node-version: '24.x'
      - name: Test generation and package behavior
        run: node --test
      - name: Compare generated SDKs against the checked-in files
        env:
          SPEC: ${quote(spec)}
          SDK_DIR: ${quote(output)}
          TYPESCRIPT_NAME: ${quote(typescriptName)}
          PYTHON_NAME: ${quote(pythonName)}
          SDK_VERSION: ${quote(version)}
        shell: bash
        run: |
          set -euo pipefail
          tmp="$(mktemp -d)"
          trap 'rm -rf -- "$tmp"' EXIT
          node bin/sdk.mjs generate --spec "$SPEC" --out "$tmp/typescript" --language typescript --name "$TYPESCRIPT_NAME" --version "$SDK_VERSION"
          node bin/sdk.mjs generate --spec "$SPEC" --out "$tmp/python" --language python --name "$PYTHON_NAME" --version "$SDK_VERSION"
          diff --brief --recursive --no-dereference -- "$SDK_DIR/typescript" "$tmp/typescript"
          diff --brief --recursive --no-dereference -- "$SDK_DIR/python" "$tmp/python"
`;
}
