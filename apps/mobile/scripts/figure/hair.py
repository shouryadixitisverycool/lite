"""Heads of hair and hats, so a small picture still says who it is.

Each is a close layer on the scalp with a clean edge, and thick locks laid over
it the way that hair is combed.
"""

import numpy as np

from mesh import baked, make_object
from shape import smoothstep

MIDDLE = np.array([0, -0.035, 1.69])
ROUND = 52
# Height of the edge at the front, temple, sideburn, before the ear, over it, behind it, and at the nape.
ANGLES = np.radians([0, 28, 46, 58, 70, 80, 94, 118, 150, 180])
HAIRLINE = [1.752, 1.746, 1.734, 1.716, 1.69, 1.682, 1.69, 1.645, 1.61, 1.602]
CAP = [1.728, 1.727, 1.724, 1.722, 1.718, 1.716, 1.712, 1.7, 1.688, 1.684]
BEANIE = [1.716, 1.715, 1.713, 1.711, 1.706, 1.704, 1.700, 1.690, 1.676, 1.670]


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
        self.at[..., 0] = np.clip(self.at[..., 0], -0.0815, 0.0815)
        for _ in range(3):
            self.at = (np.roll(self.at, 1, 0) + 2 * self.at + np.roll(self.at, -1, 0)) / 4
        self.at[:, 0] = self.at[:, 0].mean(0)

    def on(self, d, lift=0.0):
        """The place on the scalp in direction `d`, and `lift` metres out from it."""
        d = np.asarray(d, float) / np.linalg.norm(d)
        t = (np.arctan2(d[0], -d[1]) + np.pi) / (2 * np.pi) * ROUND
        f = np.clip(np.arccos(np.clip(d[2], -1, 1)) / self.fall[-1] * 89, 0, 88.999)
        i, k = int(t) % ROUND, int(f)
        a, b = t - int(t), f - k
        at = self.at
        row = (1 - b) * at[i, k] + b * at[i, k + 1], (1 - b) * at[(i + 1) % ROUND, k] + b * at[(i + 1) % ROUND, k + 1]
        return (1 - a) * row[0] + a * row[1] + d * lift

    def dome(self, line, lift, steps, rows=10, stop=None):
        """Rings at `steps` metres above the edge, then on up to the crown, or only `stop` metres up."""
        edge = np.interp(np.abs(self.turn), ANGLES, line)
        co = []
        rings = []
        for i, t in enumerate(self.turn):
            path = self.at[i]
            far = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(path, axis=0), axis=1))])
            k = int(np.argmax(path[:, 2] < edge[i]))
            a = (path[k - 1, 2] - edge[i]) / (path[k - 1, 2] - path[k, 2])
            end = far[k - 1] + a * (far[k] - far[k - 1])
            up = [*steps, *np.linspace(steps[-1], stop or end, rows)[1:]]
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


def rolled(height, over=0.012):
    """Full height `over` metres above the edge, round at it, and tucked under the skin below."""
    def lift(e, p, d):
        h = height(e, p, d)
        return -0.004 if e < 0 else h * np.sqrt(min(1, e / over) * (2 - min(1, e / over))) + 0.001
    return lift


def smooth(points, steps):
    """A round curve through a few points."""
    p = np.array(points, float)
    p = np.concatenate([[2 * p[0] - p[1]], p, [2 * p[-1] - p[-2]]])
    out = []
    for t in np.linspace(0, len(p) - 3 - 1e-9, steps):
        i, u = int(t), t - int(t)
        a, b, c, d = p[i : i + 4]
        out.append(0.5 * (2 * b + (c - a) * u + (2 * a - 5 * b + 4 * c - d) * u**2 + (3 * b - a - 3 * c + d) * u**3))
    return np.array(out)


def lock(points, wide, thick, steps=8, seg=6, root=0.55, belly=0.4, knots=0, blunt=2.4, centre=MIDDLE):
    """One thick lock of hair through `points`: flat underneath, round on top, coming to a tip.

    With `knots`, a braid: as thick as it is wide, pinched that many times.
    """
    way_ = smooth(points, steps)
    along = np.gradient(way_, axis=0)
    along /= np.linalg.norm(along, axis=1, keepdims=True)
    co = []
    for k, (p, d) in enumerate(zip(way_, along)):
        t = k / (steps - 1)
        up = p - centre
        up = up - d * (up @ d)
        up /= np.linalg.norm(up)
        side = np.cross(d, up)
        size = root + (1 - root) * smoothstep(0, belly, t)
        size *= np.sqrt(max(0.0, 1 - max(0, (t - belly) / (1 - belly)) ** blunt))
        if blunt > 3:
            size = max(size, 0.38)
        if knots:
            size = (0.72 + 0.28 * abs(np.sin(np.pi * knots * t))) * (1 - 0.5 * smoothstep(0.85, 1, t))
        for a in 2 * np.pi * np.arange(seg) / seg:
            y = np.sin(a)
            co.append(p + side * np.cos(a) * wide * size + up * y * thick * size * (1 if y > 0 or knots else 0.45))
    n = len(co)
    co += [way_[0], way_[-1]]
    q = [[j * seg + i, j * seg + (i + 1) % seg, (j + 1) * seg + (i + 1) % seg, (j + 1) * seg + i] for j in range(steps - 1) for i in range(seg)]
    q += [[n, (i + 1) % seg, i] for i in range(seg)] + [[n + 1, n - seg + i, n - seg + (i + 1) % seg] for i in range(seg)]
    return outward(baked(make_object(co, q, "lock")))


def outward(part):
    """Turned the right way out."""
    co, no, tri = part
    a, b, c = co[tri[:, 0]], co[tri[:, 1]], co[tri[:, 2]]
    if np.einsum("ij,ij->", np.cross(b - a, c - a), a - co.mean(0)) < 0:
        no, tri = -no, tri[:, ::-1]
    return co, no, tri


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
    """The peak of the cap: a curved half moon from its front edge."""
    n, m = 21, 6
    turns = np.linspace(-62, 62, n)
    rim = np.array([[np.interp(np.radians(t), skull.turn, skull.edge[:, k]) for k in range(3)] for t in turns])
    co, q = [], []
    for side in (1, -1):
        for j in range(m):
            out = j / (m - 1)
            for p, t in zip(rim, turns / 62):
                reach = np.sqrt(max(0, 1 - t * t))
                x = p[0] * (1 + 0.06 * reach * out)
                y = p[1] - 0.074 * reach * out
                # Flat along its length, bent down at both sides.
                z = p[2] + 0.004 - 0.017 * reach * out - 0.007 * t * t * min(1, 2 * out) * reach
                co.append((x, y, z + side * 0.0035 * (1 - out**6)))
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


def mirrored(part):
    co, no, tri = part
    return co * [-1, 1, 1], no * [-1, 1, 1], tri[:, ::-1]


def lane(side, front):
    """A direction by degrees: `side` to the left of the middle line, `front` forward from straight up."""
    a, b = np.radians(side), np.radians(front)
    return np.array([np.sin(a), -np.cos(a) * np.sin(b), np.cos(a) * np.cos(b)])


def around(turn, fall):
    return way(np.radians(turn), np.radians(fall))


STEPS = [-0.004, 0.0, 0.003, 0.009, 0.018]
top = lambda p: smoothstep(1.68, 1.79, p[2])


class Barber:
    """Every style, on one skull."""

    def __init__(self, skin):
        self.skin = skin
        self.skull = Skull(skin)
        self.dice = np.random.default_rng(4)

    def layer(self, height, rise=0.0, line=HAIRLINE, rows=5):
        return self.skull.dome(line, rolled(lambda e, p, d: height + rise * top(p), 0.016), STEPS, rows)

    def lay(self, stations, wide, thick, **more):
        """A lock along directions with a lift each, then through any plain points."""
        points = [self.skull.on(s[0], s[1]) if len(s) == 2 else np.array(s) for s in stations]
        return lock(points, wide, thick, **more)

    def jitter(self, by):
        return self.dice.uniform(-by, by)

    def buzz(self):
        return self.layer(0.0035, 0.002, rows=10)

    def crop(self):
        """Short sides, and a rough top combed forward."""
        parts = [self.layer(0.004, 0.009)]
        for front in (-74, -50, -26, -2, 20):
            for n, side in enumerate(np.linspace(-36, 36, 7)):
                s, f = side + self.jitter(3), front + self.jitter(5) - 10 * (n % 2)
                turn = self.jitter(6) + 7
                far = min(48, 66 - f - 6 * (n % 2)) - abs(side) * 0.12
                parts.append(self.lay([(lane(s, f), 0.004), (lane(s + turn / 2, f + far * 0.5), 0.017), (lane(s + turn, f + far), 0.009)], 0.0165, 0.008, steps=7, root=0.8, belly=0.3, blunt=1.8))
        return join(*parts)

    def part(self):
        """Parted on one side and swept over."""
        parts = [self.layer(0.005, 0.004)]
        for n, f in enumerate(np.linspace(-62, 50, 9)):
            up = 0.012 + 0.012 * smoothstep(-10, 50, f)
            f1 = f + 4
            parts.append(self.lay([(lane(-31, f), 0.002), (lane(-12, f1 + 5), up + 0.006), (lane(20, f1 + 8), up), (lane(50, f1 + 2), 0.012), (lane(70 + self.jitter(4), f1 - 12), 0.003)], 0.0175, 0.011, steps=9, belly=0.5))
        for f in np.linspace(-50, 44, 6):
            parts.append(self.lay([(lane(-32, f), 0.003), (lane(-48, f - 3), 0.011), (lane(-68, f - 12), 0.003)], 0.016, 0.007, steps=6))
        return join(*parts)

    def curls(self):
        parts = [self.layer(0.008, 0.01)]
        n = 84
        for i in range(n):
            z = 1 - 1.2 * (i + 0.5) / n
            d = way(np.pi * (1 + 5**0.5) * i, np.arccos(z))
            p = self.skull.on(d, 0.01 + 0.009 * max(z, 0) + self.jitter(0.003))
            edge = np.interp(abs(np.arctan2(d[0], -d[1])), ANGLES, HAIRLINE)
            if p[2] < edge + 0.006:
                continue
            r = 0.0175 + self.jitter(0.0035)
            parts.append(blob(p, (r, r, r * 0.9), self.jitter(0.6), 9, 5))
        return join(*parts)

    def afro(self):
        """One big round shape with a soft, bumpy surface."""
        n = 95
        tops = way(np.pi * (1 + 5**0.5) * (np.arange(n) + 0.5), np.arccos(1 - 2 * (np.arange(n) + 0.5) / n))
        middle = np.array([0, -0.004, 1.716])

        def lift(e, p, d):
            # How far along `d` the ball of hair reaches.
            m = p - middle
            b = m @ d
            out = -b + np.sqrt(max(0, b * b - m @ m + 0.13**2))
            near = np.arccos(np.clip(tops @ d, -1, 1)).min()
            return out + 0.017 * np.sqrt(max(0, 1 - (near / 0.23) ** 2))

        ball = rolled(lift, 0.055)
        return self.skull.dome(HAIRLINE, lambda e, p, d: max(ball(e, p, d), min(0.005, e * 3)), [-0.004, 0.0, 0.0015, 0.006, 0.014], 18)

    def falling(self, first, end, neck, tuck):
        """Hair from a middle parting that hangs once it is past the head: long locks, and shorter ones laid over the gaps.

        `neck` and `tuck` are how far in it comes halfway down and at the tips.
        """
        parts = [self.layer(0.005, 0.005)]
        n = 9
        for over in (0, 1):
            for k in range(n - over):
                t = (k + over / 2) / (n - 1)
                f, turn = 58 - 130 * t, first + (178 - first) * t
                up = 0.006 * over
                b = around(turn, 82)
                low = self.skull.on(b, 0.017 + up)
                # Longest at the back, and cut in layers.
                z = end - 0.022 * smoothstep(0.2, 1, t) + 0.034 * over + self.jitter(0.008)
                a = lane(0, f)
                mid = [a * (1 - s) + b * s for s in (0.33, 0.68)]
                drift = self.jitter(0.007)
                points = [(lane(3, f), 0.008 + up), (mid[0], 0.013 + up), (mid[1], 0.016 + up), tuple(low)]
                points += [(low[0] * neck + drift, low[1] * neck, low[2] * 0.45 + z * 0.55), (low[0] * tuck - drift, low[1] * tuck, z)]
                one = self.lay(points, 0.0205 - 0.003 * over + self.jitter(0.002), 0.0095, steps=11, belly=0.35, root=0.7, blunt=4)
                parts += [one, mirrored(one)]
        return join(*parts)

    def bob(self):
        return self.falling(58, 1.586, 0.99, 0.8)

    def long(self):
        return self.falling(60, 1.515, 0.88, 0.9)

    def combed(self, to):
        """Everything drawn back to one place."""
        parts = [self.layer(0.0045, 0.002)]
        for turn in np.arange(9, 180, 19):
            edge = np.interp(np.radians(turn), ANGLES, HAIRLINE)
            fall = next(f for f in range(20, 134) if self.skull.on(around(turn, f))[2] < edge + 0.004 or f > 128)
            a, b = around(turn, fall), np.asarray(to, float)
            mid = [a * (1 - t) + b * t for t in (0.3, 0.7)]
            one = self.lay([(a, 0.0005), (mid[0], 0.007), (mid[1], 0.008), (b, 0.004)], 0.0165, 0.0055, steps=7, root=0.7)
            parts += [one, mirrored(one)]
        return parts

    def bun(self):
        to = lane(0, -38)
        parts = self.combed(to)
        c = self.skull.on(to, 0.026)
        parts.append(blob(c, (0.03, 0.03, 0.027), 0.6, 12, 7))
        up = to / np.linalg.norm(to)
        u = np.array([1.0, 0, 0])
        v = np.cross(up, u)
        for k in range(5):
            a = 2 * np.pi * k / 5
            ring = [c + (u * np.cos(a + s) + v * np.sin(a + s)) * r + up * h for s, r, h in ((0, 0.031, -0.012), (0.8, 0.031, 0.0), (1.6, 0.024, 0.015), (2.4, 0.01, 0.026))]
            parts.append(lock(ring, 0.0125, 0.011, steps=7, centre=c - up * 0.01))
        return join(*parts)

    def tail(self):
        to = lane(0, -52)
        parts = self.combed(to)
        c = self.skull.on(to, 0.012)
        parts.append(blob(c, (0.016, 0.016, 0.016), 0.0, 10, 6))
        for x, y, z in ((0, 0.012, 0), (0.014, 0.004, 0.012), (-0.014, 0.004, 0.006), (0.008, -0.006, 0.022), (-0.008, -0.006, 0.026)):
            parts.append(lock([c, c + [x * 0.8, 0.03 + y, 0.004], c + [x * 1.3, 0.045 + y, -0.05], c + [x * 1.2, 0.036 + y, -0.11], c + [x * 0.3, 0.024 + y * 0.5, -0.175 + z]], 0.0165, 0.014, steps=9, centre=c + [0, -0.03, -0.08]))
        return join(*parts)

    def braids(self):
        """Rows from the forehead to the nape."""
        parts = [self.layer(0.0045, 0.002, rows=10)]
        for side in (0, 16, 32, 48, 63):
            first = 57 - side * 0.2
            line = [(lane(side * (1 - 0.25 * smoothstep(-40, -110, f)), f), 0.0065) for f in np.linspace(first, -108, 7)]
            p = self.skull.on(line[-1][0], 0.006)
            line += [tuple(p + [0, 0.004, -0.022]), tuple(p + [0, 0.004, -0.048])]
            one = self.lay(line, 0.0095, 0.0085, steps=33, seg=5, knots=11)
            parts += [one] if side == 0 else [one, mirrored(one)]
        return join(*parts)

    def under(self):
        """What shows below a hat."""
        return self.skull.dome(HAIRLINE, rolled(lambda e, p, d: 0.005, 0.014), STEPS, 5)

    def cap(self):
        crown = self.skull.dome(CAP, rolled(lambda e, p, d: 0.008 + 0.008 * top(p)), STEPS)
        return self.under(), join(crown, visor(self.skull), blob(self.skull.on((0, 0, 1), 0.017), (0.006, 0.006, 0.003), 0, 8, 4))

    def beanie(self):
        fold = lambda e, p, d: 0.009 + 0.008 * (1 - smoothstep(0.034, 0.038, e)) + 0.02 * smoothstep(1.74, 1.8, p[2])
        return self.under(), self.skull.dome(BEANIE, rolled(fold), [-0.003, 0.0, 0.004, 0.012, 0.032, 0.036, 0.041, 0.05])

    def scarf(self):
        """A headscarf: a hood round the face, and a fold round the neck."""
        rows, cols = 13, 44
        centre = np.array([0, -0.03, 1.665])
        # From the middle of the face: how far round the opening is at the top, side and chin.
        turn = np.linspace(0, 2 * np.pi, cols, endpoint=False)
        opening = np.radians(np.interp(np.abs(np.degrees(turn) - 180), [0, 40, 75, 100, 140, 180], [36, 40, 52, 53, 47, 46]))
        at = np.zeros((cols, rows, 3))
        for i, a in enumerate(turn):
            for k, t in enumerate(np.linspace(0, 1, rows)):
                b = opening[i] + (np.pi - opening[i]) * t
                # `a` starts under the chin and goes round over the top.
                d = np.array([np.sin(b) * np.sin(a), -np.cos(b), -np.sin(b) * np.cos(a)])
                hit = self.skin.bvh.ray_cast((centre + d * 0.4).tolist(), (-d).tolist())[0]
                far = np.linalg.norm(np.array(hit) - centre) if hit else 0.12
                # Below the jaw it leaves the neck and shoulders to the fold.
                most = 0.136 - 0.036 * smoothstep(-0.1, 0.5, d[1])
                far -= max(0, far - most) * smoothstep(-0.1, -0.35, d[2])
                at[i, k] = d * far
        for _ in range(3):
            at = (np.roll(at, 1, 0) + 2 * at + np.roll(at, -1, 0)) / 4
        size = np.linalg.norm(at, axis=2)
        way_ = at / size[..., None]
        round_ = size.copy()
        for _ in range(8):
            round_[:, 1:-1] = np.maximum(size[:, 1:-1], (round_[:, :-2] + round_[:, 2:] + np.roll(round_, 1, 0)[:, 1:-1] + np.roll(round_, -1, 0)[:, 1:-1]) / 4)
        fold = 0.0022 * np.sin(np.arange(rows) * 1.9)[None] * np.abs(np.sin(turn))[:, None]
        # Room for the ears, which are thinner than the grid is fine.
        ear = np.array([1, 0.12, 0.02]) / np.linalg.norm([1, 0.12, 0.02])
        size = round_ + 0.009 + fold + 0.013 * np.exp(-((np.arccos(np.clip(np.abs(way_ * [1, 0, 0]).sum(2) * ear[0] + way_[..., 1] * ear[1] + way_[..., 2] * ear[2], -1, 1)) / 0.35) ** 2))
        size[:, 0] = np.linalg.norm(at[:, 0], axis=1) - 0.003
        size[:, -1] = size[:, -1].mean()
        lip = size[:, :1] + 0.011
        way_ = np.concatenate([way_[:, :1], way_[:, :1], way_[:, 1:]], 1)
        size = np.concatenate([size[:, :1], lip, size[:, 1:]], 1)
        co = centre + way_ * size[..., None]
        m = rows + 1
        q = [[i * m + k, ((i + 1) % cols) * m + k, ((i + 1) % cols) * m + k + 1, i * m + k + 1] for i in range(cols) for k in range(m - 1)]
        hood = outward(baked(make_object(co.reshape(-1, 3), q, "hood")))
        # Round the neck, wider at the bottom, with two soft folds.
        rows = [(1.600, 0.050), (1.592, 0.066), (1.575, 0.075), (1.560, 0.0755), (1.546, 0.083), (1.530, 0.0855), (1.514, 0.092), (1.502, 0.088), (1.492, 0.06)]
        co = [(np.sin(a) * r, 0.002 - np.cos(a) * r * 1.0 - 0.02 * (z - 1.5) / 0.1, z - 0.02 * np.cos(a) * (1.6 - z) / 0.1 + 0.004 * np.sin(a)) for z, r in rows for a in turn]
        q = [[j * cols + i, j * cols + (i + 1) % cols, (j + 1) * cols + (i + 1) % cols, (j + 1) * cols + i] for j in range(len(rows) - 1) for i in range(cols)]
        wrap = outward(baked(make_object(co, q, "wrap")))
        return None, join(hood, wrap)


STYLES = ["crop", "bun", "cap", "curls", "tail", "beanie", "part", "bob", "afro", "braids", "long", "buzz", "scarf"]


def grow(skin):
    """Vertices, normals, triangles, and how many of those last ones are a hat."""
    barber = Barber(skin)
    out = {}
    for name in STYLES:
        made = getattr(barber, name)()
        hair, hat = made if len(made) == 2 else (made, None)
        out[name] = (*join(*[p for p in (hair, hat) if p]), len(hat[2]) if hat else 0)
    return out
