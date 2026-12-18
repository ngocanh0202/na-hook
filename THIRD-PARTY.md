# Third-Party Licenses

`na-hook` (MIT) uses third-party packages at **runtime**. We do not modify or
redistribute them — `npm install` fetches each one under its own license.
This file records what we depend on and why it is compatible with our MIT code.

## frida — LGPL-2.0 WITH WxWindows-exception-3.1 (dual: commercial)

- Package: [`frida`](https://github.com/frida/frida) (Node.js bindings), version `^16`
- License per npm metadata: **LGPL-2.0 WITH WxWindows-exception-3.1**
  (the wxWindows Library Licence v3.1 = LGPL + an exception allowing binary
  distribution of the library itself). Frida is also available under a
  commercial license from Frida Re for proprietary use.
- **How we use it:** loaded at runtime via `require("frida")` in Node.js — i.e.
  as a *separate program/library* talking to our code only through its public
  API. We do not link it into our source, modify it, or redistribute it
  ourselves (npm does the distribution).
- **Consequence for na-hook:** under LGPL terms, using an unmodified library
  as a separate component at runtime does **not** copyleft our own code.
  `na-hook` remains MIT. If you ever *modify* Frida itself or distribute a
  combined binary, the LGPL (or Frida's commercial license) would apply to
  that modified part — not to this CLI as shipped.

## pe-library — MIT

- Package: [`pe-library`](https://github.com/mtsmfm/pe-library), version `^2`
- License: **MIT** — fully compatible, no obligations beyond attribution (this file).
- Optional dependency (`optionalDependencies`): used for reading PE import tables.

## Summary

| Package   | License                              | Role in na-hook        | Obligation on our MIT code |
|-----------|--------------------------------------|------------------------|----------------------------|
| frida     | LGPL-2.0 + WxWindows exception 3.1   | runtime (attach/hook)  | none (separate, unmodified) |
| pe-library| MIT                                  | optional PE parsing    | none (attribution here)     |

## MinHook (bundled source, `src/vendor/minhook/`)

- License: BSD 2-Clause (see `src/vendor/minhook/LICENSE.txt`, includes Hacker Disassembler Engine notices)
- Used by the native runtime (`src/native/nahook_rt.cpp`), compiled by the user with `build.bat`.

## Tools invoked but not distributed

- **repak** (MIT/Apache-2.0, https://github.com/trumank/repak) — called for Unreal `.pak` unpack/pack when installed by the user.
- **UnityPy** (MIT, https://github.com/K0lb3/UnityPy) — Python package used by `src/py/unity_extract.py` when installed by the user.

## Live editor OCR

- [Tesseract.js](https://github.com/naptha/tesseract.js) 6.0.1 and [Tesseract.js Core](https://github.com/naptha/tesseract.js-core) 6.0.0 use Apache-2.0.
- The MIT-licensed npm packages @tesseract.js-data/eng and @tesseract.js-data/vie 1.0.0 provide the [Tesseract language models](https://github.com/tesseract-ocr/tessdata_best) (Apache-2.0). The editor serves the 4.0.0_best_int files locally.
