# Third-party notices

## Aedifex editor

Source: https://github.com/TangSY/aedifex

The source snapshot in `vendor/aedifex` includes local TaskFlow integration changes and is distributed under the upstream MIT License. See `vendor/aedifex/LICENSE` for the copyright notice and full license terms.

## SVG-Edit 7.4.2

Source: https://github.com/SVG-Edit/svgedit

The `svgedit` package declares the combined license expression `MIT AND Apache-2.0 AND ISC AND LGPL-3.0-or-later AND X11`. The upstream MIT license and its bundled license inventory are copied alongside the locally hosted editor at `public/vendor/svgedit/LICENSE-MIT.txt` and `public/vendor/svgedit/licenseInfo.json`.

SVG-Edit's open/save extension also bundles `browser-fs-access` 0.38.0 from https://github.com/GoogleChromeLabs/browser-fs-access under Apache-2.0. Its license is copied alongside the required runtime module under `public/vendor/svgedit/extensions/vendor/browser-fs-access/`. The asset sync rewrites only the extension's relative import path to avoid Vite's reserved `node_modules` URL handling.

## OpenFilm 0.2.7

Source: https://github.com/openfilm/openfilm
License: MIT. The OpenFilm name and logo are trademarks; this application is an independent integration and is not endorsed by the OpenFilm project.

MIT License

Copyright (c) 2026 OpenFilm contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Florence-2-base-ft ONNX

Source: https://huggingface.co/onnx-community/Florence-2-base-ft
Model revision: `e88a44eaf3791a35eae0c5a47b3dbcd36e67eb6f`
License: MIT (model card).

The Design Studio downloads the selected quantized ONNX graphs and processor files on user request. They are stored under `backend/data/w2m-models` and are not bundled in the source tree or installer.

## shadcn Dashboard Landing Template

Source: https://github.com/shadcnstore/shadcn-dashboard-landing-template

Pinned source revision: `866423741fa4b62d5e9427603cb2174aedf00f80`

License file: [`License.md`](https://github.com/shadcnstore/shadcn-dashboard-landing-template/blob/866423741fa4b62d5e9427603cb2174aedf00f80/License.md)

License: MIT.

`src/TaskFlowDashboardLayout.tsx` adapts the reusable `vite-version/src/components/layouts/base-layout.tsx` and `vite-version/src/components/app-sidebar.tsx` structure. `src/TaskFlowDashboardLayout.css` adapts the design tokens from `vite-version/src/index.css`. The integrated shell is wired to TaskFlow's existing workspace, navigation, localization, and feature surfaces; template demo pages, analytics, and assets are not included.

MIT License

Copyright (c) 2025 ShadcnStore

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.