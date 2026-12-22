"""Geometry shared by scenes. Real meshes with bevels, never textured cards."""
import math
import bmesh
import bpy


def link(name, mesh, material=None, smooth=True):
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    if material:
        mesh.materials.append(material)
    if smooth:
        mesh.shade_smooth()
    return obj


def _outline(w, h, r, steps):
    pts = []
    for cx, cy, start in ((w / 2 - r, h / 2 - r, 0), (-w / 2 + r, h / 2 - r, 90), (-w / 2 + r, -h / 2 + r, 180), (w / 2 - r, -h / 2 + r, 270)):
        for i in range(steps + 1):
            a = math.radians(start + 90 * i / steps)
            pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    return pts


def _extrude(name, pts, depth, bevel, material, segments=4):
    """Prism standing in XZ, thickness along Y, origin at its centre."""
    bm = bmesh.new()
    face = bm.faces.new([bm.verts.new((x, -depth / 2, z)) for x, z in pts])
    out = bmesh.ops.extrude_face_region(bm, geom=[face])
    bmesh.ops.translate(bm, vec=(0, depth, 0), verts=[v for v in out["geom"] if isinstance(v, bmesh.types.BMVert)])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if bevel:
        rims = [e for e in bm.edges if abs(e.verts[0].co.y - e.verts[1].co.y) < 1e-6]
        bmesh.ops.bevel(bm, geom=rims, offset=bevel, segments=segments, profile=0.5, affect="EDGES")
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = link(name, mesh, material)
    mesh.set_sharp_from_angle(angle=math.radians(40))
    return obj


def rounded_slab(name, w, h, depth, radius, material=None, bevel=None, steps=12):
    return _extrude(name, _outline(w, h, radius, steps), depth, depth * 0.22 if bevel is None else bevel, material)


def rounded_polygon(name, sides, size, depth, radius, material=None, rotation=0.0, bevel=None, steps=8):
    """Regular polygon with rounded corners (3 sides = play symbol)."""
    pts = []
    inner = math.pi / sides
    for k in range(sides):
        a = rotation + 2 * math.pi * k / sides
        d = size - radius / math.cos(inner)
        cx, cy = d * math.cos(a), d * math.sin(a)
        for i in range(steps + 1):
            b = a - inner + 2 * inner * i / steps
            pts.append((cx + radius * math.cos(b), cy + radius * math.sin(b)))
    return _extrude(name, pts, depth, depth * 0.25 if bevel is None else bevel, material)


def cyclorama(material, width=60, front=-30, wall=14, height=30, radius=7, steps=24):
    """Seamless studio sweep: floor, curve, wall."""
    prof = [(front, 0.0), (wall - radius, 0.0)]
    prof += [(wall - radius + radius * math.sin(a), radius - radius * math.cos(a)) for a in (math.pi / 2 * i / steps for i in range(1, steps + 1))]
    prof.append((wall, height))
    verts = [(x, y, z) for x in (-width / 2, width / 2) for y, z in prof]
    n = len(prof)
    mesh = bpy.data.meshes.new("cyclorama")
    mesh.from_pydata(verts, [], [(i, n + i, n + i + 1, i + 1) for i in range(n - 1)])
    return link("cyclorama", mesh, material)
