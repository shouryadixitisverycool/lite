"""Flat maps of the body that muscle borders are drawn on.

A "view" chart is what you see from one direction. A "wrap" chart is a limb
unrolled: across is the angle around the bone in degrees, down is the distance
along it. The left side of the body is x > 0 and the body faces -y.
"""

import numpy as np

norm = lambda v: v / np.linalg.norm(v, axis=-1, keepdims=True)


class View:
    """Seen from `az` degrees round to the body's left and `el` degrees up. Metres."""

    def __init__(self, az, el=0.0):
        a, e = np.radians([az, el])
        self.toward = np.array([np.sin(a) * np.cos(e), -np.cos(a) * np.cos(e), np.sin(e)])
        self.right = np.array([np.cos(a), np.sin(a), 0.0])
        self.up = np.cross(self.toward, self.right)

    def flat(self, p):
        return np.stack([p @ self.right, p @ self.up], -1)

    def rays(self, u, v):
        o = u[:, None] * self.right + v[:, None] * self.up + self.toward * 2
        return o, np.broadcast_to(-self.toward, o.shape)


class Wrap:
    """Unrolled around the line a-b. Angle 0 faces the front, 90 the body's left."""

    def __init__(self, a, b, girth):
        self.a = np.array(a, float)
        self.axis = norm(np.array(b, float) - self.a)
        front = np.array([0, -1.0, 0])
        self.front = norm(front - self.axis * (front @ self.axis))
        left = np.cross(self.axis, self.front)
        self.left = left if left[0] > 0 else -left
        self.girth = girth  # metres per degree, so distances mean the same both ways

    def flat(self, p, middle=0.0):
        d = p - self.a
        angle = np.degrees(np.arctan2(d @ self.left, d @ self.front))
        # Cut the unrolled limb open on the side away from `middle`.
        angle = (angle - middle + 180) % 360 - 180 + middle
        return np.stack([angle * self.girth, -(d @ self.axis)], -1)

    def rays(self, u, v):
        a = np.radians(u / self.girth)
        way = np.cos(a)[:, None] * self.front + np.sin(a)[:, None] * self.left
        return self.a - v[:, None] * self.axis + way * 0.35, -way


def spline(points, steps=8):
    """A closed smooth curve through the points."""
    p = np.array(points, float)
    a, b, c, d = np.roll(p, 1, 0), p, np.roll(p, -1, 0), np.roll(p, -2, 0)
    t = np.arange(steps)[:, None, None] / steps
    # Centripetal enough for hand-drawn points: a gentle Catmull-Rom.
    k = 0.42
    m0, m1 = (c - a) * k, (d - b) * k
    q = (2 * t**3 - 3 * t**2 + 1) * b + (t**3 - 2 * t**2 + t) * m0 + (3 * t**2 - 2 * t**3) * c + (t**3 - t**2) * m1
    return q.transpose(1, 0, 2).reshape(-1, 2)


def inside(points, loop):
    """Distance to the loop, positive inside."""
    a, b = loop, np.roll(loop, -1, 0)
    ab = b - a
    best = np.full(len(points), np.inf)
    odd = np.zeros(len(points), bool)
    for p0, d, p1 in zip(a, ab, b):
        ap = points - p0
        t = np.clip(ap @ d / max(d @ d, 1e-12), 0, 1)
        best = np.minimum(best, np.linalg.norm(ap - t[:, None] * d, axis=1))
        cross = (p0[1] > points[:, 1]) != (p1[1] > points[:, 1])
        if d[1] != 0:
            odd ^= cross & (points[:, 0] < d[0] * (points[:, 1] - p0[1]) / d[1] + p0[0])
    return np.where(odd, best, -best)
