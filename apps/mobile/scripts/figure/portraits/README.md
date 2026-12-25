# Portrait study

This is a visual comparison. It doesn't replace the app's figure or add picker screens.
The input is the [packed figure on main](../SOURCES.md). No `.blend` file is needed.

## Make the sheets

Run from the repo root on Linux. The study used Blender 4.0.2 with NumPy, Python 3.12,
Mesa EGL with llvmpipe, and the DejaVu Sans fonts. The stage shader runs on the CPU.

```sh
out=$(mktemp -d)
scripts=apps/mobile/scripts/figure/portraits
python3 -m venv "$out/env"
"$out/env/bin/pip" install numpy pillow moderngl
blender -b -t 4 --disable-autoexec --python-exit-code 1 --python "$scripts/sculpt.py" -- "$out"
"$out/env/bin/python" "$scripts/proof.py" "$out"
```

Open `heads.png`, `hair-a.png`, `hair-b.png`, `reverse.png`, `mixed.png` and `small.png`
in `$out`. Pass sheet names after the output folder to draw a subset, for example
`heads mixed`. Use `cuts` for both hair sheets.

Both columns use one orthographic camera, the same light, depth shading and framing
within a pair. These are offline renders. Main uses the shipped geometry, default
face offsets and stage paint. The mixed pairs use the same example choices on both
sides, including the study's frames. Main doesn't ship a face picker. Study adds
hair grain and changes to the eye, cheek and beard paint. The small sheet downsamples
the portraits to approximate the two sizes, not the phone's antialiasing.

## What changes shape

- `sculpt.py` changes each body's own vertices at the jaw, neck, chin, cheeks, sockets,
  nose and lips. The crown stays common. The two heads keep the body triangles,
  including the neck seam. Nose width, length and projection move vertices because a
  painted nose would leave the profile unchanged.
- `cuts.py` samples the scalp in Blender. It builds the hair and cloth once for both
  bodies. The bob and long cuts use overlapping locks with different tip lengths.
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

The sheets cover all cuts on both heads and six sample looks. They don't test
every slider combination or moving lifts. The ponytail is at rest. Gravity and
contact with shoulders, glasses and clothing in motion need a separate pose test.
