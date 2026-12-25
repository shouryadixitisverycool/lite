"""Blender study. Edit the two rest meshes without cutting the neck or changing the rig."""

import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils.bvhtree import BVHTree

here = Path(__file__).resolve().parent
sys.path[:0] = [str(here), str(here.parent)]

import asset
import cuts
from mesh import make_object
from shape import smoothstep as ease


def sculpt(body, female):
    p, original, tri = body
    x, y, z = p.T
    face = ease(18, 78, z) * ease(-146, -100, y) * ease(68, 32, y)
    jaw = ease(-149, -109, y) * ease(-24, -95, y) * ease(-52, 35, z)

    def pad(cx, cy, w, h):
        return np.exp(-(((x - cx) / w) ** 2) - ((y - cy) / h) ** 2)

    # Keep a common temple and crown. Change the ramus, chin, cheek and brow
    # independently. The two deltas are stored in the existing body columns.
    out = p.copy()
    chin = pad(0, -104, 24, 17)
    cheek = pad(48, -23, 25, 19)
    if female:
        neck = ease(-149, -116, y) * ease(-54, -124, y) * ease(64, -12, z)
        out[:, 0] *= 1 - 0.098 * jaw - 0.025 * face - 0.134 * neck
        out[:, 1] += 10 * ease(-149, -114, y) * ease(-28, -120, y) * ease(-25, 63, z)
        relief = -4 * jaw + face * (2.2 * cheek - 2 * pad(0, 5, 19, 20))
    else:
        out[:, 0] *= 1 + 0.11 * jaw + 0.025 * cheek * face
        out[:, 1] -= 3 * jaw
        relief = jaw * 2 + face * (3 * cheek - 2.8 * pad(45, -57, 17, 25))
    relief += face * ((3 if female else 6) * chin - 2 * pad(0, -88, 25, 8))

    # Rebuild the middle of the face around a continuous nasal bridge. The
    # nostril wings turn into the cheek instead of ending at a separate mesh.
    nose = ease(26, 14, x) * ease(-59, -48, y) * ease(24, 9, y)
    ground = 97 - 0.13 * y - 0.012 * x * x
    bridge = pad(0, -19, 9 if female else 11, 28)
    tip = pad(0, -36 if female else -39, 11 if female else 13, 10)
    wings = pad(12 if female else 14, -44, 5.7, 5.2)
    relief += (
        face
        * nose
        * (
            ground
            - z
            + (8 if female else 12) * bridge
            + (13 if female else 16) * tip
            + 5 * wings
            + 4 * pad(0, -47, 5, 6)
        )
    )
    brow = pad(27, 15, 28, 10)
    socket = pad(29, 2, 21, 12)
    lid = pad(30, -1, 14, 6)
    relief += face * ((3 if female else 6) * brow - 6 * socket + 5 * lid)
    # Lip planes, philtrum and corners. Paint follows these points through
    # the edit rather than being reprojected onto the smaller jaw.
    lip = pad(0, -69, 19, 4.6) + pad(0, -78, 16, 5)
    relief += face * (
        (4.6 if female else 3.6) * lip
        - 2 * pad(0, -62, 4, 8)
        - 2.7 * pad(22, -72, 5, 6)
        - 1.4 * pad(0, -73, 20, 2)
    )
    out[:, 2] += relief - (4 if female else 2) * ease(-144, -87, y) * ease(90, 20, y) * ease(5, 90, z)
    out = np.round(out * 16) / 16
    ob = make_object(out, tri, "Female" if female else "Male")
    ob.data.update()
    normals = np.array([v.normal[:] for v in ob.data.vertices])
    seam = x == 0
    normals[seam, 0] = 0
    # Fair the shading across the uneven original triangulation.
    src, dst = tri.ravel(), np.roll(tri, 1, axis=1).ravel()
    for _ in range(2):
        avg = np.zeros_like(normals)
        np.add.at(avg, src, normals[dst])
        normals += 0.12 * avg
        normals[seam, 0] = 0
        normals /= np.maximum(1e-8, np.linalg.norm(normals, axis=1, keepdims=True))
    weight = ease(-149, -110, y) * ease(73, 41, y) * ease(-65, 15, z)
    normals = original + weight[:, None] * (normals - original)
    normals /= np.linalg.norm(normals, axis=1, keepdims=True)
    return out, normals, tri


def build(folder):
    folder.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    before, _ = asset.read()
    bodies = [sculpt(body, i == 1) for i, body in enumerate(before)]
    p, _, tri = before[0]
    both = np.vstack((p, p * [-1, 1, 1]))
    faces = np.vstack((tri, tri[:, ::-1] + len(p)))
    scalp = BVHTree.FromPolygons(both.tolist(), faces.tolist(), all_triangles=True)
    styles = cuts.make(scalp)
    assert set(styles) == set(asset.PARTS)
    for p, n, t, hat in styles.values():
        assert np.isfinite(p).all() and np.isfinite(n).all()
        assert t.min() == 0 and t.max() < len(p) and 0 <= hat <= len(t)
    asset.measure(bodies, styles, folder)
    arrays = {f"head{i}": np.column_stack((p, n)) for i, (p, n, _) in enumerate(bodies)}
    for key, (p, n, t, hat) in styles.items():
        arrays[key] = np.column_stack((p, n))
        arrays[key + "_tri"] = t
        arrays[key + "_cloth"] = hat
    np.savez(folder / "models.npz", **arrays)


if __name__ == "__main__":
    build(Path(sys.argv[sys.argv.index("--") + 1]))
