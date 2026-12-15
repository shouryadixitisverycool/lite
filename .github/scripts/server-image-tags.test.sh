#!/usr/bin/env bash
# Tests for server-image-tags.sh. Run: bash .github/scripts/server-image-tags.test.sh
set -euo pipefail
cd "$(dirname "$0")"
img=ghcr.io/shouryadixitisverycool/lite-server
sha=0123456789abcdef0123456789abcdef01234567
fail=0

# check <name> <ref> <existing tags> <expected output>
check() {
  local got
  got=$(printf '%s' "$3" | bash ./server-image-tags.sh "$2" "$sha" 2>&1) || got="exit $?: $got"
  if [[ $got != "$4" ]]; then
    printf 'FAIL %s\n--- want\n%s\n--- got\n%s\n' "$1" "$4" "$got"
    fail=1
  else
    echo "ok   $1"
  fi
}

check "first release" refs/tags/server-v0.1.0 "server-v0.1.0" "version=0.1.0
tags<<EOF
$img:0.1.0
$img:0.1
$img:latest
EOF
prerelease=false
latest=true
previous="

check "late patch to an older line keeps latest" refs/tags/server-v0.1.1 "server-v0.1.0
server-v0.2.0
server-v0.1.1" "version=0.1.1
tags<<EOF
$img:0.1.1
$img:0.1
EOF
prerelease=false
latest=false
previous=server-v0.1.0"

check "old patch in a line doesn't move X.Y" refs/tags/server-v0.1.1 "server-v0.1.2
server-v0.1.1" "version=0.1.1
tags<<EOF
$img:0.1.1
EOF
prerelease=false
latest=false
previous="

check "numeric sort 0.10 > 0.9" refs/tags/server-v0.10.0 "server-v0.9.3
server-v0.10.0
server-v0.2.0" "version=0.10.0
tags<<EOF
$img:0.10.0
$img:0.10
$img:latest
EOF
prerelease=false
latest=true
previous=server-v0.9.3"

check "prerelease" refs/tags/server-v0.2.0-rc.1 "server-v0.1.0
server-v0.2.0-rc.1" "version=0.2.0-rc.1
tags<<EOF
$img:0.2.0-rc.1
EOF
prerelease=true
latest=false
previous=server-v0.1.0"

check "prerelease tags are ignored for latest" refs/tags/server-v0.2.0 "server-v0.1.0
server-v0.3.0-rc.1
server-v0.2.0" "version=0.2.0
tags<<EOF
$img:0.2.0
$img:0.2
$img:latest
EOF
prerelease=false
latest=true
previous=server-v0.1.0"

check "edge" refs/heads/main "" "version=edge
tags<<EOF
$img:edge
$img:sha-0123456
EOF
prerelease=false
latest=false
previous="

check "v prefix without server- is rejected" refs/tags/v0.1.0 "" \
  "exit 1: server-image-tags: v0.1.0 is not server-vX.Y.Z or server-vX.Y.Z-prerelease"
check "leading zero is rejected" refs/tags/server-v0.01.0 "" \
  "exit 1: server-image-tags: server-v0.01.0 is not server-vX.Y.Z or server-vX.Y.Z-prerelease"
check "two-part version is rejected" refs/tags/server-v1.0 "" \
  "exit 1: server-image-tags: server-v1.0 is not server-vX.Y.Z or server-vX.Y.Z-prerelease"
check "empty prerelease part is rejected" refs/tags/server-v1.0.0-rc..1 "" \
  "exit 1: server-image-tags: server-v1.0.0-rc..1 is not server-vX.Y.Z or server-vX.Y.Z-prerelease"
check "other branches are rejected" refs/heads/feature "" \
  "exit 1: server-image-tags: refusing to release from refs/heads/feature"

exit $fail
