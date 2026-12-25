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

    # Carry the new crown through the hair. Sculpt the rest below its edge.
    out = asset.vault(p, female)
    ear = ease(71, 85, x) * ease(-63, -43, y) * ease(21, 3, y) * ease(14, -3, z)
    out[:, 0] -= np.maximum(x - 74, 0) * (0.52 if female else 0.38) * ear
    out[:, 1] -= (y + 19) * (0.22 if female else 0.11) * ear
    out[:, 2] -= (z + 12) * 0.18 * ear
    # Ridge from the angle of the mandible to the underside of the chin.
    edge = y + 74 + 0.44 * np.clip(z - 8, -16, 93)
    angle = np.exp(-(((edge - 4) / 14) ** 2)) * ease(-28, 10, z)
    neck = ease(-149, -110, y) * ease(9, -16, edge) * ease(83, 34, z)
    underside = ease(6, -14, edge) * ease(-149, -110, y) * ease(3, 72, z)
    chin = pad(0, -104, 24, 17)
    cheek = pad(48, -23, 25, 19)
    if female:
        out[:, 0] *= (
            1 - 0.064 * jaw - 0.166 * neck - 0.078 * pad(72, -61, 24, 29) + 0.009 * angle + 0.012 * cheek * face
        )
        out[:, 1] += 12 * ease(-149, -113, y) * ease(1, -115, y) * ease(-27, 45, z)
        relief = -4 * jaw + face * (3.4 * cheek - 2.5 * pad(0, 5, 19, 20))
    else:
        out[:, 0] *= 1 + 0.075 * jaw + 0.065 * angle - 0.096 * neck + 0.017 * cheek * face
        out[:, 1] -= 4 * jaw
        relief = jaw * 2 + face * (4.5 * cheek - 4 * pad(45, -57, 17, 25))
    relief += face * ((4 if female else 7) * chin - 3 * pad(0, -88, 25, 8)) - 10 * underside

    # Rebuild the middle of the face around a continuous nasal bridge. The
    # nostril wings turn into the cheek instead of ending at a separate mesh.
    nose = ease(33, 13, x) * ease(-60, -48, y) * ease(24, 9, y)
    ground = 98 - 0.14 * y - 0.008 * x * x
    bridge = pad(0, -19, 9 if female else 11, 28)
    tip = pad(0, -37 if female else -40, 10 if female else 13, 9)
    wings = pad(11 if female else 14, -44, 5.2, 5.6)
    nostrils = pad(8 if female else 10, -48, 3.2, 2.3)
    relief += (
        face
        * nose
        * (
            ground
            - z
            + (8 if female else 13) * bridge
            + (14 if female else 17) * tip
            + 6 * wings
            - 3.5 * nostrils
            + 5 * pad(0, -47, 5, 6)
        )
    )
    brow = pad(27, 17 if female else 14, 28, 10)
    socket = pad(30, 2, 22, 13)
    lid = pad(31, 0, 15 if female else 14, 7.5 if female else 6)
    fold = pad(32, 9, 14, 2.6)
    relief += face * (
        (3 if female else 8) * brow
        - (8 if female else 10) * socket
        + (8 if female else 7) * lid
        - 1.9 * fold
        + 1.9 * pad(32, -8, 14, 3)
    )
    # Lip planes, philtrum and corners. Paint follows these points through
    # the edit rather than being reprojected onto the smaller jaw.
    lip = pad(5, -69, 16, 4.2) + pad(0, -78, 17, 5)
    relief += face * (
        (5.5 if female else 4.3) * lip
        - 2 * pad(0, -62, 3.8, 8)
        - 2.7 * pad(22, -72, 5, 6)
        - 1.4 * pad(0, -73, 20, 2)
    )
    out[:, 2] += relief - (4 if female else 2) * ease(-144, -87, y) * ease(90, 20, y) * ease(5, 90, z)
    # Round the transitions across the lower cheek and skull. Smooth the
    # displacement, not the vertex positions, to preserve the attachment.
    src, dst = tri.ravel(), np.roll(tri, 1, axis=1).ravel()
    # The muscle chart duplicates vertices. All copies need the same
    # displacement and normal, even across a chart boundary on the neck.
    _, group = np.unique(p, axis=0, return_inverse=True)
    group = group.ravel()
    count = np.maximum(1, np.bincount(group[src], minlength=len(p)))[:, None]

    def neighbors(field):
        avg = np.zeros_like(field)
        np.add.at(avg, group[src], field[dst])
        return (avg / count)[group]

    fade = ease(-150, -121, y) * ease(70, 37, z) * (1 - ear)
    for _ in range(3):
        delta = out - p
        out += 0.42 * fade[:, None] * (neighbors(delta) - delta)
        out[x == 0, 0] = 0
    # Ease the earlobe into the side of the neck. Keep the helix and
    # the corner under the chin outside the smoothing brush.
    lobe = pad(78, -49, 13, 9) * np.exp(-(((z + 8) / 16) ** 2))
    for _ in range(3):
        out += 0.43 * lobe[:, None] * (neighbors(out) - out)
    # Round the two profile turns across the jaw and upper neck without
    # erasing the plane under the chin. The neck chart stays welded.
    corner = pad(53, -99, 26, 29) * ease(-149, -110, y) * ease(85, 45, z)
    for _ in range(3):
        out += 0.32 * corner[:, None] * (neighbors(out) - out)
        out[x == 0, 0] = 0

    # Avoid rolling already narrow triangles over at the ears and nostrils.
    def area(q):
        a, b, c = q[tri].transpose(1, 0, 2)
        return np.cross(b - a, c - a)

    baseline = area(p)
    for _ in range(40):
        out = np.round(out * 16) / 16
        signed = np.sum(baseline * area(out), axis=1)
        flipped = signed < 0
        if not flipped.any():
            break
        # Push perpendicular to the opposite edge in the old face plane.
        # Retain the sculpt's depth and never move the centre seam sideways.
        bad = tri[flipped]
        edges = out[bad[:, [1, 2, 0]]] - out[bad[:, [2, 0, 1]]]
        grad = np.cross(edges, baseline[flipped, None, :])
        grad[:, :, 0] *= x[bad] != 0
        amount = -signed[flipped] / np.maximum((grad**2).sum((1, 2)), 1e-8)
        amount += 0.09 / np.maximum(np.linalg.norm(grad, axis=2).max(1), 1e-8)
        correction = np.zeros_like(p)
        np.add.at(correction, group[bad], grad * amount[:, None, None])
        out += correction[group]
    assert not flipped.any()
    # No boundary other than the mirror seam is allowed across the crown.
    top = out[:, 1] > 88
    rim, uses = np.unique(np.sort(np.column_stack((src, dst)), axis=1), axis=0, return_counts=True)
    border = rim[top[rim].all(1) & (uses == 1)]
    assert np.all(out[border, 0] == 0) and np.all(area(out)[top[tri].all(1), 1] > 0)
    _, first = np.unique(p, axis=0, return_index=True)
    assert np.array_equal(out[first[group]], out)
    assert np.all(out[x == 0, 0] == 0)
    ob = make_object(out, tri, "Female" if female else "Male")
    ob.data.update()
    normals = np.array([v.normal[:] for v in ob.data.vertices])
    summed = np.zeros_like(normals)
    np.add.at(summed, group, normals)
    normals = summed[group]
    normals /= np.maximum(1e-8, np.linalg.norm(normals, axis=1, keepdims=True))
    seam = x == 0
    normals[seam, 0] = 0
    # Fair the shading across the uneven original triangulation.
    for _ in range(2):
        normals += 0.72 * neighbors(normals)
        normals[seam, 0] = 0
        normals /= np.maximum(1e-8, np.linalg.norm(normals, axis=1, keepdims=True))
    weight = ease(-149, -115, y)
    normals = original + weight[:, None] * (normals - original)
    normals /= np.linalg.norm(normals, axis=1, keepdims=True)
    return out, normals, tri


def build(folder):
    folder.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    before, _ = asset.read()
    refined, edges = asset.refine(before)
    bodies = [sculpt(body, i == 1) for i, body in enumerate(refined)]
    p, _, tri = before[0]
    both = np.vstack((p, p * [-1, 1, 1]))
    faces = np.vstack((tri, tri[:, ::-1] + len(p)))
    scalp = BVHTree.FromPolygons(both.tolist(), faces.tolist(), all_triangles=True)
    styles = cuts.make(scalp)
    assert set(styles) == set(asset.PARTS)
    for p, n, t, hat in styles.values():
        assert np.isfinite(p).all() and np.isfinite(n).all()
        assert t.min() == 0 and t.max() < len(p) and 0 <= hat <= len(t)
        a, b, c = (np.round(p * 16) / 16)[t].transpose(1, 0, 2)
        assert np.all(np.linalg.norm(np.cross(b - a, c - a), axis=1) > 0)
        assert np.allclose(np.linalg.norm(n, axis=1), 1, atol=0.001)
    asset.measure(bodies, styles, folder, edges)
    arrays = {f"head{i}": np.column_stack((p, n)) for i, (p, n, _) in enumerate(bodies)}
    for key, (p, n, t, hat) in styles.items():
        arrays[key] = np.column_stack((p, n))
        arrays[key + "_tri"] = t
        arrays[key + "_cloth"] = hat
    np.savez(folder / "models.npz", **arrays)


if __name__ == "__main__":
    build(Path(sys.argv[sys.argv.index("--") + 1]))
