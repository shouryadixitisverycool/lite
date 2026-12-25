# Where the figure comes from

The body starts from two models in Blender Studio's Human Base Meshes bundle,
"Body Male - Realistic" and "Body Female - Realistic" by Dan Ulrich. The scripts
here fit both to one skeleton and one set of triangles, build a plain face, then
add the muscles, clothes, shoes and hair. Both figures share one head.

- File: https://download.blender.org/demo/asset-bundles/human-base-meshes/human-base-meshes-bundle-v1.4.1.zip
- SHA-256: `811f43accbb31a88266d932f8f5563b2d13586fca0ba2693aad1f5fe582b3515`
- Downloaded: 2026-12-23
- Licence: CC0 1.0, https://creativecommons.org/publicdomain/zero/1.0/. The
  licence field stored on both models in the `.blend` file says CC0.

CC0 needs no credit. We give it anyway.

The muscle areas are drawn in `muscles.py`. The hair, hats, clothes and shoes are
made by `hair.py` and `mesh.py`. No other model is used.

To rebuild, see `build.sh`.

## Portrait study

The separate [portrait scripts](portraits/README.md) start with the two bodies
in `apps/mobile/assets/stage/body.bin` at `b2ad4ea1`. That file comes from the
CC0 models above and the figure scripts in this repo.

- SHA-256 of `body.bin`: `63629b3e5a0cd2e83880a4b30f30ea2c697fc681d11b5a504c1b1b86e2595546`

The new head shapes, hair, hats and glasses are original work in this repo.
The proof uses the repo's face shader and adds paint in `portraits/studio.glsl`.
No other models, photos or textures went into the study.

The separate `flat.png` defect sheet draws this repo's old paths from
`apps/mobile/src/stage/mini-paths.ts` at `a6bd0f117d8aebb2dd8f0203833d4cadfb76675a`.
Those paths come from the same CC0 bodies and the repo's figure scripts.
SHA-256: `3f7d81fd057a31fe3d875cb8a52dccf0d60f5f4af0544fada1e30cb89f976264`.
They are not inputs to the new models.
