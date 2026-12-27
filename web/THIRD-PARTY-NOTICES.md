# Third-party notices (web)

Most packages the web app ships are MIT, BSD or Apache-2.0 and need no notice beyond their own files in
`node_modules`. These are listed because of their licence or because they ship compiled code:

- **libheif-js** 1.23.7 (LGPL-3.0), https://github.com/catdad-experiments/libheif-js, a WebAssembly build of
  libheif (https://github.com/strukturag/libheif, LGPL-3.0). Loaded only when a student picks a HEIC photo for
  "Your own" in a browser that can't open HEIC itself (`web/lib/wallpaperUpload.js`), as its own chunk. Its source
  and licence are at the links above; the version used is pinned in `web/package-lock.json`.
- **@jsquash/webp** 1.5.0 (Apache-2.0), https://github.com/jamsinclair/jSquash, with libwebp (BSD-3-Clause). Loaded
  only when the browser can't write WebP from a canvas (Safari).

Pictures and 3D models are listed beside their files: `public/visuals/globes/README.md` and `public/visuals/models/README.md`.
