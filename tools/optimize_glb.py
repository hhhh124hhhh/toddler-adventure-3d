"""
GLB 减面 + 贴图缩小（网页 hand model 用）

用法:
  /Applications/Blender.app/Contents/MacOS/Blender -b -P tools/optimize_glb.py -- \
    <in.glb> <out.glb> [target_faces=8000] [max_texture=1024]
"""
import sys
import bpy

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
src = argv[0]
dst = argv[1]
target_faces = int(argv[2]) if len(argv) > 2 else 8000
max_texture = int(argv[3]) if len(argv) > 3 else 1024

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)

meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH']
total_polys = sum(len(o.data.polygons) for o in meshes)
print(f"[optimize_glb] imported meshes={len(meshes)} polys={total_polys}")

for o in meshes:
    if len(o.data.polygons) <= target_faces:
        continue
    ratio = target_faces / len(o.data.polygons)
    mod = o.modifiers.new(name='Decimate', type='DECIMATE')
    mod.ratio = ratio
    mod.use_collapse_triangulate = True
    bpy.context.view_layer.objects.active = o
    bpy.ops.object.modifier_apply(modifier=mod.name)
    print(f"[optimize_glb] {o.name}: {len(o.data.polygons)} -> target {target_faces}")

for img in bpy.data.images:
    if not img.has_data:
        continue
    w, h = img.size
    if max(w, h) <= max_texture:
        continue
    scale = max_texture / max(w, h)
    nw = max(1, round(w * scale))
    nh = max(1, round(h * scale))
    print(f"[optimize_glb] image {img.name}: {w}x{h} -> {nw}x{nh}")
    img.scale(nw, nh)
    img.pack()

bpy.ops.object.select_all(action='SELECT')
bpy.ops.export_scene.gltf(
    filepath=dst,
    export_format='GLB',
    export_texcoords=True,
    export_normals=True,
    export_materials='EXPORT',
    export_image_format='AUTO',
    export_yup=True,
    use_selection=True,
)
print(f"[optimize_glb] wrote {dst}")
