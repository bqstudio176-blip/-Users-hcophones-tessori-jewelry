# Engine reference

## How a film is described
`PROJECTS/<id>/project.json` is storyboard, timing, copy and cue sheet in one file
(`src/validation/schemas.ts` is the exact schema). `src/index.tsx` maps each scene id to a component.
Total length = sum of scene lengths - sum of transition overlaps, in whole frames.
Each scene is also its own composition, so it can be previewed alone.

## What is available (`@motion-lab/core`)
| Area | Exports |
|---|---|
| Brand | `useTheme()` gives `color(name)` and `font(role)`; `useScene()` gives the storyboard entry |
| Motion | `useClock()` (`t`, `tween`, `track`), `curves`, `springEase`, `useGsap` (frame-driven GSAP) |
| 2D | `DrawPath`, `morphPath`, `contourPath`, `DotField`, `Joint` (rigs), `PathMask`, `BarChart`, `LineChart`, `Ring` |
| Type | `KineticText` (char, word or line; mask; any motion function), `fitText`, `measure` |
| Camera | `Camera2D` + `Layer depth` (parallax), `handheld` |
| Particles | `ParticleField` (closed form: gravity, drag, turbulence, streaks) |
| 3D, Three.js | `ThreeStage`, `StudioRig`, `surface()`, `roundedSlab`, `ribbon`, `terrain` |
| 3D, Blender | `BlenderShot` plays frames rendered by `motion-lab blender` |
| Compositing | `Scrim`, `Vignette`, `Grain`, `DirectionalBlur`, `Grade`, `CameraMotionBlur`, `Trail` |
| Transitions | `whip`, `wipe`, `iris`, `slats`, `push`, `dissolve`, or `null` for a cut. Projects can add their own |
| Sound | Narration, score, effects, ducking, mastering, quality control. See `AUDIO.md` |
| 3D props | `phone`, `camera_lens` (working iris), `studio_lamp`, `stool`, `tripod`, `sign` (lit letters in the brand font), `lathe`, `tube` |
| Shot timing | Shots with `scenes` take their length from the storyboard; `ctx.word()`, `ctx.animate()`, `ctx.emission()`, `ctx.font()` |

## Blender or Three.js
Blender (Cycles) for products, metal, glass, soft shadow and depth of field. Three.js when the 3D must
react to the timeline or there are many variations to try. Both use the same surface names.

A shot is a Python file with `build(ctx)`, listed in `blender/shots.json`:
`ctx.surface(kind, colourName)`, `ctx.bake(obj, fn)`, `ctx.camera(fn, fstop)`, `ctx.builders`, `ctx.rigs`.
The view transform is Standard, so brand colours keep their values. Keep highlights below clipping:
clipped gold turns yellow. The `.blend` is saved in `renders/3d/`.
Render cost on CPU is mostly samples x pixels. Test with `--frames 0,60 --scale 0.5` first.

## Rendering
`draft` is half size, `review` full size, `master` full size from lossless frames (CRF 16, slow). See
`src/rendering/profiles.ts`. `master` ends with quality control: every frame decoded, frame count, format, BT.709 tags,
black or frozen picture, sync, loudness and true peak. `final` copies the approved master bit for bit.

## Findings
`error` stops every render of the project. `pending` is an open brand decision: it can be previewed, and the approval records it as accepted.
`warning` is information.
The source checks read text, not meaning. They catch literals and paths, not a colour computed at run time.

## Pinned versions
Node 22.24, Remotion 4.0.551, React 19.3.1, Three.js 0.188.0, GSAP 3.15.1, TypeScript 7.1.2, Zod 4.6.7,
Blender 5.3.1 (or `bpy` 5.3.1 with Python 3.13), FFmpeg 6.1.1. React stays below 19.4 because
React Three Fiber 9.8 requires it.

## Licences
Remotion is free for individuals and companies of up to 3 people; larger companies need a paid
licence (remotion.dev/license). Fonts, music and photos: record the licence in the brand's inventory.

## Limits
- No speech synthesis and no transcription. Voice is a recorded file.
- Ambience and effects are synthesised. Music must be supplied with its licence.
- Characters: `Joint` builds rigs; there is no ready-made character.
- Physical simulation: use Blender's own from a shot script. There is no wrapper.
