# Ready-made 3D models

Real objects the Tutor shows as they are, instead of building them from shapes. Claude picks one by what it covers
(`scene.model` in `lib/server/claudeVisual.mjs`), `lib/models/` says what is in each file, `lib/preparedModels.mjs` reads
the request, and `components/visuals/Scene3D.js` loads the file the first time a student opens it.

| File | What | Source | Licence |
| --- | --- | --- | --- |
| `human-skeleton.glb` | An adult skeleton, 202 named parts | Human Base Meshes 1.4.1, Blender Studio (Paul Kotelevets) | CC0 1.0, stated inside the file ("All provided assets are public domain under the CC0 license") |
| `human-skull.glb` | A skull in finer detail, 20 named parts | The same bundle (Paul Kotelevets, Tonatiuh de San Julián) | The same |
| `washington-greenough.glb` | George Washington, Horatio Greenough, 1840 | Smithsonian American Art Museum | CC0 1.0 |
| `cosmic-buddha.glb` | Buddha draped in robes portraying the Realms of Desire | National Museum of Asian Art, Smithsonian | CC0 1.0 |
| `lincoln-life-mask-1865.glb` | Abraham Lincoln life mask, after Clark Mills | National Portrait Gallery, Smithsonian | CC0 1.0 |
| `venus-de-milo.glb` | Venus de Milo, a plaster cast | Royal Cast Collection, SMK, National Gallery of Denmark | CC0 1.0 |
| `old-arrow-maker.glb` | Old Arrow Maker, Edmonia Lewis | Smithsonian American Art Museum | CC0 1.0 |
| `washington-houdon.glb` | George Washington, Jean-Antoine Houdon | National Portrait Gallery, Smithsonian | CC0 1.0 |
| `greek-slave-powers.glb` | Model of the Greek Slave, Hiram Powers | Smithsonian American Art Museum | CC0 1.0 |

Changed by us: cut into one part per bone, simplified, compressed (`scripts/models/README.md`). In the source the skull and
the triquetrum with the pisiform are single pieces. The skull's bones follow the author's own sculpting regions; the borders
inside the eye sockets and the braincase, and the one between those two wrist bones, are ours, drawn after OpenStax Anatomy
and Physiology 2e (chapters 7 and 8) and the American Academy of Ophthalmology's EyeWiki.

The statues are museum scans, simplified and compressed; two are also turned upright. `lib/models/statues.mjs` links each scan's own page
and the page behind each fact.

## Adding one

1. One `.glb`: +Y up, front facing +Z, one named mesh node for each part a student can click, meshopt-compressed and
   quantized. Aim for 1 MB and 100,000 triangles; never over 2.5 MB, 200,000 triangles or 250 parts.
2. An entry in `lib/models/`: what it covers and does not show, its parts under their correct names, what it simplifies
   (students see this) and its credit. Join the list in `lib/preparedModels.mjs`.
3. Check every name and side against a reference. `tests/prepared-models.test.mjs` holds each file to its entry.

A scan of one object is a single node, with `spots`: named points, each with a fact and the page it came from, and a `work` line.
A nude statue also has a `notice`, shown before it opens, and the Tutor never offers it unasked.

Only CC0, public domain or CC BY (the explorer shows the credit), from the maker or the museum itself.
