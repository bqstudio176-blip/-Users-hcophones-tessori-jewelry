# {{BRAND_NAME}}: video production

This project belongs to one client, {{BRAND_NAME}} (`{{BRAND_ID}}`). It produces video with
MOTION LAB CORE, pinned to a version in `vendor/`.

## Before any video
Read, in this order: `BRAND/BRAND_DNA.md`, `BRAND/BRAND_GUIDELINES.md`,
`BRAND/BRAND_MOTION_GUIDELINES.md`, `BRAND/BRAND_CONFIG.json`,
`BRAND/BRAND_ASSETS_INVENTORY.md`, `BRAND/PENDING_BRAND_DECISIONS.md`.
They are the only source of truth. If something is missing or contradictory, say so and ask.
Never fill a gap with an invention, a default, or another client's identity.

## Hard rules
- Work only inside this folder. Never read, copy or mention another brand project.
- Colours come from `theme.color(name)` and families from `theme.font(role)`. No literals.
- On-screen copy lives in `project.json` and cites its source. Never invent facts, quotes or results.
- Every frame must be reproducible: no `Math.random`, no clocks.
- `APPROVAL.json` records the client's decision. Never run `motion-lab approve` unless the
  client has said, in this conversation, that they approve this version.

## Pipeline
1. Brand context. 2. Brief. 3. Concept. 4. Storyboard and narration script in `project.json`; `narrate` before animating. 5. Art direction.
6. Assets. 7. Scenes. 8. Animation. 9. `preview`. 10. `master`, which runs quality control; look at the
contact sheet too. 11. The client reviews `OUTPUT/previews/`. 12. `approve`, then `final`.
13. Delivery from `OUTPUT/final/`.

Copy `TEMPLATES/production` to start one. Commands: `npx motion-lab --help`.
Choose the technique each scene needs. Do not carry a formula from one video to the next.
Engine reference: `node_modules/@motion-lab/core/documentation/ENGINE.md` and `AUDIO.md`.
