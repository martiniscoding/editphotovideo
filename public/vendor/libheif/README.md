# libheif-js — vendored, unmodified

These two files are copied **byte for byte** out of the npm package
`libheif-js@1.23.7` (`node_modules/libheif-js/libheif-wasm/`):

| served path                  | source in the package                     | bytes     | sha256 (first 16) |
| ---------------------------- | ----------------------------------------- | --------- | ----------------- |
| `/vendor/libheif/libheif.js` | `libheif-wasm/libheif.js`                 | 91,309    | `ec22b8b60ac056c3` |
| `/vendor/libheif/libheif.wasm` | `libheif-wasm/libheif.wasm`             | 1,456,884 | `9bf5bc3831018db9` |
| `/vendor/libheif/LICENSE`    | `libheif-wasm/LICENSE`                    | 44,366    | —                 |

`libheif-js` is an Emscripten build of
[libheif](https://github.com/strukturag/libheif) by Dirk Farin / struktur AG,
packaged by Kiril Vatev. It is licensed under the **GNU Lesser General Public
Licence v3.0**; the full text sits next to this file in `LICENSE`.

## Why they live here instead of in a bundle

The LGPL lets a project that is not itself LGPL use the library, provided the
library stays a **separate work** that the user can swap for their own build.
So these files are deliberately kept out of the application bundle:

- Nothing in `src/` imports `libheif-js`. The only reference is a string URL
  inside `public/workers/heic-worker.js`.
- The worker pulls `/vendor/libheif/libheif.js` in with `importScripts()` at
  run time, and only the first time a HEIC file is actually opened. A visitor
  who never touches a HEIC never downloads a byte of it.
- Neither file is minified, renamed, tree-shaken or otherwise rewritten by the
  build. `next build` copies `public/` into `out/` verbatim, so what ships is
  what is checked in here, and what is checked in is what npm published.

Replacing the library therefore means dropping a different `libheif.js` /
`libheif.wasm` pair into this directory. Nothing else has to be rebuilt.

## Updating

```sh
npm install libheif-js@<version>
cp node_modules/libheif-js/libheif-wasm/libheif.js   public/vendor/libheif/
cp node_modules/libheif-js/libheif-wasm/libheif.wasm public/vendor/libheif/
cp node_modules/libheif-js/libheif-wasm/LICENSE      public/vendor/libheif/
```

Then update the table above and `src/app/licences/page.tsx`, which is where the
attribution is shown to people rather than to developers.
