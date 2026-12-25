"""Round trip main's LBM1 asset. Work in mm, y up, origin between the ears."""

import gzip
import hashlib
import re
import struct
from pathlib import Path

import numpy as np

APP = Path(__file__).resolve().parents[3]
BODY = APP / "src/stage/body"
ORIGIN = np.array([0, 1680, 50])
RAW = (APP / "assets/stage/body.bin").read_bytes()
if hashlib.sha256(RAW).hexdigest() != "63629b3e5a0cd2e83880a4b30f30ea2c697fc681d11b5a504c1b1b86e2595546":
    raise ValueError("The source figure changed. Check the fit before updating the portrait study.")
MAGIC, VERSION, *LENGTHS = struct.unpack("<4s6I", RAW[:28])
assert MAGIC == b"LBM1" and VERSION == 1 and sum(LENGTHS) + 28 == len(RAW)
V, DELTA, TRI, H, HT = [RAW[i : i + n] for i, n in zip(28 + np.cumsum([0, *LENGTHS]), LENGTHS)]
PARTS = {
    key: tuple(map(int, row.split(",")))
    for key, row in re.findall(r"(\w+): \[([\d, ]+)\]", (BODY / "hair-data.ts").read_text())
}


def indices(data, count):
    out = []
    code = shift = new = 0
    for byte in data:
        code |= (byte & 127) << shift
        if byte & 128:
            shift += 7
            continue
        out.append(new - code)
        new += code == 0
        if len(out) == count:
            return np.array(out).reshape(-1, 3)
        code = shift = 0
    raise ValueError("Short triangle stream")


def unpack(data, count):
    return (
        np.frombuffer(data, "u1")[: 10 * count].reshape(10, count).T.copy().view("<i2").cumsum(0).astype("<i2")
    )


def pack(values):
    return np.diff(values, axis=0, prepend=np.zeros_like(values[:1])).view("u1").T.tobytes()


def normals(xy):
    xy = xy / 32767
    z = 1 - np.abs(xy).sum(1)
    xy += np.where(xy >= 0, 1, -1) * np.minimum(z[:, None], 0)
    n = np.column_stack((xy, z))
    return n / np.linalg.norm(n, axis=1, keepdims=True)


def read():
    count = len(V) // 24
    base = unpack(V, count)
    change = np.frombuffer(DELTA, "<i2", 5 * count).reshape(5, -1).T
    tri = indices(TRI, sum(b < 128 for b in TRI))
    bodies = []
    for data in (base, base + change):
        bodies.append((data[:, :3] / 16 - ORIGIN, normals(data[:, 3:]), tri))
    hair = {}
    values = unpack(H, len(H) // 10)
    for key, (start, n, offset, cut, hat) in PARTS.items():
        a = values[start : start + n]
        hair[key] = (a[:, :3] / 16 - ORIGIN, normals(a[:, 3:]), indices(HT[offset:], cut + hat), hat // 3)
    assert pack(base) == V[: 10 * count] and pack(values) == H
    return bodies, hair


def vault(points, female):
    """One continuous fit for both the skull and anything worn on it."""
    _x, y, z = points.T
    q = points.copy()

    def ramp(a, b):
        t = np.clip((y - a) / (b - a), 0, 1)
        return t * t * (3 - 2 * t)

    upper = ramp(-89, 20)
    forehead = ramp(12, 76) * np.clip((z + 2) / 82, 0, 1)
    rear = np.clip((-z - 5) / 70, 0, 1)
    if female:
        q[:, 0] *= 1 - upper * (0.059 - 0.03 * ramp(32, 110))
        q[:, 1] += 5 * ramp(0, 108) + 5 * rear * upper
        q[:, 2] += 3 * forehead - 6 * rear * upper
    else:
        q[:, 0] *= 1 + upper * (0.023 + 0.035 * ramp(18, 90))
        q[:, 1] -= 3 * ramp(0, 111)
        q[:, 2] -= 10 * forehead - 5 * rear * upper
    return q


def refine(bodies):
    """Split the edges around the eyes, lips and nose. Share each midpoint
    with the adjoining triangle, including those on the edge of the patch."""
    p, _, tri = bodies[0]
    x, y, z = p.T
    fine = (z > 64) & (x < 55) & (y > -92) & (y < 26)
    new = {}
    faces = []
    for a, b, c in tri:
        corners = [a, b, c]
        splits = []
        for i, j in ((a, b), (b, c), (c, a)):
            if fine[i] and fine[j]:
                splits.append(new.setdefault(tuple(sorted((i, j))), len(p) + len(new)))
            else:
                splits.append(None)
        count = 3 - splits.count(None)
        if count == 0:
            faces.append(corners)
        elif count == 3:
            u, v, w = splits
            faces.extend([(a, u, w), (u, b, v), (w, v, c), (u, v, w)])
        else:
            # Both endpoints must be inside, so there can only be one.
            assert count == 1
            k = next(i for i, s in enumerate(splits) if s is not None)
            a, b, c = corners[k:] + corners[:k]
            faces.extend([(a, splits[k], c), (splits[k], b, c)])
    edges = np.array(list(new))
    result = []
    for p, n, _ in bodies:
        mid = p[edges].mean(1)
        normal = n[edges].mean(1)
        normal /= np.linalg.norm(normal, axis=1, keepdims=True)
        result.append((np.vstack((p, mid)), np.vstack((n, normal)), np.array(faces)))
    return result, edges


def attributes(edges):
    count = len(V) // 24
    # The new vertices only lie on unpainted skin. Interpolate the two
    # influences, head and neck, without changing a single old weight.
    attrs = np.frombuffer(V, "u1").reshape(24, count)[10:].T
    patch = attrs[edges]
    assert np.all(patch[:, :, 0] == 3) and np.all(patch[:, :, 4:6].sum(2) == 255)
    assert np.all(patch[:, :, 8] == 17) and not patch[:, :, 9:12].any()
    extra = patch[:, 0].copy()
    extra[:, 4] = np.rint(patch[:, :, 4].mean(1))
    extra[:, 5] = 255 - extra[:, 4]
    extra[:, 1] = np.where(extra[:, 5] > 0, 4, 0)
    shades = []
    for light in (attrs[:, 12], attrs[:, 12] + np.frombuffer(DELTA, "u1", count, 10 * count)):
        shades.append(np.r_[light, np.rint(light[edges].mean(1)).astype("u1")])
    columns = np.vstack((attrs, extra))
    columns[:, 12] = shades[0]
    assert np.array_equal(columns[:count], attrs)
    return columns, shades


def measure(bodies, hair, folder, edges):
    """Pack a disposable LBM1. Check original vertices before reordering."""
    from export import octa, order, packed

    def encode(p, n):
        return np.column_stack((np.round((p + ORIGIN) * 16), octa(n))).astype("<i2")

    a, b = [encode(p, n) for p, n, _ in bodies]
    count = len(V) // 24
    old = unpack(V, count)
    delta = np.frombuffer(DELTA, "<i2", 5 * count).reshape(5, -1).T
    for new, src in ((a, old), (b, old + delta)):
        outside = src[:, 1] < 1530 * 16
        assert np.array_equal(new[:count][outside, :3], src[outside, :3])
        new[:count][outside] = src[outside]
        assert np.any(new[:count][~outside] != src[~outside])
    columns, shades = attributes(edges)
    tri, back = order(bodies[0][2], len(a))
    assert np.array_equal(back[tri], bodies[0][2])
    hv, hi = [], bytearray()
    for name in PARTS:
        p, n, t, _hat = hair[name]
        t, hair_order = order(t, len(p))
        hv.append(encode(p[hair_order], n[hair_order]))
        hi.extend(packed(t))
        print(name, (sum(PARTS[name][-2:]) // 3), len(t), "triangles")
    chunks = [
        pack(a[back]) + columns[back].T.tobytes(),
        (b - a)[back].T.tobytes() + (shades[1] - shades[0])[back].tobytes(),
        packed(tri),
        pack(np.vstack(hv)),
        hi,
    ]
    result = struct.pack("<4s6I", MAGIC, VERSION, *map(len, chunks)) + b"".join(chunks)
    assert len(back) == len(a) and len(chunks[0]) == 24 * len(a) and len(chunks[1]) == 11 * len(a)
    assert np.array_equal(unpack(chunks[0], len(a)), a[back])
    assert np.array_equal(indices(chunks[2], tri.size), tri)
    for label, data in (("main", RAW), ("study", result)):
        print(label, len(data), "bytes,", len(gzip.compress(data, 9, mtime=0)), "gzipped")
    (folder / "study.bin").write_bytes(result)
    # Count the same triangles before and after even when a chin crosses the
    # joint plane. Use the undeformed male rest positions as the reference.
    t = indices(TRI, sum(b < 128 for b in TRI))
    head = 2 * np.sum(old[t, 1].mean(axis=1) >= 1575 * 16)
    print("Body", 2 * len(tri), "including head", head + 2 * (len(tri) - len(t)), "was", 2 * len(t), head)
