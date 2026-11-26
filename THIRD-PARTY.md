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
