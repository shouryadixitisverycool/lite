"""Step 2: from the smooth body to the app's mesh.

Adds clothes and shoes, cuts muscle borders into the triangles, and works on
the left half only. The app mirrors it.
"""

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from mathutils.geometry import convex_hull_2d

import charts
from muscles import AREAS, MUSCLES
from shape import smoothstep

SKIN, SHORTS, TOP, SHOE, SOLE = range(5)
NONE = 17
ARM = ["armL", "foreL", "handL"] + [f"{f}{i}L" for f in ("f1", "f2", "f3", "f4", "th") for i in range(3)]
HEM = 1.0  # where the top meets the shorts


def make_object(co, faces, name="work"):
    me = bpy.data.meshes.new(name)
    me.from_pydata(np.asarray(co).tolist(), [], [list(map(int, f)) for f in faces])
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def baked(ob):
    """Vertices, normals and triangles after modifiers."""
    me = ob.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
    co = np.zeros(len(me.vertices) * 3)
    me.vertices.foreach_get("co", co)
    no = np.zeros(len(me.vertices) * 3)
    me.vertices.foreach_get("normal", no)
    me.calc_loop_triangles()
    tri = np.zeros(len(me.loop_triangles) * 3, int)
    me.loop_triangles.foreach_get("vertices", tri)
    return co.reshape(-1, 3), no.reshape(-1, 3), tri.reshape(-1, 3)


class Skin:
    """The finest version of the body, to read normals and weights from."""

    def __init__(self, body):
        ob = make_object(body["co"], body["faces"])
        for i, name in enumerate(body["names"]):
            g = ob.vertex_groups.new(name=name)
            for v in np.where(body["w"][:, i] > 1e-4)[0]:
                g.add([int(v)], float(body["w"][v, i]), "REPLACE")
        ob.modifiers.new("s", "SUBSURF").levels = 1
        self.co, self.no, self.tri = baked(ob)
        me = ob.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
        self.w = np.zeros((len(self.co), len(body["names"])))
        for v in me.vertices:
            for g in v.groups:
                self.w[v.index, g.group] = g.weight
        self.bvh = BVHTree.FromPolygons(self.co.tolist(), self.tri.tolist())

    def find(self, points):
        """Nearest skin: position, and the three corners around it with their shares."""
        hit = [self.bvh.find_nearest(p) for p in points.tolist()]
        pos = np.array([h[0][:] for h in hit])
        t = self.tri[[h[2] for h in hit]]
        a, b, c = (self.co[t[:, i]] for i in range(3))
        area = lambda x, y: np.linalg.norm(np.cross(x, y), axis=1)
        k = np.stack([area(b - pos, c - pos), area(a - pos, c - pos), area(a - pos, b - pos)], 1)
        return pos, t, k / k.sum(1, keepdims=True)

    def at(self, points):
        """Nearest skin: position, normal, weights."""
        pos, t, k = self.find(points)
        no = (self.no[t] * k[..., None]).sum(1)
        w = (self.w[t] * k[..., None]).sum(1)
        return pos, no / np.linalg.norm(no, axis=1, keepdims=True), w / w.sum(1, keepdims=True)


def on_face(p):
    return p.z > 1.55 and p.z < 1.74 and p.y < -0.045


def even(co, tri, skin, rounds=8):
    """Triangles of one size all over the face, finer at the nose, so paint and shape changes follow it."""
    bm = bmesh.new()
    vs = [bm.verts.new(p) for p in co.tolist()]
    for t in tri.tolist():
        bm.faces.new([vs[i] for i in t])

    def size(p):
        nose = np.exp(-((p.x / 0.02) ** 2) - ((p.z - 1.648) / 0.022) ** 2)
        return 0.0062 - 0.0024 * nose

    inside = lambda e: all(on_face(v.co) for v in e.verts)
    for _ in range(rounds):
        long = [e for e in bm.edges if inside(e) and e.calc_length() > 1.35 * size(e.verts[0].co)]
        bmesh.ops.subdivide_edges(bm, edges=long, cuts=1)
        bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 3])
        used, short = set(), []
        for e in sorted(bm.edges, key=lambda e: e.calc_length()):
            if e.calc_length() > 0.72 * size(e.verts[0].co):
                continue
            near = {w for v in e.verts for f in v.link_faces for w in f.verts}
            seam = [abs(v.co.x) < 0.0015 for v in e.verts]
            if not inside(e) or used & near or any(v.is_boundary for v in e.verts) and not all(seam):
                continue
            used |= near
            short.append(e)
        bmesh.ops.collapse(bm, edges=short)
        faces = [f for f in bm.faces if all(on_face(v.co) for v in f.verts)]
        edges = [e for e in {e for f in faces for e in f.edges} if len(e.link_faces) == 2]
        bmesh.ops.beautify_fill(bm, faces=faces, edges=edges, method="ANGLE")
        move = {}
        for v in bm.verts:
            if on_face(v.co):
                near = [e.other_vert(v).co for e in v.link_edges]
                seam = abs(v.co.x) < 0.0015
                if seam:
                    near = [p for p in near if abs(p.x) < 0.0015]
                elif v.is_boundary:
                    continue
                move[v] = v.co.lerp(sum(near, Vector()) / len(near), 0.6)
                if seam:
                    move[v].x = 0
        at = skin.at(np.array([p[:] for p in move.values()]))[0]
        for v, p in zip(move, at.tolist()):
            v.co = (0 if abs(v.co.x) < 0.0015 else p[0], *p[1:])
    bm.verts.index_update()
    return np.array([v.co[:] for v in bm.verts]), np.array([[v.index for v in f.verts] for f in bm.faces])


def left_half(body, skin):
    """The left half: fewer triangles on the head, long edges split everywhere else."""
    ob = make_object(body["co"], body["faces"])
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    geom = bm.verts[:] + bm.edges[:] + bm.faces[:]
    bmesh.ops.bisect_plane(bm, geom=geom, plane_co=(0, 0, 0), plane_no=(-1, 0, 0), clear_outer=True, dist=0.0008)
    # The feet are inside shoes.
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if v.co.z < 0.072 and v.co.x > 0.05], context="VERTS")
    bm.to_mesh(ob.data)
    where = {"head": lambda p: p.x > 0.0015 and p.z > 1.55 and not on_face(p), "hand": lambda p: p.x > 0.38 and p.z < 0.9}
    share = {"head": 0.5, "hand": 0.62}
    total = sum(len(f.vertices) - 2 for f in ob.data.polygons)
    for name, inside in where.items():
        g = ob.vertex_groups.new(name=name)
        ids = {v.index for v in ob.data.vertices if inside(v.co)}
        g.add(list(ids), 1.0, "REPLACE")
        own = sum(len(f.vertices) - 2 for f in ob.data.polygons if ids.issuperset(f.vertices))
        m = ob.modifiers.new(name, "DECIMATE")
        lost = own * (1 - share[name])
        m.ratio = 1 - lost / total
        total -= lost
        m.vertex_group = name
    co, _, tri = baked(ob)

    bm = bmesh.new()
    vs = [bm.verts.new(p) for p in co.tolist()]
    for t in tri.tolist():
        bm.faces.new([vs[i] for i in t])
    bmesh.ops.join_triangles(bm, faces=bm.faces[:], angle_face_threshold=0.6, angle_shape_threshold=0.6)
    for _ in range(2):
        long = [e for e in bm.edges if e.calc_length() > (0.027 if e.verts[0].co.z < 1.52 else 0.04)]
        bmesh.ops.subdivide_edges(bm, edges=long, cuts=1, use_grid_fill=True)
    bmesh.ops.triangulate(bm, faces=bm.faces[:], quad_method="SHORT_EDGE", ngon_method="BEAUTY")
    bm.verts.ensure_lookup_table()
    bm.verts.index_update()
    co = np.array([v.co[:] for v in bm.verts])
    tri = np.array([[v.index for v in f.verts] for f in bm.faces])
    co, tri = even(co, tri, skin)
    middle = np.abs(co[:, 0]) < 0.0015
    co = skin.at(co)[0]
    co[middle, 0] = 0
    return co, tri


class Cutter:
    """Triangles plus per-vertex columns, that can be split along a field's zero line."""

    def __init__(self, tri, **columns):
        self.tri = tri
        self.col = columns
        self.tag = np.zeros(len(tri), int)

    def cut(self, name):
        f = self.col[name][:, 0]
        # A crossing very near a corner moves the corner, so no slivers appear.
        edges = np.unique(np.sort(np.concatenate([self.tri[:, [0, 1]], self.tri[:, [1, 2]], self.tri[:, [2, 0]]]), axis=1), axis=0)
        a, b = edges.T
        cross = f[a] * f[b] < 0
        a, b = a[cross], b[cross]
        t = f[a] / (f[a] - f[b])
        moved = {}
        for v, w, k in [*zip(a, b, t), *zip(b, a, 1 - t)]:
            if k < 0.22 and k < moved.get(v, (0, 1))[1]:
                moved[v] = (w, k)
        before = {n: c.copy() for n, c in self.col.items()}
        for v, (w, k) in moved.items():
            on_middle = before["co"][v, 0] == 0
            for c in self.col:
                self.col[c][v] = before[c][v] * (1 - k) + before[c][w] * k
            if on_middle:
                self.col["co"][v, 0] = 0
            self.col[name][v] = 0
        f = self.col[name][:, 0]
        new, made, tris, tags = {}, [], [], []
        n = len(f)

        def mid(i, j):
            key = (min(i, j), max(i, j))
            if key not in new:
                new[key] = n + len(made)
                i, j = key
                k = f[i] / (f[i] - f[j])
                made.append((i, j, k))
            return new[key]

        for tr, tag in zip(self.tri.tolist(), self.tag.tolist()):
            s = [np.sign(f[i]) for i in tr]
            if 1 not in s or -1 not in s:
                tris.append(tr)
                tags.append(tag)
                continue
            if 0 in s:
                k = s.index(0)
                o, p, q = tr[k], tr[(k + 1) % 3], tr[(k + 2) % 3]
                m = mid(p, q)
                tris += [[o, p, m], [o, m, q]]
                tags += [tag] * 2
                continue
            k = next(i for i in range(3) if s[i] != s[(i + 1) % 3] and s[i] != s[(i + 2) % 3])
            o, p, q = tr[k], tr[(k + 1) % 3], tr[(k + 2) % 3]
            m1, m2 = mid(o, p), mid(o, q)
            tris += [[o, m1, m2], [m1, p, q], [m1, q, m2]]
            tags += [tag] * 3
        if made:
            i, j, k = (np.array(x) for x in zip(*made))
            for c in self.col:
                add = self.col[c][i] * (1 - k[:, None]) + self.col[c][j] * k[:, None]
                if c == name:
                    add[:] = 0
                self.col[c] = np.concatenate([self.col[c], add])
        self.tri, self.tag = np.array(tris), np.array(tags)

    def side(self, name):
        """True for triangles where the field is positive."""
        f = self.col[name][:, 0][self.tri]
        return f.sum(1) > 0


def all_charts(j):
    return {
        "front": charts.View(0), "back": charts.View(180), "side": charts.View(90), "delt": charts.View(75, 20),
        "glute": charts.View(150), "lat": charts.View(140), "chest": charts.View(20), "flank": charts.View(60), "neck": charts.View(45),
        "arm": charts.Wrap(j["shoulder"], j["elbow"], 0.0008), "fore": charts.Wrap(j["elbow"], j["wrist"], 0.0007),
        "leg": charts.Wrap(j["hip"], j["knee"], 0.0014), "shin": charts.Wrap(j["knee"], j["ankle"], 0.0009),
    }


def allowed(where, w, names, co):
    """Above 0 where a chart may colour, so an arm in front of the hip isn't mistaken for it."""
    own = lambda *bones: w[:, [names.index(b) for b in bones]].sum(1)
    arm = own(*ARM)
    return {
        "trunk": 0.62 - arm,
        # Low down, only the arm itself, or the area would run down the ribs when the arm goes up.
        "arm+": np.minimum(own("armL", "clavL", "chest") - 0.5, own("armL") - 0.45 + np.maximum(co[:, 2] - 1.33, 0) * 12),
        "arm": own("armL", "foreL") - 0.3,
        "fore": own("foreL", "handL", "armL") - 0.5,
        "leg": own("thighL", "shinL", "pelvis") - 0.6,
        "seat": own("pelvis", "spine", "thighL") - 0.6,
        "shin": own("shinL", "thighL", "footL") - 0.6,
        "yoke": own("chest", "clavL", "neck", "head", "spine", "armL") - 0.6,
        "neck": own("neck", "head", "chest", "clavL") - 0.6,
    }[where]


def muscle_fields(co, no, w, names, j):
    """One signed distance per area: positive inside, metres."""
    chart = all_charts(j)
    out = []
    for _, key, where, points in AREAS:
        c = chart[key]
        wrap = isinstance(c, charts.Wrap)
        pts = np.array(points, float)
        if wrap:
            middle = (pts[:, 0].min() + pts[:, 0].max()) / 2
            flat = c.flat(co, middle)
            pts[:, 0] *= c.girth
        else:
            flat = c.flat(co)
        f = charts.inside(flat, charts.spline(pts))
        f = np.minimum(f, allowed(where, w, names, co) * 0.08)
        if key == "front":
            # The two sides of the stomach meet in a line.
            f = np.minimum(f, co[:, 0])
        if not wrap:
            f = np.minimum(f, (no @ c.toward + 0.25) * 0.08)
        out.append(f)
    out = np.array(out)
    # Neighbours meet halfway.
    rest = np.array([np.max(np.delete(out, i, 0), 0) for i in range(len(out))])
    return np.minimum(out, (out - rest) / 2)


def biggest(tri, on):
    """Only the largest patch of the chosen triangles that hangs together by its edges."""
    left = set(np.where(on)[0].tolist())
    sides = lambda t: [tuple(sorted((tri[t][k], tri[t][(k + 1) % 3]))) for k in range(3)]
    by = {}
    for t in left:
        for v in sides(t):
            by.setdefault(v, []).append(t)
    best = []
    while left:
        part = [left.pop()]
        for t in part:
            for v in sides(t):
                for o in by[v]:
                    if o in left:
                        left.remove(o)
                        part.append(o)
        best = max(best, part, key=len)
    return np.array(best, int)


def dome(tri, co, inner):
    """A smooth hill over an area, 0 at its border and 1 at the top, that work can fill from.

    The shader takes its square root, which is round on top but too steep at the border to blend between corners.
    """
    ids = np.unique(tri)
    at = {v: i for i, v in enumerate(ids)}
    n = len(ids)
    lap = np.zeros((n, n))
    mass = np.zeros(n)
    for t in tri:
        p = co[t]
        area = np.linalg.norm(np.cross(p[1] - p[0], p[2] - p[0])) / 2
        for k in range(3):
            i, a, b = t[k], t[(k + 1) % 3], t[(k + 2) % 3]
            u, v = co[a] - co[i], co[b] - co[i]
            cot = np.clip(u @ v / max(np.linalg.norm(np.cross(u, v)), 1e-10), 0.02, 8) / 2
            for x, y in ((a, b), (b, a)):
                lap[at[x], at[x]] += cot
                lap[at[x], at[y]] -= cot
            mass[at[i]] += area / 3
    free = np.array([i for i, v in enumerate(ids) if inner[v]])
    out = np.zeros(n)
    if len(free):
        out[free] = np.linalg.solve(lap[np.ix_(free, free)], mass[free])
    out = np.maximum(out, 0) / max(out.max(), 1e-12)
    return ids, out


def cloth_fields(co, w, names, chart):
    arm = w[:, [names.index(n) for n in names if n in ARM]].sum(1)
    x, y, z = co.T
    leg = -chart["leg"].flat(co)[:, 1]
    # Higher at the back, above what a deep squat stretches.
    back = 0.5 - 0.5 * np.cos(np.arctan2(x, -y))
    waist = HEM + 0.015 + 0.06 * (1 - (1 - back) ** 2)
    # The thigh leans, so a hem square to it would slope. This one is level when standing.
    hem = 0.266 - 0.22 * y + 0.16 * (x - 0.12)
    shorts = np.minimum(waist - z, hem - leg)
    shorts = np.minimum(shorts, (0.75 - arm) * 0.08)
    # Short sleeves. They end square to the arm, halfway to the elbow.
    # The ribs are as far down as the arm's hem but on the body's side of the armpit, so they stay covered.
    beyond = x - 0.19 + np.maximum(0, z - 1.29) * 0.2
    sleeve = 0.125 + chart["arm"].flat(co)[:, 1] + np.maximum(0, 0.015 - beyond) * 8
    sleeve = np.where(arm > 0.05, sleeve, 0.08)
    neckline = np.linalg.norm((co - [0, -0.01, 1.53]) * [1.0, 0.85, 1], axis=1) - 0.112
    top = np.minimum(np.minimum(z - waist, sleeve), neckline)
    top = np.minimum(top, 1.525 - z)
    return shorts, top


def shoe(body, names):
    """A plain trainer grown from the foot itself."""
    co = body["co"]
    keep = (co[:, 0] > 0) & (co[:, 2] < 0.17)
    faces = [f for f in body["faces"] if all(keep[i] for i in f)]
    used = sorted({i for f in faces for i in f})
    at = {v: i for i, v in enumerate(used)}
    ob = make_object(co[used], [[at[i] for i in f] for f in faces], "foot")
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bmesh.ops.holes_fill(bm, edges=[e for e in bm.edges if e.is_boundary])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.normal_update()
    for v, n in [(v, v.normal.copy()) for v in bm.verts]:
        if v.co.z < 0.16:
            v.co += n * 0.007
    bm.to_mesh(ob.data)
    # A flat sole: the footprint's outline without the arch, a little wider than the foot.
    low = co[used][co[used][:, 2] < 0.05][:, :2]
    ring = low[convex_hull_2d([Vector(q) for q in low])]
    step = np.concatenate([[0], np.cumsum(np.linalg.norm(np.roll(ring, -1, 0) - ring, axis=1))])
    at_ = np.linspace(0, step[-1], 48, endpoint=False)
    loop = np.concatenate([ring, ring[:1]])
    ring = np.stack([np.interp(at_, step, loop[:, k]) for k in (0, 1)], 1)
    for _ in range(6):
        ring = (np.roll(ring, 1, 0) + 2 * ring + np.roll(ring, -1, 0)) / 4
    out = np.roll(ring, -1, 0) - np.roll(ring, 1, 0)
    out = np.stack([out[:, 1], -out[:, 0]], 1) / np.linalg.norm(out, axis=1, keepdims=True)
    if ((ring - ring.mean(0)) * out).sum() < 0:
        out = -out
    fore = smoothstep(-0.12, -0.2, ring[:, 1]) * 0.012
    levels = [(0.006, 0.0), (0.0115, 0.006), (0.0115, 0.024), (0.004, 0.032)]
    sole = np.concatenate([np.column_stack([ring + out * w, z + fore]) for w, z in levels])
    n = len(ring)
    quads = [[k * n + i, k * n + (i + 1) % n, (k + 1) * n + (i + 1) % n, (k + 1) * n + i] for k in range(3) for i in range(n)]
    quads += [list(range(n))[::-1], [3 * n + i for i in range(n)]]
    slab = [bm.verts.new(q) for q in sole.tolist()]
    for q in quads:
        bm.faces.new([slab[i] for i in q])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(ob.data)
    ob.data.update()
    # Remeshing melts the two into one.
    r = ob.modifiers.new("r", "REMESH")
    r.mode = "VOXEL"
    r.voxel_size = 0.004
    s = ob.modifiers.new("m", "SMOOTH")
    s.factor = 0.6
    s.iterations = 7
    p, _, tri = baked(ob)
    p[:, 2] = np.where(p[:, 2] < 0.004, 0, p[:, 2])
    ob2 = make_object(p, tri, "shoe")
    d = ob2.modifiers.new("d", "DECIMATE")
    d.ratio = 760 / len(tri)
    return baked(ob2)


def ambient(co, no, tri, points, normals, n=96):
    """How open to the sky each point is, 0..1."""
    full = np.concatenate([co, co * [-1, 1, 1]])
    tris = np.concatenate([tri, tri[:, ::-1] + len(co)])
    bvh = BVHTree.FromPolygons(full.tolist(), tris.tolist())
    i = np.arange(n) + 0.5
    phi, z = np.pi * (1 + 5**0.5) * i, 1 - 2 * i / n
    ways = np.stack([np.cos(phi) * np.sqrt(1 - z * z), np.sin(phi) * np.sqrt(1 - z * z), z], 1)
    out = np.zeros(len(points))
    for k, (p, q) in enumerate(zip(points, normals)):
        d = ways @ q
        up = ways[d > 0.05]
        wt = d[d > 0.05]
        start = p + q * 0.011
        free = [bvh.ray_cast(start.tolist(), r.tolist(), 0.45)[0] is None for r in up]
        out[k] = (wt * free).sum() / wt.sum()
    return out


def free_flank(body):
    """Raising an arm should open the armpit, not drag the ribs and waist up with it."""
    names, j, co = body["names"], body["joints"], body["co"]
    w = body["w"].copy()
    pit = np.array([0.192, 0, 1.29])
    pairs = np.array([(f[k], f[(k + 1) % len(f)]) for f in body["faces"] for k in range(len(f))])
    # The collarbone moves the shoulder and the top of the chest, no lower.
    for n in ("clavL", "clavR"):
        k = names.index(n)
        keep = w[:, k] * smoothstep(1.24, 1.42, co[:, 2])
        w[:, names.index("chest")] += w[:, k] - keep
        w[:, k] = keep
    for side, s in (("L", 1), ("R", -1)):
        cols = [names.index(n[:-1] + side) for n in ARM]
        arm = w[:, cols].sum(1)
        p = co * [s, 1, 1]
        x, z = p[:, 0], p[:, 2]
        # Which side of the crease between arm and trunk. Under the pit they are two separate surfaces.
        past = x - pit[0] + np.maximum(0, z - pit[2]) * 0.2
        want = smoothstep(-0.025, 0.035, past)
        want = np.where(past < 0, want * smoothstep(1.2, 1.32, z), np.maximum(want, smoothstep(1.3, 1.22, z)))
        near = 1 - smoothstep(0.1, 0.2, np.abs(z - 1.3))
        want = np.where(arm > 1e-6, arm + (want - arm) * near, 0)
        want = np.where((past < 0) & (z < 1.2), 0, want)
        for _ in range(50):
            total, n = np.zeros(len(co)), np.zeros(len(co))
            np.add.at(total, pairs[:, 0], want[pairs[:, 1]])
            np.add.at(n, pairs[:, 0], 1)
            want += near * 0.5 * (total / np.maximum(n, 1) - want)
        want = np.clip(want, 0, 1)
        has = arm > 1e-6
        w[np.ix_(has, cols)] *= (want[has] / arm[has])[:, None]
        w[np.ix_(~has, [names.index("arm" + side)])] = want[~has, None]
        # The ribs take what the arm lets go of, or give what it gains.
        rest = [k for k in range(len(names)) if k not in cols]
        now = w[:, rest].sum(1)
        z = smoothstep(1.06, 1.2, co[:, 2])
        spare = 1 - want - now
        w[:, names.index("chest")] += np.maximum(spare, 0) * z
        w[:, names.index("spine")] += np.maximum(spare, 0) * (1 - z)
        shrink = np.where(spare < 0, (1 - want) / np.maximum(now, 1e-9), 1)
        w[:, rest] *= shrink[:, None]
        # Every bone fades evenly through the armpit, so the fold there stays smooth.
        soft = (1 - smoothstep(0.05, 0.13, np.linalg.norm((p - [0.185, 0.0, 1.315]) * [1, 0.8, 0.8], axis=1)))[:, None]
        for _ in range(40):
            total, n = np.zeros_like(w), np.zeros(len(co))
            np.add.at(total, pairs[:, 0], w[pairs[:, 1]])
            np.add.at(n, pairs[:, 0], 1)
            w += soft * 0.5 * (total / np.maximum(n, 1)[:, None] - w)
    return w / w.sum(1, keepdims=True)


def dress(body, figure, skin, P, N, zone, faces):
    """Moves the finished mesh, cloth and all, from the halfway body onto one of the figures."""
    own = body["figures"][figure]
    ob = make_object(own["co"], body["faces"])
    ob.modifiers.new("s", "SUBSURF").levels = 1
    to, facing, _ = baked(ob)
    pos, t, k = skin.find(P)
    mix = lambda a: (a[t] * k[..., None]).sum(1)
    way = mix(to) - mix(skin.co)
    turn = mix(facing) - mix(skin.no)
    # A shoe is stiffer than the foot in it.
    shoe_ = np.where(zone >= SHOE)[0]
    foot = np.where((skin.co[:, 2] < 0.16) & (skin.co[:, 0] > 0))[0]
    for v in shoe_:
        near = np.exp(-((np.linalg.norm(skin.co[foot] - P[v], axis=1) / 0.03) ** 2)) + 1e-12
        way[v] = ((to[foot] - skin.co[foot]) * near[:, None]).sum(0) / near.sum()
        way[v, 2] *= smoothstep(0.08, 0.16, P[v, 2])
    turn[shoe_] = 0
    middle = P[:, 0] == 0
    co, no = P + way, N + turn
    co[middle, 0] = no[middle, 0] = 0
    no /= np.linalg.norm(no, axis=1, keepdims=True)
    shade = ambient(co, no, faces, co, no)
    # The pit of a hanging arm is dark, but the arm won't always hang.
    pit = np.linalg.norm(co - (np.array(own["joints"]["shoulder"]) + [-0.01, 0, -0.1]), axis=1)
    shade = np.maximum(shade, 0.72 * (1 - smoothstep(0.1, 0.2, pit)))
    # The head keeps the light off the throat, which is what draws the line of the jaw.
    throat = np.exp(-(((co[:, 2] - 1.54) / 0.022) ** 2)) * smoothstep(0.02, -0.03, co[:, 1]) * (zone == SKIN)
    shade *= 1 - 0.4 * throat
    return {"co": co, "no": no, "shade": shade, "joints": own["joints"]}


def build(body):
    names, j = body["names"], body["joints"]
    skin = Skin(body)
    co, tri = left_half(body, skin)
    pos, no, w = skin.at(co)
    no[co[:, 0] == 0, 0] = 0
    moving = Skin({**body, "w": free_flank(body)}).at(co)[2]
    chart = all_charts(j)
    fields = muscle_fields(co, no, w, names, j)
    shorts, top = cloth_fields(co, w, names, chart)
    cols = {"co": co, "no": no, "w": moving, "shorts": shorts[:, None], "top": top[:, None]}
    for i, f in enumerate(fields):
        cols[f"m{i}"] = f[:, None]
    c = Cutter(tri, **cols)
    c.cut("shorts")
    c.cut("top")
    for i in range(len(AREAS)):
        c.cut(f"m{i}")
    zone = np.zeros(len(c.tri), int)
    zone[c.side("shorts")] = SHORTS
    zone[c.side("top") & (zone == SKIN)] = TOP
    area = np.full(len(c.tri), -1)
    for i in range(len(AREAS)):
        area[biggest(c.tri, c.side(f"m{i}"))] = i
    co, no, w, tri = c.col["co"], c.col["no"], c.col["w"], c.tri
    no = no / np.linalg.norm(no, axis=1, keepdims=True)
    print("SKIN", len(co), "tris", len(tri))

    # Drop the foot inside the shoe.
    gone = (co[tri][:, :, 2].max(1) < 0.1) & (co[tri][:, :, 0].min(1) > 0)
    tri, zone, area = tri[~gone], zone[~gone], area[~gone]

    hill = np.zeros((len(co),))
    hills = {}
    for i in range(len(AREAS)):
        own = tri[area == i]
        if not len(own):
            print("EMPTY", AREAS[i][0])
            continue
        ids, h = dome(own, co, c.col[f"m{i}"][:, 0] > 1e-7)
        hills[i] = dict(zip(ids.tolist(), h.tolist()))

    # One vertex per place, muscle and cloth.
    key, out, faces = {}, [], []
    for t, z, a in zip(tri.tolist(), zone.tolist(), area.tolist()):
        face = []
        for v in t:
            k = (v, z, a)
            if k not in key:
                key[k] = len(out)
                out.append(k)
            face.append(key[k])
        faces.append(face)
    v = np.array([k[0] for k in out])
    z = np.array([k[1] for k in out])
    a = np.array([k[2] for k in out])
    P, N, WT = co[v].copy(), no[v].copy(), w[v].copy()
    rise = {SKIN: 0, SHORTS: 0.0075, TOP: 0.0045}
    # The top hangs a little loose at the waist.
    loose = 0.011 * np.exp(-(((co[:, 2] - 1.1) / 0.055) ** 2)) * np.abs(no[:, 0])
    out_to = lambda vert, zone_: rise[zone_] + (loose[vert] if zone_ == TOP else 0)
    P += N * np.array([out_to(k[0], k[1]) for k in out])[:, None]
    P[co[v][:, 0] == 0, 0] = 0
    peak = np.array([hills[k[2]].get(k[0], 0) if k[2] >= 0 else 0 for k in out])
    edge = np.array([max(0, c.col[f"m{k[2]}"][k[0], 0]) if k[2] >= 0 else 0 for k in out])

    # Hems: a thin wall from the cloth back to what is under it. It swells with the muscle below.
    count = {}
    for t, zz, aa in zip(tri.tolist(), zone.tolist(), area.tolist()):
        for i in range(3):
            count[(t[i], t[(i + 1) % 3])] = zz, aa
    wall_v, wall_f = [], []
    n0 = len(P)
    for (p, q), (zz, aa) in count.items():
        other = count.get((q, p), (None,))[0]
        if other is None or other == zz or max(out_to(p, zz) - out_to(p, other), out_to(q, zz) - out_to(q, other)) <= 0:
            continue
        s = len(wall_v)
        for vert, under in ((p, 0), (q, 0), (p, 1), (q, 1)):
            high, low = out_to(vert, zz), out_to(vert, other)
            wall_v.append((vert, min(high, low) - 0.002 if under else high, zz, aa))
        wall_f += [[n0 + s, n0 + s + 2, n0 + s + 1], [n0 + s + 1, n0 + s + 2, n0 + s + 3]]
    if wall_v:
        wv = np.array([x[0] for x in wall_v])
        wp = co[wv] + no[wv] * np.array([x[1] for x in wall_v])[:, None]
        wp[co[wv][:, 0] == 0, 0] = 0
        P, N, WT = np.concatenate([P, wp]), np.concatenate([N, no[wv]]), np.concatenate([WT, w[wv]])
        z = np.concatenate([z, [x[2] for x in wall_v]])
        wa = np.array([x[3] for x in wall_v])
        a = np.concatenate([a, wa])
        peak = np.concatenate([peak, [hills[m].get(q, 0) if m >= 0 else 0 for q, m in zip(wv.tolist(), wa.tolist())]])
        edge = np.concatenate([edge, [max(0, c.col[f"m{m}"][q, 0]) if m >= 0 else 0 for q, m in zip(wv.tolist(), wa.tolist())]])
        faces += wall_f

    # Shoes: the leg goes in at the top.
    sp, sn, st = shoe(body, names)
    cs = Cutter(st, co=sp, no=sn, rim=(0.104 - sp[:, 2] - 0.2 * (sp[:, 1] - 0.03))[:, None], sole=(0.027 - sp[:, 2] + 0.012 * smoothstep(-0.12, -0.2, sp[:, 1]))[:, None])
    cs.cut("rim")
    keep = cs.side("rim")
    cs.tri, cs.tag = cs.tri[keep], cs.tag[keep]
    cs.cut("sole")
    low = cs.side("sole")
    sp, sn = cs.col["co"], cs.col["no"]
    on = {}
    for t, l in zip(cs.tri.tolist(), low.tolist()):
        face = []
        for q in t:
            k = (q, bool(l))
            if k not in on:
                on[k] = len(P) + len(on)
            face.append(on[k])
        faces.append(face)
    ids = np.array([k[0] for k in on])
    sw = np.zeros((len(ids), len(names)))
    ankle, ball = np.array(j["ankle"]), np.array(j["ball"])
    way = (ball - ankle) * [1, 1, 0]
    size = np.linalg.norm(way)
    along = (sp[ids] - ankle) @ (way / size)
    toe = smoothstep(size - 0.03, size + 0.03, along)
    shin = smoothstep(0.085, 0.14, sp[ids][:, 2]) * 0.75 * (1 - toe)
    sw[:, names.index("toeL")] = toe
    sw[:, names.index("shinL")] = shin
    sw[:, names.index("footL")] = 1 - toe - shin
    shoe_zone = np.array([SOLE if k[1] else SHOE for k in on])
    rim = np.abs(cs.col["rim"][ids][:, 0]) < 1e-9
    P = np.concatenate([P, sp[ids]])
    N = np.concatenate([N, sn[ids]])
    WT = np.concatenate([WT, sw])
    z, a = np.concatenate([z, shoe_zone]), np.concatenate([a, np.full(len(ids), -1)])
    peak, edge = np.concatenate([peak, np.zeros(len(ids))]), np.concatenate([edge, np.zeros(len(ids))])
    # Turn the collar in so its edge has thickness.
    seen = {}
    for t in cs.tri.tolist():
        for i in range(3):
            seen[(t[i], t[(i + 1) % 3])] = 1
    first = {k[0]: i for k, i in on.items() if not k[1]}
    centre = sp[ids][rim].mean(0)
    inner = {}
    more = []
    for p, q in seen:
        if (q, p) in seen or p not in first or q not in first:
            continue
        for r in (p, q):
            if r not in inner:
                inner[r] = len(P) + len(more)
                b = first[r]
                d = centre - P[b]
                more.append((P[b] + d / np.linalg.norm(d) * 0.011 - [0, 0, 0.012], np.array([0, 0, 1.0]), WT[b]))
        faces += [[first[q], first[p], inner[p]], [first[q], inner[p], inner[q]]]
    if more:
        P, N, WT = np.concatenate([P, [m[0] for m in more]]), np.concatenate([N, [m[1] for m in more]]), np.concatenate([WT, [m[2] for m in more]])
        k = len(more)
        z, a = np.concatenate([z, np.full(k, SHOE)]), np.concatenate([a, np.full(k, -1)])
        peak, edge = np.concatenate([peak, np.zeros(k)]), np.concatenate([edge, np.zeros(k)])
    faces = np.array(faces)
    figures = {f: dress(body, f, skin, P, N, z, faces) for f in body["figures"]}
    muscle = np.array([MUSCLES.index(AREAS[i][0]) if i >= 0 else NONE for i in a])
    print("HALF", len(P), "vertices", len(faces), "triangles")
    return {"co": P, "no": N, "w": WT, "tri": faces, "zone": z, "area": a, "muscle": muscle, "peak": peak, "edge": edge, "names": names, "joints": j, "figures": figures}


def face_marks(skin):
    """Where the eyes, nose, mouth, chin, ears and crown are, on the skin."""
    ahead = lambda x, z: np.array(skin.bvh.ray_cast((x, -0.5, z), (0, 1, 0))[0][:])
    line = np.array([ahead(0.0, z) for z in np.arange(1.56, 1.7, 0.001)])
    nose = line[np.argmin(np.where((line[:, 2] > 1.625) & (line[:, 2] < 1.67), line[:, 1], 1))]
    jaw = line[line[:, 2] < 1.605]
    chin = jaw[np.argmin(jaw[:, 1] + 0.8 * jaw[:, 2])]
    head = skin.co[skin.co[:, 2] > 1.62]
    return {"eye": ahead(0.032, 1.682), "noseTip": nose, "mouth": ahead(0.0, 1.609), "chin": chin,
            "ear": head[np.argmax(head[:, 0])], "crown": skin.co[np.argmax(skin.co[:, 2])] * [0, 1, 1]}
