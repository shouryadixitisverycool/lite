"""Step 3: bones and weights the way the app wants them, then metadata TS files plus a binary mesh asset."""

import os
import struct

import numpy as np

from mesh import AREAS, NONE
from muscles import MUSCLES
from shape import smoothstep

# Must match BONE in src/stage/body/skeleton.ts.
MIDDLE = ["pelvis", "spine", "chest", "head", "neck"]
SIDE = ["clav", "armHalf", "armSwing", "arm", "elbow", "fore", "twist", "hand", "f1", "f2", "f3", "th1", "th2",
        "hipHalf", "thigh", "knee", "shin", "foot", "toe"]
BONES = MIDDLE + [b + "L" for b in SIDE] + [b + "R" for b in SIDE]
SCALE = 16000


def app(p):
    """Blender's z-up to the app's y-up."""
    p = np.asarray(p, float)
    return np.stack([p[..., 0], p[..., 2], -p[..., 1]], -1)


def along(co, a, b):
    a, b = np.array(a), np.array(b)
    return (co - a) @ (b - a) / ((b - a) @ (b - a))


def rebone(co, w, names, j):
    """Splits each joint over a bone that turns half as far, so bends stay round."""
    out = {b: np.zeros(len(co)) for b in BONES}
    src = lambda n: w[:, names.index(n)].copy()
    for b in MIDDLE:
        out[b] = src(b)
    for k, s in (("L", 1), ("R", -1)):
        p = co * [s, 1, 1]
        clav, arm, fore, hand = (src(n + k) for n in ("clav", "arm", "fore", "hand"))
        fingers = [sum(src(f"f{f}{i}{k}") for f in range(1, 5)) for i in range(3)]
        thumb = [src(f"th{i}{k}") for i in range(3)]
        thigh, shin, foot, toe = (src(n + k) for n in ("thigh", "shin", "foot", "toe"))

        def bend(parent, child):
            all_ = np.maximum(parent + child, 1e-9)
            t = child / all_
            return parent * (1 - t), 2 * parent * child / all_, child * t

        upper, elbow, fore = bend(arm, fore)
        # Shoulder: everything the arm shares with the body.
        t = np.clip(arm + src("fore" + k) + hand + sum(fingers) + sum(thumb), 0, 1)
        clav = clav * (1 - t)
        for b in MIDDLE:
            out[b] = out[b] * (1 - t)
        upper = upper * t
        u = smoothstep(0.12, 0.9, along(p, j["shoulder"], j["elbow"]))
        out["clav" + k] = clav
        out["armHalf" + k] = 2 * t * (1 - t)
        out["armSwing" + k] = upper * (1 - u)
        out["arm" + k] = upper * u
        out["elbow" + k] = elbow
        v = smoothstep(0.15, 0.95, along(p, j["elbow"], j["wrist"]))
        out["fore" + k] = fore * (1 - v)
        out["twist" + k] = fore * v
        out["hand" + k] = hand + thumb[0] * 0.35
        for i in range(3):
            out[f"f{i + 1}{k}"] = fingers[i]
        out["th1" + k] = thumb[0] * 0.65
        out["th2" + k] = thumb[1] + thumb[2]
        t = np.clip(thigh + shin + foot + toe, 0, 1)
        upper, knee, shin = bend(thigh, shin)
        for b in MIDDLE:
            out[b] = out[b] * (1 - t)
        out["hipHalf" + k] = 2 * t * (1 - t)
        out["thigh" + k] = upper * t
        out["knee" + k], out["shin" + k], out["foot" + k], out["toe" + k] = knee, shin, foot, toe
    m = np.stack([out[b] for b in BONES], 1)
    return m / m.sum(1, keepdims=True)


def top4(w, seam):
    """The four strongest bones. On the middle line both sides pull the same, so the halves never part."""
    w = w.copy()
    m, k = len(MIDDLE), len(SIDE)
    pair = w[seam, m : m + k] + w[seam, m + k :]
    pair[pair < pair.max(1, keepdims=True)] = 0
    w[np.ix_(seam, range(m, m + k))] = pair / 2
    w[np.ix_(seam, range(m + k, m + 2 * k))] = pair / 2
    mid = w[seam, :m]
    mid[mid < np.sort(mid, 1)[:, -2:-1]] = 0
    w[seam, :m] = mid
    ids = np.argsort(-w, 1, kind="stable")[:, :4]
    v = np.take_along_axis(w, ids, 1)
    v /= v.sum(1, keepdims=True)
    q = np.floor(v * 255).astype(int)
    q[:, 0] += 255 - q.sum(1)
    for i in seam:
        side = ids[i] >= m
        if side.sum() == 2 and (~side).any():
            q[i, side] = int(v[i, side].mean() * 255)
            q[i, np.argmax(~side)] += 255 - q[i].sum()
    return np.where(q > 0, ids, 0), q


def octa(n):
    """A direction in two numbers."""
    n = n / np.abs(n).sum(1, keepdims=True)
    x, y, z = n.T
    fold = z < 0
    sx, sy = np.where(x >= 0, 1, -1), np.where(y >= 0, 1, -1)
    ox = np.where(fold, (1 - np.abs(y)) * sx, x)
    oy = np.where(fold, (1 - np.abs(x)) * sy, y)
    return np.round(np.stack([ox, oy], 1) * 32767).astype("<i2")


def order(tri, n):
    """Vertices in the order triangles first need them, which phones draw faster."""
    seen = np.full(n, -1)
    k = 0
    for v in tri.ravel():
        if seen[v] < 0:
            seen[v] = k
            k += 1
    back = np.zeros(k, int)
    back[seen[seen >= 0]] = np.where(seen >= 0)[0]
    return seen[tri], back


def packed(tri):
    """How far each corner is behind the next new vertex, seven bits to a byte."""
    out, new = bytearray(), 0
    for v in tri.ravel().tolist():
        code = new - v
        new += code == 0
        while code > 127:
            out.append(code & 127 | 128)
            code >>= 7
        out.append(code)
    return bytes(out)


def anchors(mesh, bone_w):
    """The middle of each muscle area, to find muscles under a finger: muscle, bone and vertex."""
    out = []
    p = app(mesh["co"])
    for i, (name, *_) in enumerate(AREAS):
        own = np.where(mesh["area"] == i)[0]
        if not len(own):
            raise SystemExit(f"{name} has no triangles")
        # A few points spread over it, the peak first.
        picks = [own[np.argmax(mesh["peak"][own])]]
        while len(picks) < 4:
            d = np.min([np.linalg.norm(p[own] - p[q], axis=1) for q in picks], 0) * (mesh["peak"][own] > 0.3)
            if d.max() < 0.045:
                break
            picks.append(own[np.argmax(d)])
        out += [[MUSCLES.index(name), int(np.argmax(bone_w[q])), int(q)] for q in picks]
    return out


def joints_of(j):
    f = [np.array(j[f"f{i}"]) for i in range(1, 5)]
    out = {n: j[n] for n in ("pelvis", "spine", "chest", "neck", "head", "clav", "shoulder", "elbow", "wrist", "hip", "knee", "ankle", "ball")}
    return out | {"index": f[0][0], "little": f[3][0], "f1": np.mean([x[0] for x in f], 0), "f2": np.mean([x[1] for x in f], 0), "f3": np.mean([x[2] for x in f], 0),
                  "th1": j["th"][0], "th2": j["th"][1], "tip": j["th"][3]}


def write(mesh, hair, face, path, hair_path, bin_path):
    w = rebone(mesh["co"], mesh["w"], mesh["names"], mesh["joints"])
    tri, back = order(mesh["tri"], len(mesh["co"]))
    seam = np.where(np.abs(mesh["co"][back][:, 0]) < 1e-5)[0]
    ids, q = top4(w[back], seam)
    v = np.zeros(len(back), dtype=[("p", "<i2", 3), ("n", "<i2", 2), ("b", "u1", 4), ("w", "u1", 4), ("m", "u1"), ("z", "u1"), ("k", "u1"), ("e", "u1"), ("s", "u1"), ("_", "u1")])
    # App axes keep the winding: the change of axes is a turn, not a mirror.
    figures = mesh["figures"]
    place = {f: np.round(app(m["co"][back]) * SCALE).astype("<i2") for f, m in figures.items()}
    facing = {f: octa(app(m["no"][back])) for f, m in figures.items()}
    light = {f: np.round(np.clip(m["shade"][back], 0, 1) * 255).astype("u1") for f, m in figures.items()}
    base, other = figures
    v["p"], v["n"], v["s"] = place[base], facing[base], light[base]
    # The second body, as what to add to the first. Columns, because they pack better.
    change = np.concatenate([(a[other] - a[base]).T.ravel().astype("<i2") for a in (place, facing)]).tobytes()
    change += (light[other] - light[base]).tobytes()
    v["b"], v["w"] = ids, q
    v["m"], v["z"] = mesh["muscle"][back], mesh["zone"][back]
    v["k"] = np.round(mesh["peak"][back] * 255)
    v["e"] = np.clip(np.round(mesh["edge"][back] * 8000), 0, 255)
    assert v.itemsize == 24 and len(v) < 32768
    at = np.full(len(mesh["co"]), -1)
    at[back] = np.arange(len(back))

    def pack_vertices(arr, int16_cols):
        raw = np.frombuffer(arr.tobytes(), dtype=np.uint8).reshape(len(arr), arr.itemsize)
        cols = np.frombuffer(arr.tobytes(), dtype="<u2").reshape(len(arr), arr.itemsize // 2)[:, :int16_cols]
        deltas = np.empty_like(cols)
        deltas[0] = cols[0]
        deltas[1:] = (cols[1:] - cols[:-1]) & 0xFFFF
        parts_b = []
        for c in range(int16_cols):
            parts_b.append((deltas[:, c] & 0xFF).astype(np.uint8))
            parts_b.append(((deltas[:, c] >> 8) & 0xFF).astype(np.uint8))
        for k in range(int16_cols * 2, arr.itemsize):
            parts_b.append(raw[:, k])
        return np.concatenate(parts_b).tobytes()

    hv, hi, parts = [], [], {}
    for name, (p, n, t, hat) in hair.items():
        t, bk = order(t, len(p))
        h = np.zeros(len(bk), dtype=[("p", "<i2", 3), ("n", "<i2", 2)])
        h["p"], h["n"] = np.round(app(p[bk]) * SCALE), octa(app(n[bk]))
        parts[name] = [sum(map(len, hv)), len(h), sum(map(len, hi)), t.size - hat * 3, hat * 3]
        hv.append(h)
        hi.append(packed(t))
    fmt = lambda p: "[" + ", ".join(f"{x:.4f}".rstrip("0").rstrip(".") if abs(x) > 5e-5 else "0" for x in app(p)) + "]"
    lines = [
        "// Generated by scripts/figure/build.sh. Do not edit by hand.",
        "// The left half of the bodies. figure-mesh.ts mirrors it.",
        "// Raw vertex, change, and triangle buffers live in assets/stage/body.bin.",
        "export type Figure = " + " | ".join(f'"{f}"' for f in figures) + ";",
        f"export const VERTEX_COUNT = {len(v)};",
        f"export const INDEX_COUNT = {tri.size};",
        "/** Joints of the left side in the pose the bodies were modelled in, metres, y up. */",
        "export const JOINTS: Record<",
        "  Figure,",
        "  Record<string, [number, number, number]>",
        "> = {",
        *[x for f, m in figures.items() for x in (f"  {f}: {{", *[f"    {k}: {fmt(p)}," for k, p in joints_of(m["joints"]).items()], "  },")],
        "};",
        "/** Places on the head, the same for both: the left side's, on the skin. */",
        "export const FACE = {",
        *[f"  {k}: {fmt(p)}," for k, p in face.items()],
        "} as const;",
        "/** Middle points of the muscles: muscle, bone, vertex. */",
        "export const LEFT_ANCHORS: readonly (readonly [number, number, number])[] = [",
        *[f"  [{m}, {b}, {at[q]}]," for m, b, q in anchors(mesh, w)],
        "];",
        "",
    ]
    hairs = [
        "// Generated by scripts/figure/build.sh. Do not edit by hand.",
        "// Raw hair vertex and triangle buffers live in assets/stage/body.bin.",
        "/** First vertex, vertices, first byte of the triangles, indices of the hair, indices of the hat right after them. */",
        "export const HAIR_PARTS = {",
        *[f"  {k}: [{', '.join(map(str, p))}]," for k, p in parts.items()],
        "} as const;",
        "",
    ]
    for file, text in ((path, lines), (hair_path, hairs)):
        with open(file, "w") as out:
            out.write("\n".join(text))
    blobs = [
        pack_vertices(v, 5),
        change,
        packed(tri),
        pack_vertices(np.concatenate(hv), 5),
        b"".join(hi),
    ]
    os.makedirs(os.path.dirname(os.path.abspath(bin_path)), exist_ok=True)
    with open(bin_path, "wb") as out:
        out.write(struct.pack("<4s6I", b"LBM1", 1, *(len(b) for b in blobs)))
        for b in blobs:
            out.write(b)
    print("WROTE", path, bin_path, len(v), "vertices", tri.size // 3, "triangles for one half; hair", {k: (p[3] + p[4]) // 3 for k, p in parts.items()})
