#!/usr/bin/env bash
set -euo pipefail
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
[[ -z "$(git status --porcelain)" ]] || { echo "Commit pending changes first"; exit 1; }
branch="kachori/sdk-$(git rev-parse HEAD)"
node bin/release.mjs prepare > "$work/body"
if [[ ! -s "$work/body" ]]; then echo 'Already current'; exit 0; fi
version=$(node -p "require('./sdk/state.json').version")
npm test
bash scripts/build.sh "$work/packages"
git switch -c "$branch"
git add -- sdk
# Identical retries produce the same commit, even after a failed PR request.
stamp=$(git show -s --format=%cI HEAD)
GIT_AUTHOR_DATE="$stamp" GIT_COMMITTER_DATE="$stamp" git -c user.name='github-actions[bot]' -c user.email='41898282+github-actions[bot]@users.noreply.github.com' commit -m "Update SDKs to $version"
git push origin "$branch"
existing=$(gh pr list --base main --head "$branch" --json number --jq '.[0].number // empty')
if [[ -z "$existing" ]]; then
  gh pr create --base main --head "$branch" --title "Update SDKs to $version" --body-file "$work/body"
fi
