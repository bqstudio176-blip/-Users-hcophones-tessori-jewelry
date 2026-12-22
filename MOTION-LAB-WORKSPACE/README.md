# MOTION LAB

Hybrid 2D and 3D video production, operated from Claude Code.

| Folder | What it is |
|---|---|
| `motion-lab-core/` | The engine. Knows nothing about any client |
| `brands/` | One independent project per client. **Ignored by this repository**: each has its own Git repository |
| `brands/brand-template/` | What a new brand starts from |
| `shared-tools/` | Setup, diagnosis, brand generator |

```bash
shared-tools/setup/setup.sh                                   # once per computer
node shared-tools/project-generation/create-brand.mjs my-brand --name "My Brand" --install
cd brands/my-brand && claude                                  # one Claude Code project per brand
```

Then: fill in `BRAND/`, add fonts, copy `TEMPLATES/production` to `PROJECTS/`, and
`npx motion-lab validate | blender | preview | master | approve | final`.
