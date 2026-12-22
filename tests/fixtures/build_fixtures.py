"""Generates .blend fixtures headlessly for the Blender integration tests.

Usage:
    blender.exe --background --factory-startup --python build_fixtures.py -- --out <dir>

Creates (relative to <dir>):
    multi_object_packed.blend      3 mesh objects (one with a modifier) + packed texture
    external/external_texture.blend + external/textures/checker.png (relative path)
    missing/missing_texture.blend  references //textures/does_not_exist.png
    multi_scene.blend              two scenes with distinct objects
    empty_scene.blend              no geometry
    manifest.json                  summary of generated files
"""

import json
import os
import sys

import bpy

TEXTURE_SIZE = 8
CHECKER_COLORS = ((0.9, 0.2, 0.2, 1.0), (0.2, 0.2, 0.9, 1.0))


def parse_out_dir():
    args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    if len(args) != 2 or args[0] != "--out":
        raise SystemExit("usage: -- --out <dir>")
    return os.path.abspath(args[1])


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def checker_pixels(size):
    pixels = []
    for y in range(size):
        for x in range(size):
            pixels.extend(CHECKER_COLORS[(x + y) % 2])
    return pixels


def make_image(name):
    image = bpy.data.images.new(name, TEXTURE_SIZE, TEXTURE_SIZE, alpha=True)
    image.pixels = checker_pixels(TEXTURE_SIZE)
    return image


def textured_material(name, image):
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    tree = material.node_tree
    bsdf = next(node for node in tree.nodes if node.type == "BSDF_PRINCIPLED")
    tex = tree.nodes.new("ShaderNodeTexImage")
    tex.image = image
    tree.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    return material


def assign(obj, material):
    obj.data.materials.clear()
    obj.data.materials.append(material)


def save(path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=path, compress=False, relative_remap=True)


def save_png(image, path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    image.filepath_raw = path
    image.file_format = "PNG"
    image.save()


def build_multi_object_packed(out_dir):
    reset_scene()
    image = make_image("PackedChecker")
    image.pack()
    material = textured_material("PackedMat", image)
    bpy.ops.mesh.primitive_cube_add(location=(0, 0, 0))
    cube = bpy.context.active_object
    cube.name = "Cube"
    cube.modifiers.new("Bevel", "BEVEL")
    assign(cube, material)
    bpy.ops.mesh.primitive_uv_sphere_add(location=(3, 0, 0))
    sphere = bpy.context.active_object
    sphere.name = "Sphere"
    assign(sphere, material)
    bpy.ops.mesh.primitive_cone_add(location=(-3, 0, 0))
    cone = bpy.context.active_object
    cone.name = "Cone"
    path = os.path.join(out_dir, "multi_object_packed.blend")
    save(path)
    return path


def build_external_texture(out_dir):
    reset_scene()
    folder = os.path.join(out_dir, "external")
    texture_path = os.path.join(folder, "textures", "checker.png")
    image = make_image("ExternalChecker")
    save_png(image, texture_path)
    blend_path = os.path.join(folder, "external_texture.blend")
    bpy.ops.mesh.primitive_plane_add()
    plane = bpy.context.active_object
    assign(plane, textured_material("ExternalMat", image))
    save(blend_path)
    # Make the path explicitly relative and re-save.
    image.filepath = "//textures/checker.png"
    save(blend_path)
    return blend_path, texture_path


def build_missing_texture(out_dir):
    reset_scene()
    folder = os.path.join(out_dir, "missing")
    blend_path = os.path.join(folder, "missing_texture.blend")
    save(blend_path)
    image = bpy.data.images.new("MissingChecker", TEXTURE_SIZE, TEXTURE_SIZE)
    image.source = "FILE"
    image.filepath = "//textures/does_not_exist.png"
    bpy.ops.mesh.primitive_cube_add()
    cube = bpy.context.active_object
    assign(cube, textured_material("MissingMat", image))
    save(blend_path)
    return blend_path, os.path.join(folder, "textures", "does_not_exist.png")


def build_multi_scene(out_dir):
    reset_scene()
    first = bpy.context.scene
    first.name = "SceneA"
    bpy.ops.mesh.primitive_cube_add(location=(0, 0, 0))
    bpy.context.active_object.name = "CubeA"
    second = bpy.data.scenes.new("SceneB")
    mesh = bpy.data.meshes.new("ConeMesh")
    import bmesh

    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=12, radius1=1.0, radius2=0.0, depth=2.0)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new("ConeB", mesh)
    second.collection.objects.link(obj)
    path = os.path.join(out_dir, "multi_scene.blend")
    save(path)
    return path


def build_empty_scene(out_dir):
    reset_scene()
    path = os.path.join(out_dir, "empty_scene.blend")
    save(path)
    return path


def main():
    out_dir = parse_out_dir()
    os.makedirs(out_dir, exist_ok=True)
    external_blend, external_texture = build_external_texture(out_dir)
    missing_blend, missing_texture = build_missing_texture(out_dir)
    manifest = {
        "multiObjectPacked": build_multi_object_packed(out_dir),
        "externalTexture": external_blend,
        "externalTexturePng": external_texture,
        "missingTexture": missing_blend,
        "missingTexturePng": missing_texture,
        "multiScene": build_multi_scene(out_dir),
        "emptyScene": build_empty_scene(out_dir),
    }
    with open(os.path.join(out_dir, "manifest.json"), "w", encoding="utf-8") as handle:
        json.dump(manifest, handle, indent=2)
    print("FIXTURES_OK", json.dumps(manifest))


main()
