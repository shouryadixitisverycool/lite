"""Step 1: one neutral body from the two source bodies, with bones and weights.

Blender axes: z up, the body faces -y, its left is +x. Metres, 1.80 m tall.
"""

import heapq

import bpy
import numpy as np
from mathutils import Matrix, Vector, kdtree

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
    mix = 0.58 + 0.27 * chest
    co = (male * mix[:, None] + female * (1 - mix[:, None])) * scale
    co[:, 2] -= co[:, 2].min()
    co *= 1.8 / co[:, 2].max()

    tree = kdtree.KDTree(len(co))
    for i, p in enumerate(co):
        tree.insert(p, i)
    tree.balance()
    twin = np.array([tree.find((-p[0], p[1], p[2]))[1] for p in co])
    co = (co + co[twin] * [-1, 1, 1]) / 2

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
    return co + (co - soft) * (0.35 * form)[:, None], crammed, twin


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


def close_fingers(co, names, w):
    """The source spreads its fingers. Bring them most of the way together."""
    out = co.copy()
    aim = np.array(FINGERS["f2"][2]) - np.array(FINGERS["f2"][0])
    for s, k in ((1, "L"), (-1, "R")):
        for name, pts in FINGERS.items():
            root = Vector((pts[0][0] * s, pts[0][1], pts[0][2]))
            now = Vector(((pts[2][0] - pts[0][0]) * s, pts[2][1] - pts[0][1], pts[2][2] - pts[0][2])).normalized()
            to = Vector((aim[0] * s, aim[1], aim[2])).normalized()
            turn = np.array(now.rotation_difference(now.lerp(to, 0.62).normalized()).to_matrix())
            own = w[:, [names.index(f"{name}{i}{k}") for i in range(3)]].sum(1)[:, None]
            out += ((co - np.array(root)) @ turn.T + np.array(root) - co) * own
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
    return net.relax(co, 10, brow * 0.6), left, w


def build(blend):
    male, female, faces = load_source(blend)
    co, crammed, twin = neutral(male, female, faces)
    names, w = bind(co, faces, twin)
    co = close_fingers(co, names, w)
    co, faces, w = without(co, faces, w, crammed)
    return {"co": co, "faces": faces, "names": names, "w": w, "joints": {**J, **FINGERS, "th": THUMB}}
