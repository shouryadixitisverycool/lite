"""Scalp, lofted locks and cloth patterns. All lengths in millimetres."""

from math import cos, pi, radians, sin

import numpy as np
from hair import smooth
from mesh import baked, make_object
from shape import smoothstep as ease

CENTRE = np.array([0, 10, -15])
ANGLES = [0, 16, 32, 44, 56, 65, 70, 76, 86, 99, 112, 134, 165, 180]
EDGE = [63, 67, 62, 51, 43, 20, -6, 6, 11, 5, -32, -50, -54, -56]


def unit(v):
    return v / np.linalg.norm(v, axis=-1, keepdims=True)


def radial(angle, fall):
    a, f = radians(angle), radians(fall)
    return np.array([sin(a) * sin(f), cos(f), cos(a) * sin(f)])


def lane(angle, front):
    a, f = radians(angle), radians(front)
    return np.array([sin(a), cos(a) * cos(f), cos(a) * sin(f)])


class Scalp:
    def __init__(self, bvh):
        # Sample a common cap. Smooth only the radius so it can't drift off
        # centre. Exclude the ear rims from the combing surface.
        def radius(a, f):
            d = radial(a, f)
            hit = bvh.ray_cast(CENTRE, d)[0]
            return min(np.linalg.norm(CENTRE - hit) if hit else 107, 81 / max(0.01, abs(d[0])))

        self.r = np.array([[radius(a, f) for f in range(0, 143, 2)] for a in range(0, 360, 4)])
        for _ in range(3):
            self.r = (np.roll(self.r, 1, 0) + 2 * self.r + np.roll(self.r, -1, 0)) / 4

    def at(self, d, lift=0):
        d = unit(d)
        a = np.degrees(np.arctan2(d[0], d[2])) / 4 % 90
        f = min(70.999, np.degrees(np.arccos(d[1])) / 2)
        i, j = int(a), int(f)
        row = (1 - a + i) * self.r[i % 90] + (a - i) * self.r[(i + 1) % 90]
        return CENTRE + d * (row[j] * (1 - f + j) + row[j + 1] * (f - j) + lift)

    def edge(self, a, line=EDGE):
        y = np.interp(abs(a), ANGLES, line)
        lo, hi = 0, 140
        for _ in range(10):
            mid = (lo + hi) / 2
            if self.at(radial(a, mid))[1] > y:
                lo = mid
            else:
                hi = mid
        return lo


class Pattern:
    """Collect the panels of a single Blender object, sharing the poles."""

    def __init__(self):
        self.v = []
        self.f = []

    def surface(self, rings, start=None, end=None):
        # Around first, then along. Closed profiles run counterclockwise
        # when looking back along the path.
        first = len(self.v)
        n = len(rings[0])
        for row in rings:
            self.v.extend(row)
        last = len(self.v) - n
        for k in range(first, last, n):
            for i in range(n):
                a, b = k + i, k + (i + 1) % n
                self.f.append((a, b, b + n, a + n))
        for at, apex, reverse in ((first, start, True), (last, end, False)):
            if apex is not None:
                for i in range(n):
                    f = (at + i, at + (i + 1) % n, len(self.v))
                    self.f.append(f[::-1] if reverse else f)
                self.v.append(apex)

    def lock(self, path, width, depth, steps=9, sides=7, root=0.54, tip=0.09, twist=0, up=None):
        """Transport the wide axis along an S curve. Tuck the root and split
        the tip off the surface so the silhouette breaks before the next lock."""
        path = smooth(path, steps)
        tangent = unit(np.gradient(path, axis=0))
        rings = []
        for i, (p, along) in enumerate(zip(path, tangent)):
            t = i / (steps - 1)
            if i == 0:
                axis = np.cross(p - CENTRE if up is None else up, along)
                if np.linalg.norm(axis) < 0.001:
                    axis = np.cross([1, 0, 0], along)
            axis = unit(axis - along * (axis @ along))
            normal = np.cross(along, axis)
            w = axis * cos(twist * t) + normal * sin(twist * t)
            h = np.cross(along, w)
            scale = (root + (1 - root) * ease(0, 0.37, t)) * (1 - (1 - tip) * t**3)
            rings.append(
                [
                    p + scale * (w * width * cos(a) + h * depth * sin(a))
                    for a in np.arange(sides) * (2 * pi / sides)
                ]
            )
        self.surface(rings, path[0], path[-1])

    def oval(self, c, size, rows=6, n=10, phase=0):
        rings = []
        for b in np.linspace(-pi / 2, pi / 2, rows + 1)[1:-1]:
            row = []
            for a in np.arange(n) * 2 * pi / n:
                r = cos(b) * (1 + 0.09 * sin(3 * a + phase + 3 * b))
                row.append(c + np.array(size) * [r * sin(a), sin(b), r * cos(a)])
            rings.append(row)
        self.surface(rings, c - [0, size[1], 0], c + [0, size[1], 0])

    def mesh(self, name):
        return baked(make_object(self.v, self.f, name))


class Cut(Pattern):
    def __init__(self, scalp):
        super().__init__()
        self.s = scalp
        self.hat = Pattern()
        self.rng = np.random.default_rng(761)

    def cap_surface(self, height=6, crown=5, line=EDGE, rows=8, n=48, profile=None, cloth=False):
        curves = []
        for a in np.linspace(-180, 180, n, endpoint=False):
            edge = self.s.edge(a, line)
            row = []
            for t in [-0.015, 0, 0.036, 0.10, *np.linspace(0.19, 1, rows)]:
                d = radial(a, edge * (1 - t))
                r = height + crown * max(0, d[1]) ** 2
                if profile:
                    r = profile(r, a, t, d)
                lift = -5 if t < 0 else r * min(1, 0.22 + 12 * t)
                row.append(self.s.at(d, lift))
            curves.append(row)
        grid = np.array(curves).transpose(1, 0, 2)
        (self.hat if cloth else self).surface(grid[:-1], end=grid[-1].mean(0))
        return grid

    def buzz(self):
        def fade(r, a, t, d):
            return 2.6 + 4.8 * ease(0, 0.65, t) + 0.5 * sin(radians(15 * a)) * sin(t * pi)

        self.cap_surface(rows=10, profile=fade)

    def crop(self):
        self.cap_surface(4, 11)
        for j, front in enumerate([-64, -33, -3, 22]):
            for i in range(5):
                side = (i - 2) * 16 + self.rng.uniform(-3, 3)
                start = front + self.rng.uniform(-5, 5)
                sweep = 19 - 0.30 * side
                end = start + 54 - abs(side) / 5 if j < 3 else 63 + 5 * sin(i * 1.7) - abs(side) / 8
                self.lock(
                    [
                        self.s.at(lane(side + sweep * t, start + (end - start) * t), h)
                        for t, h in [(0, 4), (0.34, 18), (0.7, 21), (1, 8)]
                    ],
                    22,
                    10,
                    10,
                    8,
                    tip=0.52,
                    twist=0.38,
                )

    def part(self):
        self.cap_surface(5, 7)
        for side in (-1, 1):
            for j, f in enumerate(np.linspace(-65, 52, 9)):
                quiff = ease(10, 52, f) if side == 1 else 0
                path = [
                    self.s.at(lane(-25 + (72 + 25 * side) * t * side, f + offset), h)
                    for t, offset, h in [
                        (0, 0, 6),
                        (0.23, 5, 17 + 16 * quiff),
                        (0.53, 6, 18 + 10 * quiff),
                        (0.78, -7, 14),
                        (1, -32, 6),
                    ]
                ]
                self.lock(path, 18, 8, 15 if side == 1 else 10, 8, twist=0.32 * side)

    def tied(self, to):
        self.cap_surface(5, 3)
        for a in range(-168, 180, 24):
            start = radial(a, self.s.edge(a) - 3)
            self.lock(
                [
                    self.s.at(start * (1 - t) + to * t, h)
                    for t, h in [(0, -4), (0.28, 7), (0.55, 9), (0.82, 8), (1, 7)]
                ],
                20,
                5,
                10,
                7,
                root=0.21,
                tip=0.35,
            )
        return self.s.at(to, 14)

    def bun(self):
        d = lane(0, -35)
        c = self.tied(d) + d * 15
        self.oval(c, [34, 32, 36], 7, 12)
        for i in range(6):
            path = []
            for t, r, h in [(0, 25, -19), (0.36, 34, -4), (0.68, 29, 14), (1, 5, 32)]:
                a = i * pi / 3 + t * 2.6
                path.append(c + d * h + r * (np.array([cos(a), 0, 0]) + lane(0, 55) * sin(a)))
            self.lock(path, 14, 10, steps=12, sides=8, root=0.9, twist=0.8)

    def tail(self):
        c = self.tied(lane(0, -52))
        self.hat.oval(c, [21, 19, 20])
        for k in range(7):
            x, z = 17 * cos(2 * pi * k / 7), 15 * sin(2 * pi * k / 7)
            path = [
                c,
                c + [x * 0.65, 7, -28 + z * 0.4],
                c + [x, -30, -53 + z],
                c + [x + 7, -92, -43 + z],
                c + [x * 0.72, -138, -39 + z],
                c + [x * 0.4 - 15, -176 + 12 * sin(k * 4), -54 + z * 0.7],
            ]
            self.lock(path, 15, 13, 11, 6, twist=0.7)

    def afro(self):
        # One softly scalloped envelope, rolling from the temple to a
        # sphere whose centre is higher and farther back than the skull.
        centres = np.array(
            [radial(i * 137.508, np.degrees(np.arccos(1 - 2 * (i + 0.5) / 178))) for i in range(178)]
        )

        def radius(r, a, t, d):
            offset = CENTRE - [0, 32, -30]
            b = offset @ d
            boundary = np.sqrt(b * b + 144**2 - offset @ offset) - b
            radius = np.linalg.norm(self.s.at(d) - CENTRE)
            ripples = 5.5 * np.exp(120 * ((centres @ d).max() - 1))
            return 2 + (boundary - radius + ripples + self.rng.uniform(-1.8, 1.8)) * np.sqrt(
                ease(-0.04, 0.32, t)
            )

        self.cap_surface(rows=22, n=80, profile=radius)

    def curls(self):
        self.cap_surface(11, 13, rows=10)
        # Work in staggered rings starting on the actual hairline. Each
        # curl returns into the volume at both ends.
        for j, count in enumerate([20, 19, 16, 13, 9, 5, 1]):
            for i in range(count):
                a = (i + 0.5 * (j % 2)) * 360 / count - 180 + self.rng.uniform(-3, 3)
                f = (self.s.edge(a) - 3) * (1 - j / 6) + self.rng.uniform(-3, 3)
                d = radial(a, f)
                r = self.rng.uniform(15, 20)
                c = self.s.at(d, (9 if j == 0 else 16 + 6 * d[1]) + self.rng.uniform(-2, 2))
                w = unit(np.cross(d, [0, 0, 1]))
                h = np.cross(d, w)
                phase = self.rng.uniform(-pi, pi)
                path = [
                    c
                    + 0.66 * r * (w * cos(u + phase) + h * sin(u + phase))
                    + d * r * (0.88 * sin(u * 0.55) - 0.5)
                    for u in np.linspace(0, 5.7, 7)
                ]
                self.lock(path, r * 0.72, r * 0.72, 8, 5, 0.72, 0.57)

    def braids(self):
        self.cap_surface(4, 2)
        for side in range(-3, 4):
            path = [
                self.s.at(lane(side * 17, f), min(6, 2 + i * 2))
                for i, f in enumerate(np.linspace(64 - abs(side), -111, 12))
            ]
            path += [path[-1] + [0, -27, -3], path[-1] + [-side * 4, -59, 3]]
            spine = smooth(path, 31)
            for sign in (-1, 1):
                plait = []
                for k, (p, along) in enumerate(zip(spine, unit(np.gradient(spine, axis=0)))):
                    w = unit(np.cross(p - CENTRE, along))
                    a = k * 1.55
                    plait.append(p + sign * 5 * (w * cos(a) + np.cross(along, w) * sin(a)))
                self.lock(plait, 7.4, 7.2, len(plait), 5, 0.48, 0.58)

    def falling(self, long):
        self.cap_surface(8, 8)
        for side in (-1, 1):
            for i in range(9):
                t = i / 8
                a = (51 + 128 * t) * side
                f = 59 - 128 * t
                start, ear = lane(side * 2 - 6, f), radial(a, 84)
                path = [
                    self.s.at(start * (1 - s) + ear * s, h)
                    for s, h in [(0, 12), (0.24, 21), (0.56, 23), (0.81, 21), (1, 21)]
                ]
                p = path[-1]
                outward = radial(a, 90)
                drift = radial(a + 90, 90) * side
                length = (182 if long else 110) + t * 21 + self.rng.uniform(-6, 6)
                if i == 0:
                    length *= 0.83
                for v, flare in [(0.27, 2), (0.58, -3), (0.84, 4 if long else -7), (1, -4 if long else -21)]:
                    wave = sin(7 * v + i * 0.76 + side)
                    path.append(
                        p + [0, -v * length, 0] + outward * (flare + 4 * wave) + drift * (7 * wave + 12 * v)
                    )
                self.lock(path, 26, 12, 18, 8, root=0.52, tip=0.43 if long else 0.64, twist=side * 0.18)

    def hat_style(self, cap):
        self.cap_surface(4, 0, rows=4)

        def profile(r, a, t, d):
            if cap:
                return r + 1.6 * abs(sin(radians(3 * a))) + 2 * ease(0.14, 0.05, t)
            return r + 10 * ease(0.31, 0.24, t) + 0.9 * cos(radians(24 * a))

        line = [h - (0 if cap else 10) for h in [50, 49, 48, 46, 44, 42, 41, 39, 36, 34, 29, 19, 14, 12]]
        grid = self.cap_surface(11, 9 if cap else 25, line, 13, 60, profile, True)
        if cap:
            self.hat.oval(self.s.at([0, 1, 0], 21), [7, 4, 7], 4, 8)
            # Curved bill. The closed section is thin at the leading edge.
            rings = []
            for i, p in enumerate(grid[3, 20:41]):
                t = (i - 10) / 10
                extent = 73 * (1 - 0.999 * t * t) ** 0.68
                rings.append(
                    [
                        p
                        + [
                            t * s * 6 * (1 - t * t),
                            y * (1 - 0.8 * t * t) - s * extent * 0.24 - 5,
                            s * extent - 4,
                        ]
                        for s, y in [
                            (-0.12, 3),
                            (0.4, 3),
                            (0.97, 2),
                            (1, 0),
                            (0.96, -2),
                            (0.4, -3),
                            (-0.12, -3),
                        ]
                    ]
                )
            self.hat.surface(rings, np.mean(rings[0], axis=0), np.mean(rings[-1], axis=0))

    def scarf(self):
        # Bias cut around the face, over the ears and into a gathered back.
        rings = []
        for t in [-0.04, 0, 0.04, 0.1, 0.22, 0.37, 0.55, 0.75, 0.93, 1, 1.13, 1.28, 1.45, 1.62, 1.8, 1.95]:
            ring = []
            for a in np.arange(48) * pi / 24:
                opening = 0.79 + 0.09 * cos(a) + 0.12 * sin(a) ** 2
                angle = opening * (1 - t / 2) + pi * t / 2
                d = np.array([sin(a) * sin(angle), cos(a) * sin(angle), cos(angle)])
                c = np.array([0, -9, -15])
                r = 1 / np.linalg.norm(d / [99, 142, 132])
                fold = 4 * sin(13 * t + 3 * sin(a)) * sin(a) ** 2
                r += fold + 5 * sin(t * pi / 2)
                # The jaw extends beyond the skull ellipsoid. Roll the
                # binding over it, then return the cloth to the throat.
                jaw = ease(-0.24, -0.92, cos(a))
                point = c + r * d
                point[2] += (8 + 16 * jaw) * ease(0.58, 0.05, t)
                point[1] -= 25 * jaw * ease(0.44, 0, t)
                if t < 0:
                    point = c + 0.61 * (point - c)
                ring.append(point)
            rings.append(ring[::-1])
        self.hat.surface(rings, end=[0, -9, -147])
        collar = []
        for y, r in [
            (-190, 76),
            (-176, 100),
            (-160, 98),
            (-155, 88),
            (-148, 94),
            (-135, 91),
            (-120, 78),
            (-110, 81),
            (-87, 72),
        ]:
            collar.append(
                [
                    [sin(a) * r, y - 12 * cos(a) + 6 * sin(2 * a + y * 0.05), -27 + cos(a) * (r + 10)]
                    for a in np.arange(40) * pi / 20
                ]
            )
        self.hat.surface(collar)


def make(scalp):
    from hair import STYLES, join

    styles = {}
    surface = Scalp(scalp)
    for key in STYLES:
        cut = Cut(surface)
        if key in ("bob", "long"):
            cut.falling(key == "long")
        elif key in ("cap", "beanie"):
            cut.hat_style(key == "cap")
        else:
            getattr(cut, key)()
        parts = [p.mesh(key) for p in (cut, cut.hat) if p.v]
        styles[key] = (*join(*parts), len(parts[-1][2]) if cut.hat.v else 0)
    return styles
