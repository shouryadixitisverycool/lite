"""Step 1: a body halfway between the two sources, with bones and weights, and the way from it to each.

Muscles, cloth and weights are worked out once, on the halfway body. The male
and the female figure are that body with every point moved, so they share all
of it. From the jaw up nothing moves, so one head fits both.

Blender axes: z up, the body faces -y, its left is +x. Metres, 1.80 m tall.
"""

import heapq

import bpy
import numpy as np
from mathutils import Matrix, Vector, kdtree
from mathutils.bvhtree import BVHTree

SOURCES = ("GEO-body_male_realistic", "GEO-body_female_realistic")

# Joints of the left side in the source's own pose, read off the mesh.
J = {
    "pelvis": (0, 0.0, 0.95),
    "spine": (0, 0.005, 1.06),
    "chest": (0, 0.01, 1.20),
    "neck": (0, 0.02, 1.475),
    "head": (0, 0.0, 1.575),
    "crown": (0, -0.02, 1.8),
    "clav": (0.03, -0.005, 1.44),
    "shoulder": (0.176, 0.012, 1.425),
    "elbow": (0.283, 0.022, 1.165),
    "wrist": (0.385, -0.045, 0.95),
    "hip": (0.1, 0.0, 0.93),
    "knee": (0.132, 0.0, 0.51),
    "ankle": (0.162, 0.035, 0.09),
    "ball": (0.187, -0.09, 0.022),
    "toe": (0.2, -0.165, 0.015),
}
# Knuckle, middle joint, last joint, tip.
FINGERS = {
    "f1": [(0.426, -0.119, 0.866), (0.4455, -0.1495, 0.827), (0.445, -0.16, 0.807), (0.442, -0.1685, 0.797)],
    "f2": [(0.432, -0.098, 0.856), (0.4575, -0.1235, 0.808), (0.458, -0.133, 0.785), (0.4554, -0.137, 0.7687)],
    "f3": [(0.431, -0.076, 0.851), (0.4548, -0.0915, 0.806), (0.453, -0.1, 0.78), (0.4487, -0.105, 0.765)],
    "f4": [(0.426, -0.057, 0.849), (0.4448, -0.0515, 0.806), (0.4462, -0.052, 0.789), (0.446, -0.055, 0.7756)],
}
THUMB = [(0.394, -0.09, 0.91), (0.3875, -0.138, 0.8955), (0.3905, -0.158, 0.876), (0.392, -0.173, 0.862)]


# Blender's heat weights give up on finger-sized bones, so bind a giant.
BIG = 10


FIGURES = ("male", "female")


def load_source(blend):
    with bpy.data.libraries.load(blend) as (_, into):
        into.objects = list(SOURCES)
    out = []
    for name in SOURCES:
        me = bpy.data.objects[name].data
        co = np.zeros(len(me.vertices) * 3)
        me.vertices.foreach_get("co", co)
        co = co.reshape(-1, 3)
        co[:, 2] -= co[:, 2].min()
        out.append(co)
    faces = [list(p.vertices) for p in bpy.data.objects[SOURCES[0]].data.polygons]
    return out[0], out[1], faces


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


class Net:
    """The mesh as a graph."""

    def __init__(self, faces, n):
        self.n = n
        self.near = [set() for _ in range(n)]
        for f in faces:
            for a, b in zip(f, f[1:] + f[:1]):
                self.near[a].add(b)
                self.near[b].add(a)

    def with_pockets(self, sel):
        """Adds whatever `sel` cuts off from the rest: eye sockets, the mouth, nostrils."""
        sel = sel.copy()
        seen = sel.copy()
        parts = []
        for s in range(self.n):
            if seen[s]:
                continue
            part = [s]
            seen[s] = True
            for v in part:
                for w in self.near[v]:
                    if not seen[w]:
                        seen[w] = True
                        part.append(w)
            parts.append(part)
        for part in sorted(parts, key=len)[:-1]:
            sel[part] = True
        return sel

    def fair(self, co, sel):
        """Moves `sel` onto the smoothest skin that still meets what is around it."""
        free = np.where(sel)[0]
        keep = set(free.tolist())
        rim = set(keep)
        for _ in range(2):
            rim |= {w for v in rim for w in self.near[v]}
        all_ = sorted(rim)
        at = {v: i for i, v in enumerate(all_)}
        lap = np.zeros((len(all_), len(all_)))
        for v in all_:
            near = [at[w] for w in self.near[v] if w in at]
            lap[at[v], at[v]] = -1
            lap[at[v], near] = 1 / len(near)
        rows = (lap @ lap)[[at[v] for v in free]]
        fi = [at[v] for v in free]
        fixed = [at[v] for v in all_ if v not in keep]
        out = co.copy()
        out[free] = np.linalg.solve(rows[:, fi], -rows[:, fixed] @ co[[all_[i] for i in fixed]])
        return out

    def relax(self, co, times, amount):
        """Plain smoothing. `amount` is 0..1 per vertex."""
        idx = [np.fromiter(s, int) for s in self.near]
        deg = np.array([len(s) for s in idx])
        flat = np.concatenate(idx)
        own = np.repeat(np.arange(self.n), deg)
        for _ in range(times):
            mean = np.zeros_like(co)
            np.add.at(mean, own, co[flat])
            co = co + (mean / deg[:, None] - co) * amount[:, None]
        return co


def neutral(male, female, faces):
    """Half and half, with a flatter chest, the same left and right, and a plain face."""
    net = Net(faces, len(male))
    half = (male + female) / 2
    scale = 1.8 / half[:, 2].max()
    half = half * scale
    # Where the two differ most, lean to the plainer of the two.
    x, y, z = half.T
    chest = smoothstep(1.02, 1.16, z) * (1 - smoothstep(1.34, 1.44, z)) * (1 - smoothstep(0.17, 0.2, np.abs(x)))
    mix = 0.5 + 0.3 * chest - 0.2 * smoothstep(1.42, 1.52, z)
    co = (male * mix[:, None] + female * (1 - mix[:, None])) * scale
    co[:, 2] -= co[:, 2].min()
    co *= 1.8 / co[:, 2].max()

    # Narrower ribs, so raised arms don't show a wedge.
    ax, z = np.abs(co[:, 0]), co[:, 2]
    ribs = smoothstep(1.1, 1.22, z) * (1 - smoothstep(1.3, 1.42, z)) * smoothstep(0.06, 0.14, ax) * (1 - smoothstep(0.165, 0.195, ax))
    co[:, 0] -= np.sign(co[:, 0]) * 0.011 * ribs

    tree = kdtree.KDTree(len(co))
    for i, p in enumerate(co):
        tree.insert(p, i)
    tree.balance()
    twin = np.array([tree.find((-p[0], p[1], p[2]))[1] for p in co])
    co = (co + co[twin] * [-1, 1, 1]) / 2
    ways = [toward(net, co, body * 1.8 / body[:, 2].max(), twin) for body in (male, female)]

    ax, y, z = np.abs(co[:, 0]), co[:, 1], co[:, 2]
    eyes = (np.abs(ax - 0.034) < 0.027) & (np.abs(z - 1.681) < 0.017) & (y < -0.055)
    mouth = (ax < 0.034) & (np.abs(z - 1.604) < 0.02) & (y < -0.05)
    nose = (ax < 0.021) & (z > 1.632) & (z < 1.646) & (y < -0.09)
    folded = np.zeros(len(co), bool)
    for area in (eyes, mouth, nose):
        all_ = net.with_pockets(area)
        co = net.fair(co, all_)
        if area is not nose:
            folded |= all_
    # The insides of the mouth and eyes are now crammed into a few millimetres.
    size = np.array([np.linalg.norm(co[list(n)] - co[i], axis=1).mean() if folded[i] else 1 for i, n in enumerate(net.near)])
    crammed = folded & (size < 0.0032)
    crammed |= crammed[twin]
    ear = smoothstep(0.066, 0.074, ax) * (z > 1.6)
    front = smoothstep(0.02, 0.05, -y)
    bust = front * smoothstep(1.13, 1.2, z) * (1 - smoothstep(1.32, 1.38, z)) * (ax < 0.17)
    groin = (1 - smoothstep(0.03, 0.08, ax)) * (np.abs(z - 0.87) < 0.07)
    co = net.relax(co, 12, np.maximum(bust * 0.7, groin * 0.45))
    co = net.relax(co, 4, ear * 0.5)
    # Trained rather than slack: push the forms the source already has a little further.
    soft = net.relax(co, 40, np.full(len(co), 0.5))
    form = smoothstep(0.12, 0.2, z) * (1 - smoothstep(1.46, 1.52, z))
    form *= 1 - smoothstep(0.3, 0.36, ax)
    form *= 1 - 0.8 * bust - 0.9 * groin
    return co + (co - soft) * (0.35 * form)[:, None], crammed, twin, ways


def toward(net, co, body, twin):
    """How far each point of the halfway body is from one of the sources."""
    body = (body + body[twin] * [-1, 1, 1]) / 2
    way = body - co
    ax, y, z = np.abs(co[:, 0]), co[:, 1], co[:, 2]
    # Under a shirt only the large shape shows.
    trunk = smoothstep(0.8, 0.86, z) * (1 - smoothstep(1.36, 1.44, z)) * (1 - smoothstep(0.17, 0.2, ax))
    way = net.relax(way, 14, trunk * 0.7)
    # Soles stay on the floor, and the head is the same for both.
    way[:, 2] *= smoothstep(0.08, 0.2, z)
    return way * (1 - smoothstep(1.47, 1.56, z))[:, None]


def moved(joints, co, way):
    """The joints of a figure. The middle ones stay, so every pose means the same on both."""
    out = {}

    def at(p):
        p = np.array(p, float)
        far = np.linalg.norm(co - p, axis=1)
        k = np.exp(-((far / max(0.012, np.sort(far)[40])) ** 2))
        return tuple(p + (way * k[:, None]).sum(0) / k.sum())

    for name, p in joints.items():
        if isinstance(p, list):
            out[name] = [at(q) for q in p]
        else:
            out[name] = p if p[0] == 0 else at(p)
    out["ankle"] = (*out["ankle"][:2], joints["ankle"][2])
    return out


def armature():
    data = bpy.data.armatures.new("rig")
    rig = bpy.data.objects.new("rig", data)
    bpy.context.scene.collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")

    def bone(name, head, tail, parent=None):
        b = data.edit_bones.new(name)
        b.head, b.tail = Vector(head) * BIG, Vector(tail) * BIG
        if parent:
            b.parent = data.edit_bones[parent]

    bone("pelvis", J["pelvis"], J["spine"])
    bone("spine", J["spine"], J["chest"], "pelvis")
    bone("chest", J["chest"], J["neck"], "spine")
    bone("neck", J["neck"], J["head"], "chest")
    bone("head", J["head"], J["crown"], "neck")
    for s, k in ((1, "L"), (-1, "R")):
        side = lambda p: (p[0] * s, p[1], p[2])
        chain = [("clav", "clav", "shoulder", "chest"), ("arm", "shoulder", "elbow", "clavL"), ("fore", "elbow", "wrist", "armL"),
                 ("thigh", "hip", "knee", "pelvis"), ("shin", "knee", "ankle", "thighL"), ("foot", "ankle", "ball", "shinL"), ("toe", "ball", "toe", "footL")]
        for name, a, b, parent in chain:
            bone(name + k, side(J[a]), side(J[b]), parent[:-1] + k if parent.endswith("L") else parent)
        palm = np.mean([f[0] for f in FINGERS.values()], axis=0)
        bone("hand" + k, side(J["wrist"]), side(palm), "fore" + k)
        for name, pts in [*FINGERS.items(), ("th", THUMB)]:
            for i in range(3):
                bone(f"{name}{i}{k}", side(pts[i]), side(pts[i + 1]), f"{name}{i - 1}{k}" if i else "hand" + k)
    bpy.ops.object.mode_set(mode="OBJECT")
    return rig


def bind(co, faces, twin):
    """Weights by heat from the bones, the same left and right."""
    me = bpy.data.meshes.new("body")
    me.from_pydata((co * BIG).tolist(), [], faces)
    body = bpy.data.objects.new("body", me)
    bpy.context.scene.collection.objects.link(body)
    rig = armature()
    bpy.ops.object.select_all(action="DESELECT")
    body.select_set(True)
    rig.select_set(True)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.parent_set(type="ARMATURE_AUTO")
    names = [g.name for g in body.vertex_groups]
    w = np.zeros((len(co), len(names)))
    for v in me.vertices:
        for g in v.groups:
            w[v.index, g.group] = g.weight
    swap = [names.index(n[:-1] + {"L": "R", "R": "L"}[n[-1]]) if n[-1] in "LR" else i for i, n in enumerate(names)]
    w = (w + w[twin][:, swap]) / 2
    bare = w.sum(1) < 1e-6
    assert not bare.any(), f"{bare.sum()} vertices without a bone"
    return names, w / w.sum(1, keepdims=True)


def close_fingers(co, names, w, ways):
    """The source spreads its fingers. Bring them most of the way together."""
    out = co.copy()
    aim = np.array(FINGERS["f2"][2]) - np.array(FINGERS["f2"][0])
    spread = dict(FINGERS)  # the left pass moves FINGERS, and the right starts from the same place
    for s, k in ((1, "L"), (-1, "R")):
        for name, pts in spread.items():
            root = Vector((pts[0][0] * s, pts[0][1], pts[0][2]))
            now = Vector(((pts[2][0] - pts[0][0]) * s, pts[2][1] - pts[0][1], pts[2][2] - pts[0][2])).normalized()
            to = Vector((aim[0] * s, aim[1], aim[2])).normalized()
            turn = np.array(now.rotation_difference(now.lerp(to, 0.62).normalized()).to_matrix())
            own = w[:, [names.index(f"{name}{i}{k}") for i in range(3)]].sum(1)[:, None]
            out += ((co - np.array(root)) @ turn.T + np.array(root) - co) * own
            for way in ways:
                way += (way @ turn.T - way) * own
            if s == 1:
                FINGERS[name] = [tuple(turn @ (np.array(p) - np.array(root)) + np.array(root)) for p in pts]
    return out


def without(co, faces, w, gone):
    """Takes out some vertices and grows plain skin over the holes."""
    left = [f for f in faces if not any(gone[v] for v in f)]
    after = {}
    have = {(a, b) for f in left for a, b in zip(f, f[1:] + f[:1])}
    for a, b in have:
        if (b, a) not in have:
            after[b] = a
    co, w = list(co), list(w)
    grown = set()
    while after:
        start, v = next(iter(after.items()))
        ring = [start]
        del after[start]
        while v != start:
            ring.append(v)
            v = after.pop(v)
        # Smaller and smaller rings, then one point.
        middle, mean = np.mean([co[v] for v in ring], 0), np.mean([w[v] for v in ring], 0)
        n = len(ring)
        outer = ring
        for k in (0.75, 0.5, 0.25):
            inner = list(range(len(co), len(co) + n))
            for v in ring:
                co.append(middle + (co[v] - middle) * k)
                w.append(mean)
            left += [[outer[i], outer[(i + 1) % n], inner[(i + 1) % n], inner[i]] for i in range(n)]
            grown.update(inner)
            outer = inner
        left += [[outer[i], outer[(i + 1) % n], len(co)] for i in range(n)]
        grown.add(len(co))
        co.append(middle)
        w.append(mean)
    used = np.unique(np.concatenate([np.array(f) for f in left]))
    at = np.full(len(co), -1)
    at[used] = np.arange(len(used))
    co, w = np.array(co)[used], np.array(w)[used]
    left = [[int(at[v]) for v in f] for f in left]
    net = Net(left, len(co))
    sel = {int(at[v]) for v in grown}
    for _ in range(3):
        sel |= {q for v in sel for q in net.near[v]}
    mask = np.zeros(len(co), bool)
    mask[list(sel)] = True
    co = net.relax(net.fair(co, mask), 6, mask * 0.5)
    # Soft sockets instead of creases.
    brow = np.linalg.norm((co - [0, -0.09, 1.683]) * [0.75, 0.5, 1.6], axis=1)
    brow = (1 - smoothstep(0.028, 0.048, brow)) * (np.abs(co[:, 0]) > 0.012)
    co = net.relax(co, 10, brow * 0.6)
    return plain_face(co, left, net), left, w


def plain_face(co, faces, net):
    """A face like a good shop dummy's: a brow, a nose and a chin, no lips or lids."""
    ax, y, z = np.abs(co[:, 0]), co[:, 1], co[:, 2]
    face = smoothstep(-0.02, -0.05, y) * smoothstep(1.566, 1.584, z) * (1 - smoothstep(1.715, 1.75, z)) * (1 - smoothstep(0.044, 0.062, ax))
    co = net.relax(co, 24, face * 0.6)
    # What is left of lips, lids and nostrils lies in folds. Spread it flat like a net held at its rim.
    ax, y, z = np.abs(co[:, 0]), co[:, 1], co[:, 2]
    inner = np.where((ax < 0.052) & (z > 1.586) & (z < 1.708) & (y < -0.045))[0]
    row = np.full(len(co), -1)
    row[inner] = np.arange(len(inner))
    lhs, rhs = np.eye(len(inner)), np.zeros((len(inner), 3))
    for i, v in enumerate(inner):
        near = net.near[v]
        for w in near:
            if row[w] >= 0:
                lhs[i, row[w]] -= 1 / len(near)
            else:
                rhs[i] += co[w] / len(near)
    flat = np.linalg.solve(lhs, rhs)
    # A rounder chin.
    chin = smoothstep(1.615, 1.59, z) * smoothstep(-0.03, -0.06, y) * smoothstep(1.55, 1.57, z)
    co = net.relax(co, 22, chin * 0.6)
    # How far forward the face is on a grid, without its features, then blurred.
    tree = BVHTree.FromPolygons(co.tolist(), faces)
    gx, gz = np.arange(-0.08, 0.0801, 0.0025), np.arange(1.54, 1.78, 0.0025)
    deep = np.full((len(gx), len(gz)), np.nan)
    for i, u in enumerate(gx):
        for k, v in enumerate(gz):
            hit = tree.ray_cast((u, -0.5, v), (0, 1, 0))[0]
            if hit and hit.y < 0:
                deep[i, k] = hit.y
    U, V = np.meshgrid(gx, gz, indexing="ij")
    A = np.abs(U)
    skip = (A < 0.024) & (V > 1.615) & (V < 1.7) | (A < 0.038) & (np.abs(V - 1.609) < 0.025) | (np.abs(A - 0.033) < 0.02) & (np.abs(V - 1.682) < 0.013)
    # Across the gaps, the smoothest sheet that meets what is around them.
    skip &= ~np.isnan(deep)
    ids = np.full(deep.shape, -1)
    ids[skip] = np.arange(skip.sum())
    stencil = [(0, 0, 20), (1, 0, -8), (-1, 0, -8), (0, 1, -8), (0, -1, -8), (1, 1, 2), (1, -1, 2), (-1, 1, 2), (-1, -1, 2), (2, 0, 1), (-2, 0, 1), (0, 2, 1), (0, -2, 1)]
    lhs, rhs = np.zeros((skip.sum(), skip.sum())), np.zeros(skip.sum())
    for n, (i, k) in enumerate(zip(*np.where(skip))):
        for a, b, c in stencil:
            if ids[i + a, k + b] >= 0:
                lhs[n, ids[i + a, k + b]] += c
            else:
                rhs[n] -= c * deep[i + a, k + b]
    deep[skip] = np.linalg.solve(lhs, rhs)
    keep = ~np.isnan(deep)
    ix, iz = np.where(keep)
    co[inner, 0], co[inner, 2] = flat[:, 0], flat[:, 2]
    face[inner] = 1
    out = co.copy()
    for v in np.where(face > 0)[0]:
        p = co[v]
        # A plane fitted to what is near, so slopes stay slopes.
        d2 = (gx[ix] - p[0]) ** 2 + (gz[iz] - p[2]) ** 2
        k = np.sqrt(np.exp(-d2 / (2 * 0.013**2)))
        m = np.stack([np.ones(len(ix)), gx[ix] - p[0], gz[iz] - p[2]], 1)
        depth = np.linalg.lstsq(m * k[:, None], deep[ix, iz] * k, rcond=None)[0][0]
        out[v, 1] += (depth - p[1]) * face[v]
    out = net.relax(out, 30, face * 0.5)
    ax, y, z = np.abs(out[:, 0]), out[:, 1], out[:, 2]
    # Slimmer beside the mouth, so the outline runs in one curve from cheekbone to chin.
    out[:, 0] *= 1 - 0.035 * np.exp(-(((z - 1.614) / 0.024) ** 2)) * smoothstep(0.03, -0.025, y)
    ax = np.abs(out[:, 0])
    cheek = smoothstep(0.022, 0.04, ax) * smoothstep(1.565, 1.585, z) * smoothstep(1.675, 1.655, z) * smoothstep(-0.05, -0.07, y)
    out = net.relax(out, 60, cheek * 0.5)
    ax, y, z = np.abs(out[:, 0]), out[:, 1], out[:, 2]
    chin = np.exp(-((out[:, 0] / 0.026) ** 2) - ((z - 1.578) / 0.014) ** 2) * smoothstep(-0.05, -0.08, y)
    out[:, 1] -= 0.004 * chin
    under = smoothstep(1.54, 1.552, z) * smoothstep(1.592, 1.578, z) * smoothstep(-0.05, -0.07, y)
    out = net.relax(out, 30, under * 0.5)
    ax, y, z = np.abs(out[:, 0]), out[:, 1], out[:, 2]
    # Soft sockets under a brow, then the nose: a narrow bridge that widens to a round tip.
    ahead = smoothstep(-0.03, -0.06, y)
    eye = np.exp(-(((ax - 0.031) / 0.017) ** 2) - ((z - 1.68) / 0.0105) ** 2)
    out[:, 1] += 0.0042 * eye * ahead
    down = np.clip((1.692 - z) / (1.692 - 1.643), 0, 1)
    ridge = (0.003 + 0.006 * down) * smoothstep(1.632, 1.642, z) * smoothstep(1.704, 1.682, z) * np.exp(-((ax / 0.0085) ** 2))
    tip = 0.0085 * np.exp(-((ax / 0.0095) ** 2) - ((z - 1.6435) / 0.0085) ** 2)
    wing = 0.0035 * np.exp(-(((ax - 0.0105) / 0.0048) ** 2) - ((z - 1.6395) / 0.006) ** 2)
    out[:, 1] -= (ridge + tip + wing) * ahead
    return out


def build(blend):
    male, female, faces = load_source(blend)
    co, crammed, twin, ways = neutral(male, female, faces)
    names, w = bind(co, faces, twin)
    co = close_fingers(co, names, w, ways)
    co, faces, more = without(co, faces, np.hstack([w, *ways]), crammed)
    n = len(names)
    w, ways = more[:, :n], [more[:, n : n + 3], more[:, n + 3 :]]
    joints = {**J, **FINGERS, "th": THUMB}
    figures = {f: {"co": co + way, "joints": moved(joints, co, way)} for f, way in zip(FIGURES, ways)}
    return {"co": co, "faces": faces, "names": names, "w": w, "joints": joints, "figures": figures}
