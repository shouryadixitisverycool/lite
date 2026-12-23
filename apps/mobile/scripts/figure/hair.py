"""Six heads of hair or hats, so a small picture still says who it is.

Each is a dome of rings around the head, from the crown down to its own edge,
so it fits the scalp and its edge is a clean curve.
"""

import numpy as np

from mesh import baked, make_object
from shape import smoothstep

STYLES = ["crop", "curls", "bun", "cap", "tail", "beanie"]
MIDDLE = np.array([0, 0.0, 1.69])
ROUND = 48
# Height of the edge at the front, temple, before the ear, over it, behind it, and at the nape.
ANGLES = np.radians([0, 40, 66, 82, 100, 122, 150, 180])
HAIRLINE = [1.752, 1.752, 1.738, 1.712, 1.702, 1.655, 1.622, 1.616]
CAP = [1.728, 1.727, 1.722, 1.718, 1.712, 1.704, 1.694, 1.690]
BEANIE = [1.716, 1.715, 1.711, 1.706, 1.700, 1.690, 1.676, 1.670]


def way(turn, fall):
    """A direction: `turn` from the front, `fall` from straight up."""
    return np.stack([np.sin(turn) * np.sin(fall), -np.cos(turn) * np.sin(fall), np.cos(fall)], -1)


class Skull:
    def __init__(self, skin):
        self.fall = np.linspace(0, np.radians(135), 90)
        self.turn = np.linspace(-np.pi, np.pi, ROUND, endpoint=False)
        self.at = np.zeros((ROUND, 90, 3))
        for i, t in enumerate(self.turn):
            for k, f in enumerate(self.fall):
                d = way(t, f)
                far = MIDDLE + d * 0.3
                hit = skin.bvh.ray_cast(far.tolist(), (-d).tolist())[0]
                self.at[i, k] = hit
        # Ears stick out of hats and hair, not through them.
        self.at[..., 0] = np.clip(self.at[..., 0], -0.0715, 0.0715)
        for _ in range(3):
            self.at = (np.roll(self.at, 1, 0) + 2 * self.at + np.roll(self.at, -1, 0)) / 4
        self.at[:, 0] = self.at[:, 0].mean(0)

    def dome(self, line, lift, steps):
        """Rings at `steps` metres above the edge (None: spread up to the crown)."""
        edge = np.interp(np.abs(self.turn), ANGLES, line)
        co = []
        rings = []
        for i, t in enumerate(self.turn):
            path = self.at[i]
            far = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(path, axis=0), axis=1))])
            k = int(np.argmax(path[:, 2] < edge[i]))
            a = (path[k - 1, 2] - edge[i]) / (path[k - 1, 2] - path[k, 2])
            end = far[k - 1] + a * (far[k] - far[k - 1])
            up = [*steps, *np.linspace(steps[-1], end, 10)[1:]]
            row = []
            for e in up:
                p = np.array([np.interp(end - e, far, path[:, c]) for c in range(3)])
                d = (p - MIDDLE) / np.linalg.norm(p - MIDDLE)
                row.append(p + d * lift(e, p, d))
            rings.append(row)
        n, m = ROUND, len(rings[0]) - 1
        co = [rings[i][j] for j in range(m) for i in range(n)] + [np.mean([r[-1] for r in rings], 0)]
        self.edge = np.array([r[1] for r in rings])
        q = []
        for j in range(m - 1):
            for i in range(n):
                a, b = j * n + i, j * n + (i + 1) % n
                q.append([a, b, b + n, a + n])
        q += [[(m - 1) * n + i, (m - 1) * n + (i + 1) % n, m * n] for i in range(n)]
        return baked(make_object(co, q, "hair"))


def rolled(height):
    """Full height above the edge, round at it, and tucked under the skin below."""
    def lift(e, p, d):
        h = height(e, p, d)
        return -0.004 if e < 0 else h * np.sqrt(min(1, e / 0.012) * (2 - min(1, e / 0.012))) + 0.001
    return lift


def blob(centre, size, tilt=0.0, seg=18, rings=10, taper=0.0):
    co, q = [], []
    for j in range(rings + 1):
        b = np.pi * j / rings
        for i in range(seg):
            a = 2 * np.pi * i / seg
            z = np.cos(b)
            k = np.sin(b) * (1 - taper * (0.5 - z / 2))
            x, y, z = np.cos(a) * k * size[0], np.sin(a) * k * size[1], z * size[2]
            co.append((x + centre[0], y * np.cos(tilt) - z * np.sin(tilt) + centre[1], y * np.sin(tilt) + z * np.cos(tilt) + centre[2]))
    for j in range(rings):
        for i in range(seg):
            a, b = j * seg + i, j * seg + (i + 1) % seg
            q.append([a, a + seg, b + seg, b])
    return baked(make_object(co, q, "blob"))


def visor(skull):
    """The peak of the cap, grown from its front edge."""
    from_ = [i for i, t in enumerate(skull.turn) if abs(t) < np.radians(64)]
    rim = skull.edge[from_]
    co, q = [], []
    n, m = len(rim), 5
    for side in (1, -1):
        for j in range(m):
            out = j / (m - 1)
            for p, i in zip(rim, from_):
                c = np.cos(skull.turn[i] * 90 / 66)
                push = np.array([p[0] * 0.10, -0.072 * max(c, 0) ** 0.55, -0.006 - 0.012 * (p[0] / 0.06) ** 2])
                co.append(p + push * out + [0, 0.004 * (1 - out), side * 0.0028 * (1 - out**3) + 0.002])
    for f in range(2):
        for j in range(m - 1):
            for i in range(n - 1):
                a = (f * m + j) * n + i
                face = [a, a + n, a + n + 1, a + 1]
                q.append(face if f == 0 else face[::-1])
    return baked(make_object(co, q, "visor"))


def join(*parts):
    n = np.cumsum([0] + [len(p[0]) for p in parts])
    return tuple(np.concatenate(x) for x in ([p[0] for p in parts], [p[1] for p in parts], [p[2] + o for p, o in zip(parts, n)]))


def grow(skin):
    skull = Skull(skin)
    steps = [-0.003, 0.0, 0.004, 0.012, 0.022]
    top = lambda p: smoothstep(1.67, 1.79, p[2])
    out = {"crop": skull.dome(HAIRLINE, rolled(lambda e, p, d: 0.006 + 0.012 * top(p)), steps)}
    # Curls: the nearest of many points on the head is the top of its curl.
    i = np.arange(20) + 0.5
    h = 1 - 2 * i / 20
    tops = way(np.pi * (1 + 5**0.5) * i, np.arccos(h))
    tops = tops[tops[:, 0] > -0.05]
    tops = np.concatenate([tops, tops * [-1, 1, 1]])

    def curls(e, p, d):
        near = np.arccos(np.clip(tops @ d, -1, 1)).min()
        return 0.014 + 0.024 * top(p) + 0.014 * np.sqrt(max(0, 1 - (near / 0.55) ** 2))

    out["curls"] = skull.dome(HAIRLINE, rolled(curls), steps)
    slick = skull.dome(HAIRLINE, rolled(lambda e, p, d: 0.006), steps)
    out["bun"] = join(slick, blob((0, 0.055, 1.787), (0.038, 0.038, 0.034), 0.6))
    out["tail"] = join(slick, blob((0, 0.112, 1.765), (0.02, 0.024, 0.022), 0.0, 12, 8), blob((0, 0.15, 1.69), (0.027, 0.026, 0.088), 0.32, 14, 10, 0.55))
    cap = skull.dome(CAP, rolled(lambda e, p, d: 0.008 + 0.012 * top(p)), steps)
    out["cap"] = join(cap, visor(skull))
    fold = lambda e, p, d: 0.008 + 0.008 * (1 - smoothstep(0.03, 0.036, e)) + 0.018 * smoothstep(1.74, 1.8, p[2])
    out["beanie"] = skull.dome(BEANIE, rolled(fold), [-0.003, 0.0, 0.004, 0.012, 0.028, 0.032, 0.037, 0.044])
    return {k: out[k] for k in STYLES}
