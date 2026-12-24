"""blender -b --disable-autoexec --python build.py -- <source.blend> <figure-data.ts> <hair-data.ts> <body.bin>"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import bpy

import export
import hair
import mesh
import shape

source, *out = sys.argv[sys.argv.index("--") + 1 :][:4]
for ob in list(bpy.context.scene.objects):
    bpy.data.objects.remove(ob)
body = shape.build(source)
skin = mesh.Skin(body)
export.write(mesh.build(body), hair.grow(skin), mesh.face_marks(skin), *out)
