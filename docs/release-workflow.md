# SDK review and release

Use Node.js 22.18 or later; the CI workflow installs Node.js 24 LTS. Keep the OpenAPI 3 JSON file, the generator, and the generated SDK directories in the same repository. Keep generated outputs separate from handwritten adapters so regeneration cannot mix them.

### Prepare an SDK update

1. Edit the OpenAPI file. Compare the new contract with the previous release's copy: `node bin/sdk.mjs diff previous-openapi.json openapi.json`. Review removals, required parameters, and other changes clients may not tolerate. This report is guidance, not a compatibility guarantee.
2. Decide the package version. Change the major version for breaking changes after 1.0.0, minor for backward-compatible features, and patch for compatible fixes. For a 0.x package, document breaking changes and generally bump its minor version. Review language-specific behavioral or packaging differences before choosing.
3. Generate into new directories for comparison, for example:

   ```sh
   tmp="$(mktemp -d)"
   node bin/sdk.mjs generate --spec openapi.json --out "$tmp/typescript" --language typescript --name example-sdk --version 0.1.0
   node bin/sdk.mjs generate --spec openapi.json --out "$tmp/python" --language python --name example-sdk --version 0.1.0
   ```

4. Review the diff; replace the committed generated files in `sdk/typescript` and `sdk/python`, including removing files no longer generated. Stage the spec and generated files together. Run `node --test`; open a pull request with compatibility notes and any verification limits.
5. Require the `verify` CI check and reviewer approval. Once merged, a maintainer can package and release the reviewed commit using an independently authorized registry process. This workflow never publishes, pushes, opens PRs, or requests package registry credentials.

### Add the check to GitHub

Render the default workflow (adjust the options first for your project's settings):

```sh
mkdir -p .github/workflows
node --input-type=module -e "import { renderWorkflow } from './src/workflow.mjs'; process.stdout.write(renderWorkflow());" > .github/workflows/sdk-verify.yml
```

The GitHub-hosted check runs on pull requests, pushes to main, and manual dispatch. It runs tests, regenerates both SDKs from the committed specification in a clean temporary directory, and fails when either generated tree is stale. It has read-only repository permissions, persisted checkout credentials disabled, and uses [official checkout v4.2.2](https://github.com/actions/checkout/releases/tag/v4.2.2) and [official setup-node v4.4.0](https://github.com/actions/setup-node/releases/tag/v4.4.0), both pinned to full commit SHAs. No secrets or write permissions are needed. Keep code-owner review for workflow and generator changes, and do not change the event to a privileged pull-request workflow.
