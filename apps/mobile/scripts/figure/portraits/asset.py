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


def measure(bodies, hair, folder):
    """Build a throwaway binary. Keep weights, shading, zones and body indices intact."""
    from export import octa, order, packed

    def encode(p, n):
        return np.column_stack((np.round((p + ORIGIN) * 16), octa(n))).astype("<i2")

    a, b = [encode(p, n) for p, n, _ in bodies]
    old = unpack(V, len(a))
    delta = np.frombuffer(DELTA, "<i2", 5 * len(a)).reshape(5, -1).T
    for new, src in ((a, old), (b, old + delta)):
        outside = (src[:, 1] < 1530 * 16) | (src[:, 1] > 1770 * 16)
        assert np.array_equal(new[outside, :3], src[outside, :3])
        new[outside] = src[outside]
        assert np.any(new[~outside] != src[~outside])
    size = 10 * len(a)
    hv, hi = [], bytearray()
    for name in PARTS:
        p, n, t, _hat = hair[name]
        t, back = order(t, len(p))
        hv.append(encode(p[back], n[back]))
        hi.extend(packed(t))
        print(name, (sum(PARTS[name][-2:]) // 3), len(t), "triangles")
    chunks = [pack(a) + V[size:], (b - a).T.tobytes() + DELTA[size:], TRI, pack(np.vstack(hv)), hi]
    result = struct.pack("<4s6I", MAGIC, VERSION, *map(len, chunks)) + b"".join(chunks)
    for label, data in (("main", RAW), ("study", result)):
        print(label, len(data), "bytes,", len(gzip.compress(data, 9, mtime=0)), "gzipped")
    (folder / "study.bin").write_bytes(result)
    # Count the same triangles before and after even when a chin crosses the
    # joint plane. Use the undeformed male rest positions as the reference.
    t = bodies[0][2]
    print("Body", 2 * len(t), "including head", 2 * np.sum(old[t, 1].mean(axis=1) >= 1575 * 16))
