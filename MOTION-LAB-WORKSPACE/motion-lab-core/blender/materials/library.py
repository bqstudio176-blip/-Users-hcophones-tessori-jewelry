"""Physical surfaces without colour. Names match src/materials/three.ts."""
import bpy

SURFACES = {
    "paper": {"Roughness": 0.92, "Sheen Weight": 0.15, "Specular IOR Level": 0.3},
    "satin": {"Roughness": 0.42, "Coat Weight": 0.25, "Coat Roughness": 0.35},
    "gloss": {"Roughness": 0.18, "Coat Weight": 1.0, "Coat Roughness": 0.05},
    "metal": {"Roughness": 0.26, "Metallic": 1.0},
    "brushed": {"Roughness": 0.42, "Metallic": 1.0, "Anisotropic": 0.8},
    "glass": {"Roughness": 0.04, "Transmission Weight": 1.0, "IOR": 1.46},
}


def hex_to_linear(value):
    """sRGB hex to scene-linear RGBA. Skipping this step is what makes brand colours look washed out."""
    out = []
    for i in (1, 3, 5):
        c = int(value[i:i + 2], 16) / 255
        out.append(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4)
    return (*out, 1.0)


def surface(name, color_hex, label=None, **overrides):
    mat = bpy.data.materials.new(label or f"{name}-{color_hex}")
    mat.use_nodes = True
    node = next(n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    node.inputs["Base Color"].default_value = hex_to_linear(color_hex)
    for key, value in {**SURFACES[name], **overrides}.items():
        node.inputs[key].default_value = value
    mat.diffuse_color = hex_to_linear(color_hex)
    return mat
