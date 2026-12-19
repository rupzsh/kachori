# Kachori

Local SDK generation and release review tools. Feed in a supported OpenAPI 3 JSON specification, generate TypeScript and Python clients, and detect possible breaking changes. See [release workflow](docs/release-workflow.md) for generating a GitHub verification workflow. Registry publishing is disabled by default.

```sh
node bin/sdk.mjs --help
node bin/sdk.mjs generate --spec examples/video-api.json --language typescript --name demo-video --version 0.1.0 --out demo-ts
node bin/sdk.mjs generate --spec examples/video-api.json --language python --name demo-video --version 0.1.0 --out demo-py
node bin/sdk.mjs diff examples/video-api.json examples/video-api.json
node --test
```

Output directories must not exist. Tests use recent Node with native TypeScript support and Python 3. The npm package uses TypeScript for its build; the Python package uses setuptools. Local references and JSON are supported within the emitters' bounds; remote references and unsupported serialization/auth features are not automatically resolved. Review generated code and diff flags before release.

This checkout is not a hosted SaaS: there is no multi-tenant dashboard, billing, or GitHub App installation.

## Private release pipeline

Kachori is a working name. The product name is independent of the distribution names in `sdk/state.json`. The initial contract is the demo API. Use Node 24, npm, Python 3.11+, uv, Git and Bash.

1. Change `api.json`. Leave the approved contract in `sdk/contract.json` untouched.
2. Run `npm test` and `npm run test:e2e`. The latter uses a temporary Git remote, a stub for GitHub PR commands, fresh package installs and two loopback uploads. It may download build dependencies.
3. For a manual preview on a clean branch, run `npm run release:prepare`, then `npm run release:check` and `npm run release:build`. Build expects a new dist directory. Review generated changes before committing.
4. For automation, merge just the API change into main in a private GitHub repository. Enable Actions and allow Actions to create pull requests. The Kachori workflow builds and tests before opening a separate SDK PR. Review the diff and version, then merge the SDK PR. A push to main touching sdk produces a private sdk-packages artifact. The original sdk-verify workflow covers the static example fixture separately.

### Optional private registries

Protect main and require reviewers on the private-release environment before enabling registry delivery. Configure environment variables NPM_REGISTRY and PYTHON_UPLOAD_URL with trusted private endpoints, plus environment secrets NPM_TOKEN and PYTHON_TOKEN. Then set the repository variable KACHORI_PRIVATE_PUBLISH to true. Keep it unset for artifact-only use. Use distinct package names you control. Uploads run sequentially. If the second fails, check the first registry before retrying and upload only the missing wheel from the verified artifact. Never put credentials in the contract or repository.

## Browser workspace

Run `npm start` then open http://127.0.0.1:4317/ on the same computer. Load the example or your own OpenAPI JSON, preview/download SDK files, or compare two specs. This server listens on loopback only; do not expose it to the public internet as a hosted product.

## Release proposal

Run `node bin/sdk.mjs propose OLD.json NEW.json --current-version 0.1.0 --typescript-name demo-video --python-name demo-video` to generate a JSON proposal with recommended version, both file sets, and a draft pull request. This command does not create a GitHub PR.
