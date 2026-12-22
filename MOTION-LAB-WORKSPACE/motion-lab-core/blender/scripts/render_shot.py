"""Renders one shot described by job.json. Runs in Blender or in Python with bpy.

A shot script exposes build(ctx) and returns nothing. It places objects and
describes motion with ctx.bake(obj, fn), where fn receives seconds.
"""
import importlib.util
import json
import os
import sys
import time
import unicodedata

import bpy

job = json.load(open(sys.argv[sys.argv.index("--") + 1], encoding="utf-8"))
sys.path.insert(0, job["core"])

from lighting import rigs  # noqa: E402
from materials import library  # noqa: E402
from scenes import builders  # noqa: E402


def log(*a):
    print("[shot]", *a, flush=True)


class Context:
    def __init__(self):
        self.params = job["params"]
        self.fps = job["fps"]
        self.frames = job["frameCount"]
        self.duration = self.frames / self.fps
        self.scene = bpy.context.scene
        self.builders, self.rigs, self.library = builders, rigs, library

    def word(self, text, nth=1, end=False):
        """Second at which the narrator says a word, counted from the start of the shot."""
        def plain(v):
            v = unicodedata.normalize("NFD", v.lower())
            return "".join(c for c in v if c.isalnum())
        hits = [w for w in job["words"] if plain(w["text"]) == plain(text)]
        if len(hits) < nth:
            raise KeyError(f'the narration of this shot does not say "{text}" {nth} time(s)')
        return hits[nth - 1]["end" if end else "start"]

    def font(self, role, weight=None, italic=False):
        """Path of an approved font file, by the brand's own role name."""
        try:
            family = job["fonts"][role]
        except KeyError:
            raise KeyError(f'"{role}" is not a font role of this brand ({", ".join(job["fonts"])})') from None
        for f in job["faces"]:
            if f["family"] == family and f["style"] == ("italic" if italic else "normal") and weight in (None, f["weight"]):
                return f["file"]
        raise KeyError(f"{family} {weight} {'italic' if italic else ''} has no font file")

    def emission(self, color, strength, label=None):
        """Light-emitting surface. Returns the material and the socket that sets its strength."""
        mat = library.surface("satin", self.hex(color), label=label or f"light {color}")
        node = next(n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
        node.inputs["Base Color"].default_value = (0, 0, 0, 1)
        node.inputs["Emission Color"].default_value = self.linear(color)
        node.inputs["Emission Strength"].default_value = strength
        return mat, node.inputs["Emission Strength"]

    def animate(self, target, attr, fn):
        """fn(seconds) -> value, for light energies, sockets and curve factors."""
        for f in range(-1, self.frames + 1):
            setattr(target, attr, fn(f / self.fps))
            target.keyframe_insert(attr, frame=f)

    def hex(self, name):
        try:
            return job["palette"][name]
        except KeyError:
            raise KeyError(f'"{name}" is not in the brand palette ({", ".join(job["palette"])})') from None

    def linear(self, name):
        return library.hex_to_linear(self.hex(name))

    def surface(self, kind, color, **overrides):
        return library.surface(kind, self.hex(color), label=f"{kind} {color}", **overrides)

    def bake(self, obj, fn, start=-1, end=None):
        """fn(seconds) -> dict of location / rotation_euler / scale / any numeric data path.

        Keys are written on every frame, so the .blend plays back and motion blur
        sees true velocities. One frame of handle on each side covers the shutter.
        """
        for f in range(start, (self.frames if end is None else end) + 1):
            for path, value in fn(f / self.fps).items():
                owner, _, attr = path.rpartition(".")
                target = obj.path_resolve(owner) if owner else obj
                setattr(target, attr, value)
                target.keyframe_insert(attr, frame=f)

    def camera(self, fn, fstop=None):
        """fn(seconds) -> position, target, focal (mm), and focus distance or None."""
        data = bpy.data.cameras.new("Camera")
        cam = bpy.data.objects.new("Camera", data)
        self.scene.collection.objects.link(cam)
        self.scene.camera = cam
        data.sensor_fit = "VERTICAL"
        data.sensor_height = 36
        if fstop:
            data.dof.use_dof = True
            data.dof.aperture_fstop = fstop
        last = None
        for f in range(-1, self.frames + 1):
            c = fn(f / self.fps)
            cam.location = c["position"]
            rigs.aim(cam, c["target"])
            if last is not None:
                cam.rotation_euler.make_compatible(last)
            last = cam.rotation_euler.copy()
            data.lens = c.get("focal", 50)
            cam.keyframe_insert("location", frame=f)
            cam.keyframe_insert("rotation_euler", frame=f)
            data.keyframe_insert("lens", frame=f)
            if fstop:
                data.dof.focus_distance = c.get("focus") or (cam.location - rigs.Vector(c["target"])).length
                data.dof.keyframe_insert("focus_distance", frame=f)
        return cam


def configure(scene):
    r = scene.render
    r.engine = "CYCLES"
    r.resolution_x, r.resolution_y, r.resolution_percentage = job["width"], job["height"], 100
    r.fps = job["fps"]
    r.film_transparent = job["transparent"]
    r.use_motion_blur = job["motionBlur"]
    r.motion_blur_shutter = 0.5
    r.use_persistent_data = True
    r.image_settings.file_format = "PNG"
    r.image_settings.color_mode = "RGBA" if job["transparent"] else "RGB"
    r.image_settings.color_depth = "8"
    r.dither_intensity = 1.0
    scene.frame_start, scene.frame_end = 0, job["frameCount"] - 1
    c = scene.cycles
    c.samples = job["samples"]
    c.use_adaptive_sampling = True
    c.adaptive_threshold = job["noiseThreshold"]
    c.use_denoising = True
    c.denoiser = "OPENIMAGEDENOISE"
    c.denoising_input_passes = "RGB_ALBEDO_NORMAL"
    c.denoising_prefilter = job["prefilter"]
    c.max_bounces, c.diffuse_bounces, c.glossy_bounces = 8, 3, 4
    c.sample_clamp_indirect = 6
    c.caustics_reflective = c.caustics_refractive = False
    # Standard keeps brand colours at their documented values. AgX and Filmic shift them.
    scene.display_settings.display_device = "sRGB"
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    try:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        for kind in ("OPTIX", "CUDA", "METAL", "HIP", "ONEAPI"):
            try:
                prefs.compute_device_type = kind
            except TypeError:
                continue
            prefs.get_devices()
            gpus = [d for d in prefs.devices if d.type == kind]
            if gpus:
                for d in prefs.devices:
                    d.use = d.type == kind
                c.device = "GPU"
                log("GPU", kind, gpus[0].name)
                break
    except (KeyError, AttributeError):
        pass


bpy.ops.wm.read_factory_settings(use_empty=True)
ctx = Context()
configure(ctx.scene)
module_spec = importlib.util.spec_from_file_location("shot", job["script"])
module = importlib.util.module_from_spec(module_spec)
module_spec.loader.exec_module(module)
module.build(ctx)
# The light tree pays off with many lights; with a studio rig it only adds about 25% render time.
ctx.scene.cycles.use_light_tree = sum(o.type == "LIGHT" for o in ctx.scene.objects) > 12
if ctx.scene.camera is None:
    raise RuntimeError("build(ctx) did not create a camera: call ctx.camera()")
if job["source"]:
    bpy.ops.wm.save_as_mainfile(filepath=job["source"], compress=True)

wanted = job["only"] if job["only"] is not None else range(job["frameCount"])
started, done = time.time(), 0
for f in wanted:
    path = os.path.join(job["out"], f"{f:04d}.png")
    if not job["force"] and os.path.exists(path) and os.path.getsize(path):
        continue
    ctx.scene.frame_set(f)
    # Written under another name first, so an interrupted frame is never mistaken for a finished one.
    ctx.scene.render.filepath = os.path.join(job["out"], f"partial-{f:04d}.png")
    bpy.ops.render.render(write_still=True)
    os.replace(ctx.scene.render.filepath, path)
    done += 1
    log(f"frame {f} ({done}) {(time.time() - started) / done:.1f}s/frame")
log("done", done, "frames")
