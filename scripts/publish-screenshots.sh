#!/usr/bin/env bash
# Publishes the images in screenshots/ as the only commit of the `screenshots` branch, where
# the README loads them from. Each run replaces the last, so old images do not
# pile up in the repository. The current branch, index and files stay untouched.
#
#   pnpm screenshots:publish              push to origin
#   pnpm screenshots:publish --dry-run    list what would be pushed
set -euo pipefail
cd "$(dirname "$0")/.."

case "${1:-}" in
  "" | --dry-run) ;;
  *) echo "usage: $0 [--dry-run]" >&2; exit 2 ;;
esac

index=$(mktemp -d)
trap 'rm -rf "$index"' EXIT
export GIT_INDEX_FILE="$index/index"

shopt -s nullglob
files=(screenshots/*.png)
[[ ${#files[@]} -gt 0 ]] || { echo "no images in screenshots/: run pnpm screenshots first" >&2; exit 1; }
for file in "${files[@]}"; do
  git update-index --add --cacheinfo "100644,$(git hash-object -w "$file"),${file##*/}"
done

commit=$(git commit-tree "$(git write-tree)" -m "docs: screenshots for the README")
git ls-tree -l "$commit"
if [[ ${1:-} == --dry-run ]]; then
  echo "dry run: nothing pushed"
else
  git push --force origin "$commit:refs/heads/screenshots"
fi
