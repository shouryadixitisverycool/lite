#!/bin/sh
# Rebuilds the figure: src/stage/figure-data.ts, hair-data.ts and src/stage/mini-paths.ts.
#
#   BLENDER=/path/to/blender pnpm figure
#
# Fetches the source bodies once (49 MB) into $FIGURE_CACHE and checks them.
# Needs Blender 5.2, curl, unzip, sha256sum and Node 22.18 or newer. Sources and
# licences are in SOURCES.md.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
app=$(cd "$here/../.." && pwd)
cache=${FIGURE_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/lite-figure}
name=human-base-meshes-bundle-v1.4.1
sum=811f43accbb31a88266d932f8f5563b2d13586fca0ba2693aad1f5fe582b3515
mkdir -p "$cache"
zip="$cache/$name.zip"
if [ ! -f "$zip" ]; then
  curl -fL --retry 3 -o "$zip.part" \
    "https://download.blender.org/demo/asset-bundles/human-base-meshes/$name.zip"
  mv "$zip.part" "$zip"
fi
echo "$sum  $zip" | sha256sum -c - >/dev/null || {
  echo "$zip is not the file this was built from. Delete it and try again." >&2
  exit 1
}
blend="$cache/$name/human_base_meshes_bundle.blend"
[ -f "$blend" ] || unzip -q "$zip" -d "$cache"
"${BLENDER:-blender}" -b -t "${THREADS:-4}" --disable-autoexec --python-exit-code 1 \
  --python "$here/build.py" -- "$blend" "$app/src/stage/figure-data.ts" "$app/src/stage/hair-data.ts"
node "$here/mini.mjs"
cd "$app" && pnpm exec biome format --write src/stage/figure-data.ts src/stage/hair-data.ts src/stage/mini-paths.ts
