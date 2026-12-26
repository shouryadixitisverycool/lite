"""Blender source for the equipment. X along the bar, Y down, Z toward us."""

import gzip
import hashlib
import math
import struct
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Matrix, Vector
from mathutils.geometry import tessellate_polygon

sin, cos, pi = math.sin, math.cos, math.pi
front = Matrix.Rotation(-pi / 2, 3, "Y")
up = Matrix.Rotation(pi / 2, 3, "Z")
identity = Matrix.Identity(3)

# Material slots are shared across pieces. The last four take their colour
# from the chosen weight, stack state or label at assembly time.
chrome, satin, grip, frame, rubber, ink, gold, paint, well, slab, mark = range(11)
materials = [
    ("Chrome", "D6DCE0"), ("Brushed", "A7B0B9"), ("Knurl", "717A83"),
    ("Graphite", "424851"), ("Rubber", "25282E"), ("Inset", "101216"),
    ("Pin", "EFB010"), ("Enamel", "1D58B7"), ("Recess", "164891"),
    ("Stack", "BFC5CD"), ("Stamp", "F7F6F1"),
]


class Part:
    def __init__(self, name):
        self.name = name
        self.bm = bmesh.new()
        self.vertex_slots = {}

    def loft(self, sections, finishes, sharp=()):
        """Bridge section loops. A sharp ring splits the shading at a shoulder."""
        loops = []
        for section in sections:
            ring = [self.bm.verts.new(p) for p in section]
            loops.append(ring)
        for a, b, finish in zip(loops[:-1], loops[1:], finishes, strict=True):
            n = max(len(a), len(b))
            for j in range(n):
                v = [a[j % len(a)], a[(j + 1) % len(a)],
                     b[(j + 1) % len(b)], b[j % len(b)]]
                f = self.bm.faces.new(list(dict.fromkeys(v)))
                f.material_index = finish
                f.smooth = True
        for i in sharp:
            ring = loops[i]
            for j, v in enumerate(ring):
                self.bm.edges.get((ring[j - 1], v)).smooth = False
        return loops

    def turn(self, profile, n=24, *, axis=identity, at=(0, 0, 0), sharp=(),
             outline=None, squash=None):
        """Each row names the finish of the span that starts there."""
        if outline is None:
            outline = [(cos(i * 2*pi/n), sin(i * 2*pi/n)) for i in range(n)]
        sections = []
        for x, r, *_ in profile:
            ring = []
            for y, z in outline if r else [(0, 0)]:
                p = axis @ Vector((x, r*y, r*z))
                if squash:
                    p = Vector(squash(p))
                ring.append(p + Vector(at))
            sections.append(ring)
        self.loft(sections, [row[2] for row in profile[:-1]], sharp)

    def box(self, center, size, finish, bevel, tilt=0):
        # Bevel on the final dimensions, so even the corners of thin rails close.
        cube = bmesh.new()
        bmesh.ops.create_cube(cube, size=1)
        bmesh.ops.scale(cube, vec=size, verts=list(cube.verts))
        bmesh.ops.bevel(cube, geom=list(cube.edges), offset=bevel,
                        segments=1, affect="EDGES")
        transform = Matrix.Rotation(tilt, 3, "X")
        verts = {v: self.bm.verts.new(transform @ v.co + Vector(center))
                 for v in cube.verts}
        for face in cube.faces:
            self.bm.faces.new([verts[v] for v in face.verts]).material_index = finish
        cube.free()

    def bend(self, path, n=14):
        """Sweep variable-radius sections normal to a handle's centre line."""
        rings = []
        for i, (x, y, r, _) in enumerate(path):
            a, b = path[max(0, i-1)], path[min(len(path)-1, i+1)]
            angle = math.atan2(b[1]-a[1], b[0]-a[0])
            rings.append([(x-r*sin(angle)*cos(j*2*pi/n), y+r*cos(angle)*cos(j*2*pi/n),
                           r*sin(j*2*pi/n)) for j in range(n)])
        self.loft(rings, [row[3] for row in path[:-1]])

    def finish(self):
        mesh = bpy.data.meshes.new(self.name)
        self.bm.to_mesh(mesh)
        self.bm.free()
        for m in palette:
            mesh.materials.append(m)
        obj = bpy.data.objects.new(self.name, mesh)
        bpy.context.collection.objects.link(obj)
        if hasattr(mesh, "calc_normals_split"):  # Blender before 4.1
            mesh.use_auto_smooth = True
            mesh.auto_smooth_angle = pi
            mesh.calc_normals_split()
        mesh.calc_loop_triangles()
        vertices = {}
        indices = []
        for tri in mesh.loop_triangles:
            for i in tri.loops:
                loop = mesh.loops[i]
                p = mesh.vertices[loop.vertex_index].co
                slot = self.vertex_slots.get(loop.vertex_index, tri.material_index)
                vertex = struct.pack("<3h3bB", *(round(x * 8192) for x in p),
                                     *(round(x * 127) for x in loop.normal), slot)
                indices.append(vertices.setdefault(vertex, len(vertices)))
        name = self.name.encode("ascii")
        return (struct.pack("<BHH", len(name), len(vertices), len(indices)) + name
                + b"".join(vertices) + struct.pack(f"<{len(indices)}H", *indices))


def bars():
    # Both bars use the same pair of sleeves. x = 0 is the plate stop.
    sleeve = Part("sleeve")
    sleeve.turn([
        (-.177, .074, ink), (-.177, .129, chrome), (-.16, .169, satin),
        (-.146, .188, chrome), (-.122, .193, ink), (-.103, .193, chrome),
        (-.026, .193, satin), (0, .172, frame), (0, .115, satin),
        (.058, .115, chrome), (1.825, .115, frame), (1.85, .115, chrome),
        (1.95, .115, chrome), (1.98, .099, satin), (1.98, .087, ink),
        (1.973, .082, rubber), (1.973, 0),
    ], 24, sharp=[1, 3, 6, 7, 8, 12, 13, 14, 15])
    yield sleeve
    straight = Part("straight")
    straight.turn([
        (-2.9, .079, grip), (-2.64, .079, chrome), (-2.13, .079, satin),
        (-2.1, .079, grip), (-1.12, .079, chrome), (-1.065, .079, grip),
        (-.88, .079, chrome), (-.825, .079, grip), (-.39, .079, satin),
        (-.36, .079, chrome), (0, .079),
    ], 16)
    yield straight
    def bent(name, stops, radius):
        # A quadratic fillet either side of each bend. Keep the tangent flat
        # at the mirror plane and the last section inside the collar.
        part = Part(name)
        path = [(0, stops[0][1], radius, chrome)]
        for a, b, c in zip(stops, stops[1:], stops[2:]):
            p = Vector(b)
            start = p.lerp(Vector(a), .32)
            end = p.lerp(Vector(c), .32)
            for i in range(7):
                t = i/6
                x, y = start.lerp(p, t).lerp(p.lerp(end, t), t)
                path.append((x, y, radius, grip if i == 6 else chrome))
        path.append((*stops[-1], radius, chrome))
        part.bend(path)
        return part

    yield bent("curl", [(0, .05), (.13, .05), (1.19, -.18), (1.65, .15),
                        (1.98, 0), (2.06, 0)], .085)
    # Metres. The posed hands sit on the flat between the two offsets.
    yield bent("curlGrip", [(0, .025), (.048, .025), (.129, -.032), (.193, 0),
                            (.4, 0), (.474, .035), (.54, 0), (.58, 0)], .015)
    clamp = Part("clip")
    clamp.turn([(0, .119, frame), (0, .198, rubber), (.024, .22, rubber),
                (.164, .22, frame), (.194, .194, ink), (.194, .159, frame),
                (.181, .145, rubber), (.181, .119, ink), (0, .119)],
               20, sharp=[1, 2, 3, 4, 5, 6, 7])
    clamp.box((.097, -.228, .035), (.15, .107, .24), frame, .018)
    clamp.box((.097, -.286, -.066), (.12, .051, .32), rubber, .014, -.18)
    clamp.turn([(.166, .039, chrome), (.192, .039, satin), (.194, 0)],
               12, at=(0, -.241, .084), sharp=[1])
    # Close the lever to the side so it misses the mark on a change plate.
    bmesh.ops.rotate(clamp.bm, cent=(0, 0, 0), matrix=Matrix.Rotation(pi/2, 3, "X"),
                     verts=list(clamp.bm.verts))
    yield clamp


def plates():
    # One profile per side, mirrored about the middle at assembly. The
    # bushing is separate so its inside diameter never scales with the rim.
    rim = Part("rim")
    rim.turn([
        (0, 1, paint), (.087, 1, paint), (.114, .987, paint),
        (.125, .956, paint), (.125, .897, well), (.118, .882, paint),
        (.092, .855, well), (.092, .351, paint), (.114, .322, paint),
        (.114, .28),
    ], 56, sharp=[3, 4, 6, 7, 8])
    # Two cast ribs stiffen the web. Taper both ends away from the numerals.
    for side in [-1, 1]:
        sections = []
        for i in range(-8, 9):
            a = i*.079
            taper = min(1, (8.15-abs(i))*.76)
            sections.append([(.092 + x*taper, (.616+r*taper)*sin(a),
                              side*(.616+r*taper)*cos(a))
                             for x, r in [(-.005, -.068), (.015, -.043),
                                          (.015, .043), (-.005, .068)]])
        rim.loft(sections, [paint]*16)
    yield rim
    hub = Part("hub")
    hub.turn([(0, .119, frame), (.1, .119, chrome), (.123, .141, satin),
              (.123, .183, chrome), (.117, .194, satin), (.117, .259, chrome),
              (.106, .28, ink), (.092, .28)], 32, sharp=[1, 2, 3, 4, 5, 6])
    for i in range(6):
        a = i*pi/3
        hub.turn([(.116, .023, chrome), (.12, .018, frame), (.12, .011, ink),
                  (.121, 0)], 8, at=(0, .225*cos(a), .225*sin(a)), sharp=[1, 2])
    yield hub
    small = Part("bushing")
    small.turn([(0, .119, frame), (.109, .119, chrome), (.122, .135, satin),
                (.122, .159, chrome), (.105, .171, ink), (.09, .171)],
               24, sharp=[1, 2, 3, 4])
    yield small


def hand_weights():
    handle = Part("handle")
    handle.turn([(0, .092, grip), (.243, .092, satin), (.257, .082, chrome),
                 (.288, .08, grip), (.315, .079, chrome), (.37, .079, satin),
                 (.396, .102, chrome), (.414, .15, frame), (.46, .16)],
                18, sharp=[5, 7])
    yield handle
    # A softened hex, with broad flats to stop the head rolling away.
    head = Part("head")
    outline = []
    for i in range(6):
        a = i*pi/3 + pi/6
        for j in range(-2, 3):
            b = a + j*pi/12
            outline.append(((.81*cos(a)+.19*cos(b))/.892,
                            (.81*sin(a)+.19*sin(b))/.892))
    head.turn([
        (0, 0, rubber), (0, .78, rubber), (.035, .87, rubber),
        (.15, .984, rubber), (.2, 1, rubber), (.81, 1, rubber),
        (.855, .987, rubber), (.98, .866, frame), (1, .815, grip),
        (1, .774, ink), (.96, .73, rubber), (.96, 0),
    ], outline=outline, sharp=[1, 4, 5, 8, 9, 10])
    yield head
    bell = Part("bell")
    # A cast shell, flat underneath. The stamp has its own level seat.
    bell.turn([
        (-.94, 0, paint), (-.923, .23, paint), (-.85, .47, paint),
        (-.712, .69, paint), (-.51, .856, paint), (-.264, .966, paint),
        (0, 1, paint), (.264, .966, paint), (.51, .856, paint),
        (.657, .743, paint), (.708, .691, paint), (.722, .665, well),
        (.722, .634, well), (.706, .612, rubber), (.706, 0),
    ], 40, axis=front, sharp=[11, 12, 13],
        squash=lambda p: (p.x, min(.9, p.y), p.z))
    yield bell
    arch = Part("arch")
    arch.bend([
        (0, 0, .1, satin), (.233, 0, .1, chrome), (.313, .012, .1, satin),
        (.382, .051, .1, satin), (.433, .114, .1, satin), (.46, .192, .1, satin),
        (.464, .26, .102, grip), (.461, .32, .106, frame),
        (.454, .35, .112, paint), (.447, .406, .118, well),
        (.446, .43, .121, paint), (.437, .52, .144, paint), (.408, .8, .185, paint),
    ], 18)
    yield arch


def racks():
    post = Part("hook")
    post.box((0, -.09, -.34), (.34, 1.97, .34), frame, .025)
    post.box((0, -1.067, -.34), (.346, .059, .346), rubber, .014)
    post.box((0, .849, -.3), (.424, .134, 1.24), frame, .024)
    for z in [-.858, .258]:
        post.box((0, .852, z), (.49, .156, .18), rubber, .023)
    for i in [-2, -1, 1, 2]:
        for axis, center in [(front, (0, i*.36-.07, -.17)),
                             (identity, (.17, i*.36-.07, -.34))]:
            post.turn([(0, .075, satin), (.007, .061, ink), (.007, 0)],
                      12, at=center, axis=axis, sharp=[1])
    post.box((0, .02, -.332), (.416, .405, .396), rubber, .018)
    post.box((0, .159, .038), (.366, .152, .518), frame, .023)
    post.box((0, .018, .247), (.366, .313, .108), frame, .023, .13)
    post.box((0, .073, .035), (.33, .029, .28), ink, .009)
    post.turn([(.199, .084, satin), (.236, .084, chrome), (.251, .068, frame),
               (.251, .036, ink), (.253, 0)], 6, at=(0, .015, -.34), sharp=[1, 2])
    yield post
    rail = Part("rail")
    rail.box((0, -.043, .16), (1, .117, .096), frame, .014)
    rail.box((0, -.096, .159), (1, .028, .108), rubber, .008)
    rail.box((0, .013, -.16), (1, .108, .096), rubber, .014)
    yield rail
    leg = Part("leg")
    leg.box((0, -.081, -.085), (.135, .998, .15), frame, .017, -.14)
    leg.box((0, -.57, .046), (.148, .088, .6), frame, .014)
    leg.box((0, -.57, .293), (.162, .103, .107), rubber, .014)
    leg.box((0, .371, -.149), (.22, .11, .534), rubber, .019)
    leg.box((0, -.02, .052), (.206, .23, .359), rubber, .015)
    leg.turn([(.225, .061, chrome), (.25, .05, satin), (.25, 0)],
             6, axis=front, at=(0, -.02, 0), sharp=[1])
    yield leg


def stack():
    block = Part("slab")
    block.box((0, 0, -.02), (2.5, .27, .76), slab, .047)
    block.box((0, 0, .355), (2.414, .222, .086), frame, .022)
    block.box((-.839, 0, .395), (.626, .211, .03), rubber, .012)
    block.turn([(.395, .1, satin), (.413, .084, chrome), (.413, .067, ink),
                (.414, 0)], 18, axis=front, sharp=[1, 2])
    for x in [.81, .9, .99]:
        block.box((x, 0, .399), (.042, .109, .014), rubber, .005)
    yield block
    pin = Part("pin")
    pin.turn([(-.5, 0, chrome), (-.46, .05, satin), (.112, .05, frame),
              (.112, .151, rubber), (.175, .161, gold), (.204, .206, gold),
              (.256, .22, gold), (.409, .22, gold), (.489, .176, gold),
              (.489, .125, rubber), (.476, .11, rubber), (.476, .069, gold),
              (.483, .062, gold), (.483, 0)], 24, axis=front,
             sharp=[1, 2, 3, 4, 8, 9, 10, 11])
    yield pin


def loop_band(name, half_width):
    band = Part(name)
    loops = []
    for i in range(49):
        a = i*pi/24
        center = Vector((.42*cos(a), 1.05*sin(a), .12*sin(2*a)))
        normal = Vector((1.05*cos(a), .42*sin(a), 0)).normalized()
        side = Vector((0, 0, 1))
        twist = .65 + .43*cos(a+.7)
        width = side*cos(twist) + normal*sin(twist)
        depth = normal*cos(twist) - side*sin(twist)
        loops.append([center + width*(w*half_width) + depth*d for w, d in
                      [(-1, -.019), (-.38, -.019), (.38, -.019), (1, -.019),
                       (1, .019), (.38, .019), (-.38, .019), (-1, .019)]])
    rings = band.loft(loops, [paint]*48)
    # Fade the edge into the rubber across the face. A separate narrow stripe
    # drops below a pixel on the shelf and turns into dots.
    band.bm.verts.index_update()
    for ring in rings:
        for i in (0, 3, 4, 7):
            band.vertex_slots[ring[i].index] = well
    band.bm.normal_update()
    for e in band.bm.edges:
        if e.calc_face_angle(0) > .8:
            e.smooth = False
    # Keep both widths in the same corner order, independent of quad length.
    bmesh.ops.triangulate(band.bm, faces=list(band.bm.faces), quad_method="FIXED")
    return band


def accessories():
    # Interpolate these two widths. Scaling the whole loop would move its foot.
    yield loop_band("band", .075)
    yield loop_band("wide", .185)
    ball = Part("ball")
    # Panels meet at recessed channels. Keep a flat, uninterrupted badge.
    profile = [(-1, 0, rubber)]
    for i in range(1, 15):
        a = i*pi/20
        if i in (5, 10):
            profile.extend([(-cos(a-.035), sin(a-.035), ink),
                            (-cos(a)*.973, sin(a)*.973, ink),
                            (-cos(a+.035), sin(a+.035), frame if i == 10 else rubber)])
        else:
            profile.append((-cos(a), sin(a), frame if 10 < i < 15 else rubber))
    profile.extend([(.715, .69, satin), (.715, .663, ink), (.704, .64, rubber), (.704, 0)])
    ball.turn(profile, 36, axis=front, sharp=[-4, -3, -2])
    yield ball


def stamps():
    # Original condensed block numerals. One painted face per digit, no
    # overlapping strokes or hundreds of triangles for a small round end.
    outlines = {
        "0": ["10 50 61 69 5a 1a 09 01", "22 28 48 42"],
        "1": ["20 40 4a 2a 22 03 01"],
        "2": ["01 10 50 61 64 27 28 68 6a 0a 06 43 42 22 23 03"],
        "3": ["00 50 61 64 55 66 69 5a 0a 08 48 46 16 14 44 42 02"],
        "4": ["30 50 26 46 44 64 6a 4a 48 08 06"],
        "5": ["00 60 62 22 24 54 65 69 5a 0a 08 48 46 06"],
        "6": ["10 60 62 22 24 54 65 69 5a 1a 09 01", "26 28 48 46"],
        "7": ["00 60 62 3a 1a 42 02"],
        "8": ["10 50 61 64 55 66 69 5a 1a 09 06 15 04 01", "22 24 44 42", "26 28 48 46"],
        "9": ["10 50 61 69 5a 0a 08 48 46 16 05 01", "22 24 44 42"],
        ".": ["28 48 4a 2a"],
    }
    for char, contours in outlines.items():
        part = Part("digit" + char)
        loops = [[Vector((0, int(y, 16)/10-.5, .3-int(x)/10))
                  for x, y in path.split()] for path in contours]
        verts = [part.bm.verts.new(p) for loop in loops for p in loop]
        for tri in tessellate_polygon(loops):
            part.bm.faces.new([verts[i] for i in tri]).material_index = mark
        yield part


def build():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    for name, color in materials:
        m = bpy.data.materials.new(name)
        m.diffuse_color = [*(v/255 for v in bytes.fromhex(color)), 1]
        palette.append(m)
    data = bytearray(b"LIM1")
    for group in [bars, plates, hand_weights, racks, stack, accessories, stamps]:
        for part in group():
            data.extend(part.finish())
    dest = Path(sys.argv[sys.argv.index("--")+1])
    dest.write_bytes(data)
    print(f"{dest.name}: {len(data)} bytes, {len(gzip.compress(data, compresslevel=9, mtime=0))} gzip")
    print(hashlib.sha256(data).hexdigest())


palette = []
build()
