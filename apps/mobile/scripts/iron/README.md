# Equipment

The loader and the people use the same Blender templates. Metro bundles the
file on web and iOS. Android's prebuild plugin copies it to `assets/stage/`
so it can be compressed separately from the JS bundle. The APK check compares
the uncompressed bytes with the source and rejects duplicates.

## Rebuild

Run from the repository root after `pnpm install`. The reference build uses
Ubuntu's arm64 Blender 4.0.2 with Python 3.12. No other assets are needed.

```sh
"${BLENDER:-blender}" -b -t 4 --factory-startup --disable-autoexec \
  --python-exit-code 1 -P apps/mobile/scripts/iron/build.py -- apps/mobile/assets/stage/iron.bin
pnpm --filter @lite/mobile exec vitest run src/iron src/stage/held.test.ts
```

Commit the binary with the script and update [SOURCES.md](SOURCES.md).
Rerun Android prebuild if you already have a generated `android/` directory.
The tests check both units, custom sizes, the gzip budget, fallback and
retry, placement at three phone widths, and grasps on both skeletons.

## Cost

The old equipment used no mesh asset. `iron.bin` is 201,426 bytes raw and
95,688 bytes with Python 3.12 gzip at level 9. CI measures the actual APK.

| Piece | Procedural triangles | New triangles |
| --- | ---: | ---: |
| Straight bar, 20 | 2,096 | 2,154 |
| EZ bar, 10 | 2,864 | 3,129 |
| 20 kg plate | 4,064 | 3,956 |
| Custom 7.5 kg plate | 3,248 | 3,942 |
| Collar | 316 | 444 |
| Dumbbell, 24 | 1,818 | 1,799 |
| Kettlebell, 24 | 2,694 | 1,927 |
| Medicine ball, 12 | 2,520 | 1,531 |
| Band | 960 | 768 |
| Rack upright with hook | 304 | 726 |
| Shelf with two ends | 216 | 608 |
| Stack slab, 55 | 1,024 | 378 |
| Selector pin | 344 | 576 |
| Guide rod, unchanged | 28 | 28 |

Counts include digits and vary with the label. `LIM1` stores named parts
with signed 16-bit coordinates at 8,192 steps per unit, signed byte normals,
a material slot and 16-bit triangle indices. The loader mirrors sleeves,
handles and heads. It stretches a plate's web without scaling its bore.
The same eleven digit and decimal meshes mark every weight. Assembly produces
one interleaved mesh per model key. While the pack loads, the same assembly
code uses simple shapes. A failed request leaves them on screen until the
next GL attachment retries. A successful one replaces them within the
usual per-frame build budget.

## Hands

`src/stage/held.ts` fits the templates in metres. X follows the grip and
positive Y hangs down. Grip radii are 14 mm for straight bars and dumbbells,
15 mm for the EZ bar and kettlebells. The EZ bar has a separate profile
with straight sections at the palms. Sleeves extend with the load. A band
under the feet still follows the moving arches with three flat strips.
