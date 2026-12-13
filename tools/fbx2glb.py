"""
Rodin FBX → 减面 → GLB（Blender headless）

Rodin 出的网格是 50 万面，对网页游戏太重（要进 APK/网页包）。
这里：
  1) 用 Decimate modifier 减到目标面数（保留 UV）
  2) 烘焙成单个 mesh
  3) 导出 GLB

贴图（diffuse/normal）在运行时由 characters.js 的 cleanCharacterMaterials 统一处理，
这里只保证 UV 正确、材质槽干净。

用法:
  /Applications/Blender.app/Contents/MacOS/Blender -b -P tools/fbx2glb.py -- <in.fbx> <out.glb> [target_faces]
"""
import sys
import bpy

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
src = argv[0]
dst = argv[1]
target_faces = int(argv[2]) if len(argv) > 2 else 30000

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=src)

meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH']
total_verts = sum(len(o.data.vertices) for o in meshes)
total_polys = sum(len(o.data.polygons) for o in meshes)
print(f"[fbx2glb] 导入 {len(meshes)} mesh: {total_verts} verts / {total_polys} polys")

# --- 减面 ---
for o in meshes:
    if len(o.data.polygons) <= target_faces:
        continue
    ratio = target_faces / len(o.data.polygons)
    mod = o.modifiers.new(name='Decimate', type='DECIMATE')
    mod.ratio = ratio
    mod.use_collapse_triangulate = True
    print(f"[fbx2glb] {o.name}: 减面 ratio={ratio:.4f}")

bpy.context.view_layer.update()

# 应用修改器（需要选中 + 激活）
for o in meshes:
    bpy.ops.object.select_all(action='DESELECT')
    o.select_set(True)
    bpy.context.view_layer.objects.active = o
    for m in list(o.modifiers):
        try:
            bpy.ops.object.modifier_apply(modifier=m.name)
        except Exception as e:
            print(f"[fbx2glb] modifier_apply 失败 {m.name}: {e}")

# 合并成一个 mesh（多 mesh 会让手部烘焙逻辑复杂）
if len(meshes) > 1:
    bpy.ops.object.select_all(action='DESELECT')
    for o in meshes:
        o.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    bpy.ops.object.join()
    meshes = [bpy.context.view_layer.objects.active]

total_polys = sum(len(o.data.polygons) for o in meshes)
total_verts = sum(len(o.data.vertices) for o in meshes)
print(f"[fbx2glb] 减面后: {total_verts} verts / {total_polys} polys")

# 清理材质槽里 FBX 带过来的垃圾材质，换成干净的
for o in meshes:
    o.data.materials.clear()
    print(f"[fbx2glb] 已清空材质槽（运行时统一套皮肤材质）")

import mathutils
mn = mathutils.Vector((1e9, 1e9, 1e9))
mx = mathutils.Vector((-1e9, -1e9, -1e9))
for o in meshes:
    for v in o.data.vertices:
        w = o.matrix_world @ v.co
        for i in range(3):
            mn[i] = min(mn[i], w[i])
            mx[i] = max(mx[i], w[i])
print(f"[fbx2glb] 尺寸={[round(x,4) for x in (mx-mn)]}")

bpy.ops.export_scene.gltf(
    filepath=dst,
    export_format='GLB',
    use_selection=False,
    export_apply=True,
    export_texcoords=True,
    export_normals=True,
    export_materials='EXPORT',
    export_yup=True,
)
print(f"[fbx2glb] 已写出 {dst}")
