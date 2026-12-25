# Portrait study

This is a visual comparison. It doesn't replace the app's figure or add picker screens.
The input is the [packed figure on main](../SOURCES.md). No `.blend` file is needed.

Keep Blender 5.2 for `../build.sh`. A separate build from the verified CC0 bundle
with the official Linux x64 Blender 5.2.6 under QEMU 10 produced 26,606 triangles
per body, 16 more than main. The joint coordinates and hair table matched.
Comparing positions, bone IDs, weights, muscle IDs and zones on both bodies
found differences only in the shoes and soles. The 4.0.2 ARM source build
produced 26,722 triangles and also changed vertices outside the shoes.
Neither rebuild replaces the checked-in asset. This study uses the pinned
asset so those differences don't enter the comparison.

## Make the sheets

Run from the repo root on Linux. The study used Blender 4.0.2 with NumPy, Node 24, Python 3.12,
Mesa EGL with llvmpipe, and the DejaVu Sans fonts. The stage shader runs on the CPU.

```sh
out=$(mktemp -d)
scripts=apps/mobile/scripts/figure/portraits
python3 -m venv "$out/env"
"$out/env/bin/pip" install numpy pillow moderngl
blender -b -t 4 --disable-autoexec --python-exit-code 1 --python "$scripts/sculpt.py" -- "$out"
"$out/env/bin/python" "$scripts/proof.py" "$out"
```

Start with `pair.png`, `male.png` and `female.png` in `$out`. The other sheets are
`heads.png`, `hair-a.png`, `hair-b.png`, `reverse.png`, `mixed.png`, `small.png` and
`bends.png`. Pass sheet names after the output folder to draw a subset, for example
`heads mixed`. Use `cuts` for both hair sheets and `portraits` for the first three.

The optional `flat.png` shows a waist defect from an older draft. The flat figure
isn't in this checkout. If you have the historical commit in [SOURCES.md](../SOURCES.md)
and the Cairo system library, these commands read the old paths without switching branches:

```sh
"$out/env/bin/pip" install cairosvg
"$out/env/bin/python" "$scripts/proof.py" "$out" flat
```

Both columns use one orthographic camera, the same light, depth shading and framing
within a pair. These are offline renders. Main uses the shipped geometry, default
face offsets and stage paint. The mixed pairs use the same example choices on both
sides, including the study's frames. Main doesn't ship a face picker. Study adds
hair grain and changes to the eye, cheek and beard paint. The small sheet downsamples
the portraits to approximate the two sizes, not the phone's antialiasing.

## What changes shape

- `sculpt.py` changes the skull, ears, jaw, neck, chin, cheeks, sockets, nose and lips.
  `asset.py` adds 4,312 triangles to each head. Long edges at the crown and jaw
  share that budget with the eyes, nose and lips. Neighbours share the new edge points.
  Existing vertices keep their bone weights. Both copies of every muscle boundary
  move together. Nose width, length and projection move vertices because a painted
  nose would leave the profile unchanged.
- `cuts.py` samples the scalp in Blender. It builds the hair and cloth once for both
  bodies. `vault` then fits the hair to each skull, so the binary stores one copy.
  The bob and long cuts use overlapping locks with different tip lengths.
  Each braid has two winding strands. The buzz uses a shallow shell and a painted fade.
- `proof.py` generates glasses as geometry because you see the rims and the arms in
  profile. Both examples use 720 triangles per pair. Eyes and mouths use paint over
  curved lids and lips. Brows, close beards, stubble and marks use paint so moving a
  feature can't open a seam. A long beard would need its own outline and mesh.

`asset.py` prints the triangle counts and measures a disposable `study.bin` with
the same five LBM1 sections and gzip level 9 as the comparison. The file isn't an
app asset. It has no matching TypeScript offsets. The count excludes the proof
scripts, shader and procedural frames. The head count uses triangle centres at or
above the head joint in the original male rest pose for both bodies.

The sheets cover all cuts on both heads and six sample looks. `poses.mjs` uses the
app's skeleton and two end poses. The hinge shows the ponytail still turning with
the skull. The crunch shows the existing fold at the waist. Neither is fixed here.
The sheets don't test every slider combination, collisions throughout a lift,
animation speed or phone rendering.
