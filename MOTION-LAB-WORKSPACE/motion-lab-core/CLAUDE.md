# MOTION LAB CORE

Shared, brand-neutral production engine. Read `documentation/ENGINE.md` before changing it.

- No client identity here, ever: no colours, families, names, logos or wording. A test enforces it.
  If a feature needs a colour or a font, it takes it as a parameter.
- Everything on screen is a function of the frame. No `Math.random`, clocks, or state carried between frames.
- Timing comes from `resolveTimeline()` for both picture and sound. Do not compute it elsewhere.
- Add a component when a second project needs it. Until then it lives in the project.
- After a change: `npm test`, then `npm run test:integration` (renders a real film, a few minutes).
- Brands pin a packed version. Bump `version` for any change that alters output, then upgrade each brand with
  `shared-tools/project-generation/create-brand.mjs --upgrade <folder>` and review its films again.
- A film that needs a narrator starts from the recorded voice. Read `documentation/AUDIO.md`. Never deliver one without it.
- Direct, then animate: every scene needs a subject, depth and a reason for its camera. Type alone is not a scene.
