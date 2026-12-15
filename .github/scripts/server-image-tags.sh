#!/usr/bin/env bash
# Works out the image tags and release metadata for one run of
# .github/workflows/server-release.yml.
#
#   server-image-tags.sh <git ref> <commit sha> < existing-server-tags
#
# stdin is the list of server-v* git tags that exist, one per line (the ref
# being released may or may not be in it). Prints key=value lines in the
# GITHUB_OUTPUT format:
#
#   version      what /v1/meta reports: 1.2.3, 1.2.3-rc.1 or edge
#   tags         image references to push, one per line
#   prerelease   true for 1.2.3-rc.1 style tags
#   latest       true if this tag is now the highest stable release
#   previous     the stable server-v* tag release notes should start from
#
# refs/tags/server-vX.Y.Z  -> X.Y.Z, plus X.Y and latest when this is the
#                             highest release in that line or overall, so a
#                             late patch to an older line (tagged on an older
#                             main commit) never moves latest backwards
# refs/tags/server-vX.Y.Z-pre -> X.Y.Z-pre only
# refs/heads/main          -> edge and sha-<short sha>
set -euo pipefail

image=ghcr.io/shouryadixitisverycool/lite-server
ref=${1:?usage: server-image-tags.sh <ref> <sha>}
sha=${2:?usage: server-image-tags.sh <ref> <sha>}

semver='^server-v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$'
stable='^server-v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'

emit_tags() {
  echo "tags<<EOF"
  printf '%s\n' "$@"
  echo "EOF"
}

case $ref in
  refs/heads/main)
    echo "version=edge"
    emit_tags "$image:edge" "$image:sha-${sha:0:7}"
    echo "prerelease=false"
    echo "latest=false"
    echo "previous="
    exit 0
    ;;
  refs/tags/*) name=${ref#refs/tags/} ;;
  *)
    echo "server-image-tags: refusing to release from $ref" >&2
    exit 1
    ;;
esac

if [[ ! $name =~ $semver ]]; then
  echo "server-image-tags: $name is not server-vX.Y.Z or server-vX.Y.Z-prerelease" >&2
  exit 1
fi
major=${BASH_REMATCH[1]} minor=${BASH_REMATCH[2]} patch=${BASH_REMATCH[3]} pre=${BASH_REMATCH[4]}
version="$major.$minor.$patch$pre"

# Stable tags that exist, plus this one if it's stable. sort -V orders
# 0.9.0 < 0.10.0 correctly.
others=$(grep -E "$stable" | grep -vxF "$name" || true)
all=$( { printf '%s\n' "$others"; [[ -z $pre ]] && echo "$name"; } | grep -v '^$' | sort -V || true)

previous=""
if [[ -n $others ]]; then
  # Highest stable tag that sorts below this one.
  previous=$( { printf '%s\n' "$others"; echo "$name"; } | sort -V | grep -B1 -xF "$name" | grep -vxF "$name" || true)
fi

if [[ -n $pre ]]; then
  echo "version=$version"
  emit_tags "$image:$version"
  echo "prerelease=true"
  echo "latest=false"
  echo "previous=$previous"
  exit 0
fi

tags=("$image:$version")
if [[ $(grep -E "^server-v$major\.$minor\." <<<"$all" | tail -n1) == "$name" ]]; then
  tags+=("$image:$major.$minor")
fi
latest=false
if [[ $(tail -n1 <<<"$all") == "$name" ]]; then
  tags+=("$image:latest")
  latest=true
fi

echo "version=$version"
emit_tags "${tags[@]}"
echo "prerelease=false"
echo "latest=$latest"
echo "previous=$previous"
