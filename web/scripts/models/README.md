# Making the ready-made 3D models

These run on a developer's machine, never in the app or its build.

    pip install bpy==5.3.1                      # Blender as a Python module, Python 3.13
    python human.py human_base_meshes_bundle.blend OUT
    npm install --prefix TOOLS @gltf-transform/core@4 @gltf-transform/extensions@4 @gltf-transform/functions@4 meshoptimizer
    TOOLS=TOOLS node pack.mjs OUT/human-skeleton ../../public/visuals/models/human-skeleton.glb
    TOOLS=TOOLS node pack.mjs OUT/human-skull ../../public/visuals/models/human-skull.glb

- `human.py` opens the bundle (scripts inside it are never run), cuts it into bones and names them.
- `skull_bones.py` says which bone each face of the skull belongs to.
- `pack.mjs` simplifies and compresses. Borders between neighbouring bones are kept, so no gaps open.

Then run `node --test tests/prepared-models.test.mjs` from `web/`, and look at the result in the app.
