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


def lathe(name, profile, material=None, steps=72, axis="Z", sharp=35):
    """Turned object from (radius, height) points. Radius 0 closes it."""
    verts, faces, rings = [], [], []
    for r, z in profile:
        if r < 1e-6:
            rings.append([len(verts)])
            verts.append((0, 0, z))
        else:
            rings.append(list(range(len(verts), len(verts) + steps)))
            verts += [(r * math.cos(2 * math.pi * i / steps), r * math.sin(2 * math.pi * i / steps), z) for i in range(steps)]
    for a, b in zip(rings, rings[1:]):
        for i in range(steps):
            j = (i + 1) % steps
            face = [a[i % len(a)], a[j % len(a)], b[j % len(b)], b[i % len(b)]]
            face = list(dict.fromkeys(face))
            if len(face) > 2:
                faces.append(face)
    if axis == "Y":                              # height runs towards the viewer (-Y)
        verts = [(x, -z, y) for x, y, z in verts]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()
    obj = link(name, mesh, material)
    mesh.set_sharp_from_angle(angle=math.radians(sharp))
    return obj


def tube(name, points, radius, material=None, cyclic=False, resolution=3):
    """Round wire through points. data.bevel_factor_end draws it on."""
    data = bpy.data.curves.new(name, "CURVE")
    data.dimensions = "3D"
    data.bevel_depth = radius
    data.bevel_resolution = resolution
    data.use_fill_caps = True
    s = data.splines.new("POLY")
    s.points.add(len(points) - 1)
    for p, c in zip(s.points, points):
        p.co = (*c, 1)
    s.use_cyclic_u = cyclic
    s.use_smooth = True
    obj = bpy.data.objects.new(name, data)
    bpy.context.scene.collection.objects.link(obj)
    if material:
        data.materials.append(material)
    return obj


def empty(name, location=(0, 0, 0)):
    obj = bpy.data.objects.new(name, None)
    bpy.context.scene.collection.objects.link(obj)
    obj.location = location
    return obj


def phone(name, body, glass, screen=None, mark=None, w=0.78, h=1.6, d=0.085):
    """Generic handset standing in XZ, screen facing -Y. Origin at the centre of its bottom edge."""
    root = empty(name)
    shell = rounded_slab(f"{name} body", w, h, d, 0.12, body, bevel=0.02, steps=10)
    face = rounded_slab(f"{name} glass", w - 0.045, h - 0.045, 0.008, 0.1, glass, bevel=0.002, steps=10)
    parts = [shell, face]
    face.location.y = -d / 2 - 0.002
    if screen:
        lit = rounded_slab(f"{name} screen", w - 0.085, h - 0.085, 0.002, 0.085, screen, bevel=0, steps=10)
        lit.location.y = -d / 2 - 0.0075
        parts.append(lit)
    if mark:
        play = rounded_polygon(f"{name} mark", 3, 0.15, 0.004, 0.03, mark, bevel=0)
        play.location = (0.015, -d / 2 - 0.0105, 0)
        parts.append(play)
    for p in parts:
        p.location.z += h / 2
        p.parent = root
    root["parts"] = [p.name for p in parts]
    return root


def studio_lamp(name, metal, inner, bulb, height=3.0, radius=0.62):
    """Dome reflector on a stand. The head aims along -Y of its own pivot. Returns root, head, bulb object."""
    root = empty(name)
    parts = [lathe(f"{name} pole", [(0, 0), (0.028, 0), (0.028, height), (0, height)], metal, steps=24)]
    for k in range(3):
        a = 2 * math.pi * k / 3 + 0.5
        parts.append(tube(f"{name} leg {k}", [(0, 0, 0.72), (0.75 * math.cos(a), 0.75 * math.sin(a), 0.02)], 0.022, metal))
    parts.append(lathe(f"{name} collar", [(0, 0.62), (0.055, 0.62), (0.055, 0.8), (0, 0.8)], metal, steps=24))
    head = empty(f"{name} head", (0, 0, height))
    R = radius
    bowl = [(0.09, -0.34), (0.16, -0.33), (0.34, -0.24), (0.5, -0.08), (R, 0.2)]
    outer = lathe(f"{name} dome", [(0, -0.36)] + bowl + [(R + 0.015, 0.205), (R + 0.015, 0.225), (R - 0.012, 0.225)], metal, axis="Y", sharp=50)
    lining = lathe(f"{name} lining", [(0, -0.31)] + [(r - 0.02, z + 0.02) for r, z in bowl], inner, axis="Y", sharp=80)
    glow = lathe(f"{name} bulb", [(0, -0.3), (0.05, -0.28), (0.06, -0.2), (0.12, -0.1), (0.14, -0.02), (0.11, 0.07), (0.05, 0.115), (0, 0.125)], bulb, steps=40, axis="Y", sharp=80)
    for o in (outer, lining, glow):
        o.parent = head
    for o in parts:
        o.parent = root
    head.parent = root
    return root, head, glow


def stool(name, seat, metal, height=1.25, radius=0.42):
    root = empty(name)
    parts = [lathe(f"{name} seat", [(0, height - 0.1), (radius - 0.05, height - 0.1), (radius - 0.01, height - 0.08), (radius, height - 0.045), (radius - 0.012, height - 0.012), (radius - 0.06, height), (0, height - 0.012)], seat, sharp=60)]
    for k in range(4):
        a = math.pi / 4 + math.pi / 2 * k
        parts.append(tube(f"{name} leg {k}", [(radius * 0.62 * math.cos(a), radius * 0.62 * math.sin(a), height - 0.09), (radius * 1.02 * math.cos(a), radius * 1.02 * math.sin(a), 0.02)], 0.021, metal))
    ring = [(radius * 0.88 * math.cos(2 * math.pi * i / 64), radius * 0.88 * math.sin(2 * math.pi * i / 64), 0.42) for i in range(64)]
    parts.append(tube(f"{name} ring", ring, 0.015, metal, cyclic=True))
    for p in parts:
        p.parent = root
    return root


def tripod(name, metal, height=2.0):
    root = empty(name)
    parts = [lathe(f"{name} column", [(0, 0.7), (0.03, 0.7), (0.03, height - 0.1), (0.075, height - 0.09), (0.075, height), (0, height)], metal, steps=28)]
    for k in range(3):
        a = 2 * math.pi * k / 3 + math.pi / 2
        parts.append(tube(f"{name} leg {k}", [(0.03 * math.cos(a), 0.03 * math.sin(a), height * 0.62), (0.62 * math.cos(a), 0.62 * math.sin(a), 0.02)], 0.026, metal))
    for p in parts:
        p.parent = root
    return root


def camera_lens(name, metal, black, accent, glass, blades=9):
    """Photographic objective facing -Y, outer radius 1. Returns root and the iris
    blades: a blade's location.x is the radius of the opening (0.04 closed, 0.42 open)."""
    root = empty(name)
    parts = [
        lathe(f"{name} barrel", [(1.0, -1.4), (1.0, -0.12), (0.985, -0.09), (0.985, 0.0), (1.0, 0.03), (1.0, 0.16), (0.975, 0.19), (0.93, 0.19), (0.915, 0.17), (0.9, 0.02)], metal, 128, "Y"),
        lathe(f"{name} accent", [(0.898, 0.03), (0.872, 0.045), (0.866, 0.03), (0.866, 0.0)], accent, 128, "Y"),
        lathe(f"{name} step 1", [(0.866, 0.015), (0.8, 0.0), (0.79, -0.1), (0.74, -0.11), (0.73, -0.2)], black, 128, "Y"),
        lathe(f"{name} step 2", [(0.73, -0.2), (0.7, -0.2), (0.69, -0.3), (0.65, -0.31), (0.64, -0.42), (0.6, -0.43), (0.6, -1.0)], black, 128, "Y"),
        lathe(f"{name} back", [(0.6, -1.0), (0, -1.0)], black, 64, "Y"),
        lathe(f"{name} front glass", [(0.79, -0.06)] + [(0.79 * math.cos(a), -0.06 + 0.16 * math.sin(a)) for a in (math.pi / 2 * i / 12 for i in range(1, 12))] + [(0, 0.1)], glass, 128, "Y", sharp=80),
    ]
    # Each blade is a plate whose straight inner edge is one side of the opening. They overlap
    # like a fan, each tilted a little so that light separates them, and turn as they slide.
    iris = []
    for k in range(blades):
        turn = empty(f"{name} pivot {k}", (0, 0.5, 0))
        turn.rotation_euler = (0, -2 * math.pi * k / blades, 0)
        outline = [(0, -0.40), (0.0, 0.30), (0.10, 0.37), (0.34, 0.36), (0.55, 0.22), (0.58, 0.0), (0.5, -0.24), (0.26, -0.40)]
        n = len(outline)
        mesh = bpy.data.meshes.new(f"{name} blade {k}")
        lean = math.tan(math.radians(5))
        mesh.from_pydata([(x, y + z * lean, z) for y in (0, 0.007) for x, z in outline], [],
                         [list(range(n))[::-1], [n + i for i in range(n)]] + [[i, (i + 1) % n, n + (i + 1) % n, n + i] for i in range(n)])
        blade = link(f"{name} blade {k}", mesh, metal, smooth=False)
        blade.parent = turn
        blade.location.x = 0.4
        iris.append(blade)
        parts.append(turn)
    for p in parts:
        p.parent = root
    return root, iris


def sign(name, text, font_path, size, material, depth=0.05, align="CENTER", spacing=1.0):
    """Solid letters standing in XZ and facing -Y, set in the brand's own font file. Origin on the baseline."""
    data = bpy.data.curves.new(name, "FONT")
    data.body = text
    data.font = bpy.data.fonts.load(font_path, check_existing=True)
    data.size, data.align_x, data.space_character = size, align, spacing
    data.extrude, data.bevel_depth, data.resolution_u = depth / 2, min(depth * 0.12, size * 0.006), 6
    data.materials.append(material)
    obj = bpy.data.objects.new(name, data)
    bpy.context.scene.collection.objects.link(obj)
    obj.rotation_euler = (math.radians(90), 0, 0)
    return obj
