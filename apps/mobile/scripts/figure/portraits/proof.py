"""CPU contact sheets from the Blender meshes and the stage's face paint."""

import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path

os.environ.update(LIBGL_ALWAYS_SOFTWARE="1", LP_NUM_THREADS="4", OPENBLAS_NUM_THREADS="1")

import asset
import moderngl as gl
import numpy as np
from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).resolve().parent
ROOT = Path(sys.argv[1])
BEFORE, HAIR = asset.read()
REFINED, EDGES = asset.refine(BEFORE)
ATTRS, _ = asset.attributes(EDGES)
MODELS = np.load(ROOT / "models.npz")
STYLES = list(HAIR)
BG = "#ebe9e5"
INK = "#2e3235"
TEAL = "#166762"

VERTEX = """
#version 330
in vec3 p, n, original;
uniform mat3 view;
uniform vec3 centre;
uniform float scale;
out vec3 point, normal, rest;
void main() {
    point = view*(p-centre);
    normal = view*n;
    rest = original;
    gl_Position = vec4(point.xy*scale, -point.z/360., 1.);
}
"""

POST = """
#version 330
uniform sampler2D rgb, depth;
uniform float size;
out vec4 frag;
void main() {
    vec2 uv = gl_FragCoord.xy / textureSize(rgb, 0);
    vec4 c = texture(rgb, uv);
    if (c.a==0.) { frag=c; return; }
    float z = texture(depth, uv).x;
    float start = fract(sin(dot(uv, vec2(912.11,37.7)))*1473.)*6.283;
    float occ = 0.;
    for(int i=0; i<32; i++) {
        float a = start+2.39996*i;
        float r = 1.+float(i)*.69;
        vec2 dir = vec2(cos(a),sin(a));
        float dz = (z-texture(depth, uv + r*dir/size).x)*720.;
        occ += smoothstep(.25,2.,dz/r)*(1.-smoothstep(12.,48.,dz))*(1.-smoothstep(4.,8.,dz/r));
    }
    frag = vec4(c.rgb*(1.-.84*occ/32.),c.a);
}
"""


def program():
    ctx = gl.create_context(standalone=True, backend="egl", libegl="libEGL.so.1", libgl="libGL.so.1")
    print(ctx.info["GL_RENDERER"])
    paint = (asset.BODY / "face-glsl.ts").read_text().split("export const PAINT = `")[1].split("`;")[0]
    src = "#version 330\n" + paint.replace("${FACE_SIZE}", "13") + (HERE / "studio.glsl").read_text()
    model = ctx.program(vertex_shader=VERTEX, fragment_shader=src)
    post = ctx.program(
        vertex_shader="""#version 330
        void main(){ gl_Position = vec4(gl_VertexID==1 ? 3. : -1., gl_VertexID==2 ? 3. : -1.,0.,1.); }
    """,
        fragment_shader=POST,
    )
    return ctx, model, post


CTX, MODEL, FILTER = program()


def rgb(color):
    return tuple(v / 255 for v in bytes.fromhex(color.lstrip("#")))


def ease(a, b, t):
    u = np.clip((t - a) / (b - a), 0, 1)
    return u * u * (3 - 2 * u)


def reshape(p, female, study, nose):
    x, y, z = p.T
    q = p.copy()
    if study:
        width, length, projection = nose
        area = np.exp(-((x / 21) ** 2)) * ease(40, 78, z) * ease(-59, -44, y) * ease(9, -31, y)
        q[:, 0] *= 1 + width * area
        q[:, 1] -= length * area
        q[:, 2] += projection * area
    else:
        # plainFace and warp on main.
        a, b, c, d, e, f = (-0.15, -0.15, 0.1, -0.2, -0.15, -0.2) if female else (0.3, 0.35, 0, 0.1, 0.35, 0.1)
        front = ease(-60, 20, z)
        head = ease(-145, -105, y)
        jaw = ease(-15, -90, y) * head * front
        cheek = np.exp(-(((y + 32) / 26) ** 2)) * front
        area = np.exp(-((x / 17) ** 2)) * ease(-62, -38, y) * ease(15, -28, y) * ease(75, 105, z)
        q[:, 0] *= (1 + a * 0.17 * jaw + c * 0.09 * cheek) * (1 + e * 0.45 * area)
        q[:, 1] -= d * 8 * area + b * 13 * ease(-40, -115, y) * head * front
        q[:, 2] += f * 10 * area
    return q


def paint(female, study, eye, brow, mouth, beard, marks):
    eyes = [
        ([14.5, 1.2], [-1.5, 8, 7.5, 1.5], [-1.5, -6, -5.5, 1.5]),
        ([13, 2], [0, 9, 8, 0], [0, -7, -7, 0]),
        ([15, 0.8], [-1, 5, 6, 1], [-1, -4, -4, 1]),
        ([15, 1], [-3, 6.5, 9.5, 5], [-3, -6.5, -3, 5]),
    ]
    (width, rounding), up, low = eyes[eye]
    curves = [
        [-1, 2.6, 3.8, -1.2] if female else [-1, 1.8, 2.6, -1.2],
        [-1, 5, 8, -2],
        [0, 0, 1, 0],
        [-3, 1, 6, 2],
    ]
    thick = [1.5, 1.8, 0.6] if female else [2.5, 2.9, 1.1]
    mouths = [
        (
            [20 if female else 22, 0, 0],
            [0, -0.4, -0.6, 2],
            [4.6, 6.6, 1.5, 0.75] if female else [4, 6, 1.4, 0.55],
        ),
        ([25, 0, 0], [-2, -2, 1, 5], [4, 6, 1.5, 0.7]),
        ([27, 8, 0.95], [-1, -1, 0.5, 5], [3, 4, 1, 0.55]),
        ([22, 0, 0], [0, -0.8, 0, 1], [6.5, 9, 2.4, 0.85]),
    ]
    dimensions, line, lips = mouths[mouth]
    if study:
        thick = [v * 1.18 for v in thick]
        if not brow:
            curves[0] = [-1, 4, 5, -2] if female else [-2, 1, 4, -1]
        if not eye:
            if female:
                up = [-2, 10, 9.5, 2.7]
                width = 16.4
                low = [-2, -7.2, -6, 2.7]
            else:
                up = [-1, 6.3, 6.8, 1]
                low = [-1, -5, -5, 1]
        if not mouth:
            line = [-0.5, -0.7, 1, 3.1]
            dimensions[0] += 4 if female else 2
            lips[3] = 0.72 if female else 0.56
        if beard[1]:
            dimensions[0] = min(dimensions[0], 19)
    return [
        (31, 0, width, rounding),
        up,
        low,
        [0.6, 1.45 if study and female else 1.3, 2.6, 0.35],
        [6.6 if study and female else 5.8, 0, 0.4, 0],
        [33, (19 if female else 15) if study else 17, 15.5 if female else 16.5, 1],
        curves[brow],
        [*thick, 0],
        [-73, *dimensions],
        line,
        lips,
        beard,
        [*marks, 0 if study else 0.7, 0],
    ]


def spectacles(kind, female, study):
    # Generate one frame, including the hinge and the bridge. Rims are
    # superellipses, so round and square share the same attachment points.
    points, normals, triangles = [], [], []

    def tube(path, radius, closed=False):
        path = np.asarray(path)
        first = len(points)
        directions = np.roll(path, -1, 0) - np.roll(path, 1, 0) if closed else np.gradient(path, axis=0)
        for p, d in zip(path, directions):
            d = d / np.linalg.norm(d)
            v = np.cross(d, [0, 0, 1] if abs(d[2]) < 0.85 else [0, 1, 0])
            v /= np.linalg.norm(v)
            for a in np.arange(5) * 2 * np.pi / 5:
                n = np.cos(a) * v + np.sin(a) * np.cross(d, v)
                points.append(p + radius * n)
                normals.append(n)
        for i in range(len(path) - int(not closed)):
            k, l = first + 5 * i, first + 5 * ((i + 1) % len(path))
            for j in range(5):
                u = (j + 1) % 5
                triangles.extend([(k + j, k + u, l + j), (l + j, k + u, l + u)])

    def curve(t):
        return np.sign(t) * abs(t) ** (0.48 if kind == 2 else 1)

    z = 116 - (3 if study and female else 0)
    for sign in [-1, 1]:
        rim = []
        for a in np.arange(28) * np.pi / 14:
            x = 34 + 24 * curve(np.cos(a))
            rim.append([sign * x, (17 if kind == 2 else 22) * curve(np.sin(a)), z - 0.006 * x * x])
        tube(rim, 2.7 if kind == 2 else 1.85, True)
        tube(
            [
                [sign * 57, 4, z - 20],
                [sign * 66, 5, 90],
                [sign * 78, 6, 61],
                [sign * 84, 6, 20],
                [sign * 84, 4, -6],
                [sign * 82, -6, -22],
            ],
            2,
        )
    tube([[x, 5 - x * x * 0.025, z + 1 - 0.015 * x * x] for x in np.linspace(-11, 11, 7)], 2)
    return np.array(points), np.array(normals), np.array(triangles)


def draw(p, n, tri, material, rest=None):
    if not len(tri):
        return
    attrs = np.column_stack((p, n, p if rest is None else rest)).astype("f4")
    v = CTX.buffer(attrs)
    ix = CTX.buffer(tri.astype("i4"))
    vao = CTX.vertex_array(MODEL, [(v, "3f 3f 3f", "p", "n", "original")], ix)
    MODEL["material"] = material
    vao.render()
    vao.release()
    ix.release()
    v.release()


def posed(p, n, bones, side, head_only=False):
    # The shader blends the same four matrices. The two halves exchange
    # the 19 left/right bone pairs, keeping the five centre bones.
    if head_only:
        m = bones[3:4]
    else:
        ids = ATTRS[: len(p), :4].astype(int)
        if side < 0:
            ids = np.where(ids < 5, ids, np.where(ids < 24, ids + 19, ids - 19))
        weights = ATTRS[: len(p), 4:8] / 255
        m = np.einsum("ij,ijkl->ikl", weights, bones[ids])
    rotation = m[:, :3, :3]
    return (
        np.einsum("ijk,ik->ij", rotation, p + asset.ORIGIN) + 1000 * m[:, :3, 3],
        np.einsum("ijk,ik->ij", rotation, n),
    )


def portrait(
    female,
    study,
    style="bare",
    angle=0,
    size=320,
    span=308,
    skin="dca17c",
    hair="50322a",
    iris="593320",
    eye=0,
    brow=0,
    mouth=0,
    beard=(0, 0, 0, 0),
    marks=(0, 0),
    nose=(0, 0, 0),
    glasses=0,
    pose=None,
    centre=None,
):
    res = (size * 2, size * 2)
    color = CTX.texture(res, 4)
    depth = CTX.depth_texture(res)
    depth.compare_func = ""
    color.repeat_x = color.repeat_y = depth.repeat_x = depth.repeat_y = False
    target = CTX.framebuffer([color], depth)
    target.use()
    CTX.enable_only(gl.DEPTH_TEST)
    target.clear()
    a = np.radians(angle)
    s, c = np.sin(a), np.cos(a)
    MODEL["view"].write(np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]], "f4"))
    MODEL["centre"] = centre or (0, -12 if span > 315 else -3, -13)
    MODEL["scale"] = 2 / span
    MODEL["tint"] = rgb(skin)
    MODEL["uIris"] = rgb(iris)
    MODEL["uHairInk"] = rgb(hair)
    MODEL["study"] = study
    MODEL["style"] = STYLES.index(style) if style in STYLES else -1
    MODEL["uFace"].write(np.array(paint(female, study, eye, brow, mouth, beard, marks), "f4"))
    original, n, t = (REFINED if study else BEFORE)[int(female)]
    p = original
    if study:
        p, n = np.hsplit(MODELS[f"head{int(female)}"], 2)
    p = reshape(p, female, study, nose)
    zones = ATTRS[t[:, 0], 9]
    for side in [1, -1]:
        mirror = [side, 1, 1]
        pp, nn = p * mirror, n * mirror
        if pose is not None:
            pp, nn = posed(pp, nn, pose, side)
        for zone, mat in [(0, 0), (1, 5), (2, 4)]:
            draw(pp, nn, t[zones == zone], mat, original * mirror)
    if style != "bare":
        if study:
            p, n = np.hsplit(MODELS[style], 2)
            p = asset.vault(p, female)
            t, hat = MODELS[style + "_tri"], int(MODELS[style + "_cloth"])
        else:
            p, n, t, hat = HAIR[style]
        rest = p
        if pose is not None:
            p, n = posed(p, n, pose, 1, True)
        draw(p, n, t[: len(t) - hat], 1, rest)
        draw(p, n, t[len(t) - hat :], 2)
    if glasses:
        draw(*spectacles(glasses, female, study), 3)
    CTX.enable_only(0)
    output = CTX.simple_framebuffer(res, components=4)
    output.use()
    color.use(0)
    depth.use(1)
    FILTER["rgb"], FILTER["depth"], FILTER["size"] = 0, 1, span
    quad = CTX.vertex_array(FILTER, [])
    quad.render(vertices=3)
    img = Image.frombytes("RGBA", res, output.read(components=4)).transpose(Image.Transpose.FLIP_TOP_BOTTOM)
    for obj in (quad, target, color, depth, output):
        obj.release()
    return img.resize((size, size), Image.Resampling.LANCZOS)


def label(image, x, y, text, size=21, bold=False, color=INK, anchor="lm"):
    font = ImageFont.truetype("DejaVuSans" + ("-Bold" if bold else "") + ".ttf", size)
    ImageDraw.Draw(image).text((x, y), text, color, font=font, anchor=anchor)


def sheet(title, columns, rows, cells, size, margin=158):
    width = margin + len(columns) * size + 30
    page = Image.new("RGB", (width, 112 + len(rows) * (size + 14) + 14), BG)
    label(page, 30, 38, title, 29, True)
    for i, col in enumerate(columns):
        label(page, margin + (i + 0.5) * size, 87, col, 19, True, TEAL if "Study" in col else INK, "mm")
    for j, row in enumerate(rows):
        y = 112 + j * (size + 14)
        label(page, 30, y + size / 2, row, 19, True, TEAL if "Study" in row else INK)
        for i in range(len(columns)):
            x = margin + i * size
            pic = cells(i, j)
            page.paste(pic, (x, y), pic)
        ImageDraw.Draw(page).line((30, y + size + 6, width - 30, y + size + 6), "#d2d0ca")
    return page


def heads():
    size = 420
    page = sheet(
        "Head shape   /   no hair",
        ["Front", "Three-quarter", "Profile", "Back"],
        ["Male · Main", "Male · Study", "Female · Main", "Female · Study"],
        lambda i, j: portrait(j >= 2, j % 2, angle=[0, 39, 90, 180][i], size=size),
        size,
        210,
    )
    page.save(ROOT / "heads.png")


def portraits():
    pair = Image.new("RGB", (1440, 780), BG)
    for i, name in enumerate(("Male", "Female")):
        face = portrait(i, True, size=720, span=290)
        pair.paste(face, (720 * i, 60), face)
        label(pair, 360 + i * 720, 42, name, 25, True, anchor="mm")
        hero = portrait(
            i,
            True,
            "bun" if i else "part",
            -22 if i else -29,
            960,
            399 if i else 365,
            skin="dca17c" if i else "ba805e",
            hair="6a3725" if i else "352522",
            iris="526a50" if i else "644227",
        )
        page = Image.new("RGB", hero.size, BG)
        page.paste(hero, (0, 0), hero)
        page.save(ROOT / (name.lower() + ".png"))
    pair.save(ROOT / "pair.png")


def cuts():
    for name, styles in (("hair-a", STYLES[:7]), ("hair-b", STYLES[7:])):
        size = 288

        def cell(i, j, styles=styles, size=size):
            key = styles[j]
            angle = {"tail": 79, "bun": 50, "part": -27, "braids": 54, "cap": 47}.get(key, 29)
            return portrait(
                i >= 2, i % 2, key, angle, size, 424 if key in ("bun", "tail", "afro", "cap", "long") else 360
            )

        page = sheet(
            "Hair and hats",
            ["Male · Main", "Male · Study", "Female · Main", "Female · Study"],
            [key.title() for key in styles],
            cell,
            size,
        )
        page.save(ROOT / (name + ".png"))


CAST = [
    {
        "style": "part",
        "skin": "955d40",
        "hair": "2b201f",
        "nose": (0.26, 2, 2),
        "eye": 2,
        "brow": 2,
        "beard": (0, 1, 1, 1),
        "glasses": 2,
    },
    {
        "style": "bun",
        "skin": "f0bc99",
        "hair": "93462d",
        "iris": "557a48",
        "marks": (1, 0.28),
        "nose": (-0.16, -2, -2),
        "eye": 3,
        "mouth": 1,
        "brow": 1,
    },
    {
        "style": "curls",
        "skin": "653e2d",
        "hair": "251919",
        "eye": 1,
        "mouth": 3,
        "nose": (0.38, 0, -2),
        "brow": 3,
    },
    {"style": "bob", "skin": "d69970", "hair": "322322", "eye": 2, "glasses": 1, "mouth": 2, "marks": (0, 0.7)},
    {
        "style": "buzz",
        "skin": "dda27b",
        "hair": "634c41",
        "eye": 3,
        "brow": 3,
        "beard": (1, 1, 0, 0),
        "nose": (-0.12, 4, 4),
        "iris": "537e94",
    },
    {
        "style": "braids",
        "skin": "915535",
        "hair": "221c1a",
        "mouth": 3,
        "eye": 1,
        "brow": 1,
        "nose": (0.3, -2, -1),
    },
]


def mixed():
    size = 338

    def cell(i, j):
        index = (j // 2) * 3 + i
        return portrait(
            index % 2, j % 2, angle=[15, -24, 6, 24, -12, 36][index], size=size, span=368, **CAST[index]
        )

    sheet("Mixed faces   /   same paint choices", ["", "", ""], ["Main", "Study"] * 2, cell, size, 123).save(
        ROOT / "mixed.png"
    )


def small():
    page = Image.new("RGB", (926, 480), BG)
    label(page, 32, 39, "Picker tiles   /   72 px", 24, True)
    label(page, 32, 302, "Friends   /   about 18 px across the head", 24, True)
    for j, text in enumerate(["Main", "Study"]):
        for y in [102 + j * 98, 367 + j * 65]:
            label(page, 32, y, text, 18, True, TEAL if j else INK)
        for i, look in enumerate(CAST):
            pic = portrait(i % 2, j, angle=9, span=370, **look)
            for w, y in [(72, 102 + j * 98), (40, 367 + j * 65)]:
                tile = pic.resize((w, w), Image.Resampling.LANCZOS)
                page.paste(tile, (195 + 123 * i - w // 2, y - w // 2), tile)
    page.save(ROOT / "small.png")


def reverse():
    keys = ["bob", "long", "buzz", "braids", "scarf"]
    page = sheet(
        "Back and nape",
        ["Male · Main", "Male · Study", "Female · Main", "Female · Study"],
        [k.title() for k in keys],
        lambda i, j: portrait(i >= 2, i % 2, keys[j], 165, 292, 386),
        292,
    )
    page.save(ROOT / "reverse.png")


def bends():
    poses = json.loads(subprocess.check_output(["node", HERE / "poses.mjs"]))

    def cell(i, j):
        move = "crunch" if j else "hinge"
        pose = np.array(poses[move]).reshape(-1, 4, 4).transpose(0, 2, 1)
        return portrait(
            not j,
            i,
            "bare" if j else "tail",
            72 if j else 90,
            492,
            595 if j else 525,
            pose=pose,
            centre=(0, 235, -55) if j else (0, 1155, 435),
        )

    sheet(
        "Current motion   /   no physics change", ["Main", "Study"], ["Hip hinge", "Crunch"], cell, 492, 162
    ).save(ROOT / "bends.png")


def flat():
    """Historical comparison only. This component isn't on main."""
    import cairosvg

    ref = "a6bd0f117d8aebb2dd8f0203833d4cadfb76675a:apps/mobile/src/stage/mini-paths.ts"
    data = subprocess.check_output(["git", "show", ref], cwd=asset.APP)
    assert (
        hashlib.sha256(data).hexdigest() == "3f7d81fd057a31fe3d875cb8a52dccf0d60f5f4af0544fada1e30cb89f976264"
    )
    shapes = re.findall(r'(?:body|top|shorts):\s*"([^"]+)"', data.decode())

    def cell(i, j):
        paths = "".join(
            f'<path d="{d}" fill="{fill}"/>'
            for d, fill in zip(shapes[i * 3 : i * 3 + 3], ["#ecaf84", "#385c76", "#242835"])
        )
        svg = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="4 29 32 32">{paths}</svg>'
        import io

        return Image.open(
            io.BytesIO(cairosvg.svg2png(bytestring=svg.encode(), output_width=468, output_height=468))
        )

    sheet("Flat male waist   /   archived draft, not on main", ["Front", "Back"], [""], cell, 468, 24).save(
        ROOT / "flat.png"
    )


if __name__ == "__main__":
    tasks = {f.__name__: f for f in (portraits, heads, cuts, mixed, small, reverse, bends, flat)}
    for task in sys.argv[2:] or [key for key in tasks if key != "flat"]:
        tasks[task]()
