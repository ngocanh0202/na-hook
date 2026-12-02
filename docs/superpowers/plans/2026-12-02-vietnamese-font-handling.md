# Vietnamese Font Handling Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let na-hook diagnose Vietnamese coverage of fonts packed inside Unity assets, and optionally override the font at runtime (RAM-only) so injected Vietnamese renders instead of boxes, for offline games na-hook can inject into.

**Architecture:** Extend the existing Frida Unity hook (`src/hooks/unity_text.js`) with an opt-in font override driven by two new injected globals (`NAHOOK_FONT`, `NAHOOK_VI`). UGUI labels get their typeface replaced (only when the translation contains a Vietnamese diacritic); TextMeshPro gets a global fallback font asset. Packed-font diagnosis extends `src/fonts.js` + `src/py/unity_extract.py` with a UnityPy font scan, reusing the existing `readCmap` coverage logic.

**Tech Stack:** Node.js (>=16), Frida embedding API (il2cpp_*/mono_*), Python 3 + UnityPy (optional), `vm`-based fake-runtime tests.

**Spec:** `docs/superpowers/specs/2026-12-02-vietnamese-font-handling-design.md`

## Global Constraints

- Node `>=16` (package.json `engines`).
- Never write into the game folder; override is RAM-only.
- The runtime override is **opt-in, default off**. Existing injection behavior is unchanged when off.
- The override is **Windows-only** (OS fonts via `CreateDynamicFontFromOSFont`); default OS font name is `"Segoe UI"`.
- Packed-font inspection needs Python + UnityPy and must **degrade gracefully** when either is absent (mirror `unity_extract`), still returning loose-font results.
- Every font API call (create font, create TMP asset, mutate TMP settings, set_font) is wrapped so a failure **never** breaks text injection.
- Font API calls run **lazily, on the Unity main thread inside an interceptor callback**, never in the `setTimeout` poll loop; a one-shot guard runs them once.
- Created Font / TMP_FontAsset are tagged with the name `NAHOOK-VI`; the TMP fallback add is idempotent across `translate_inject` reloads (no duplicate entry, no leaked pinned font).
- UGUI override changes only the typeface; size, color, alignment, style flags stay on the component. It applies only to labels whose translated text contains one of the 134 Vietnamese diacritic letters.

## Review Focus

- Older/absent TMP API (`CreateFontAsset` or `TMP_Settings` unresolvable): must no-op and leave text injection working — Task 3 test "TMP override no-ops when CreateFontAsset is missing".
- Font override on, but the Font API is unresolvable in this build: must not crash, text still injected — Task 2 test "UGUI override no-ops when Font API missing".
- `translate_inject` called twice with the font on: no duplicate TMP fallback entry, no second pinned font — Task 3 test "second inject does not duplicate the fallback".
- `font_check` with no packed fonts or no Python/UnityPy: returns loose results plus a note, no crash — Task 4 test "packed scan degrades when Python is absent".
- Pure-ASCII translation (no diacritics) with font on: original font kept, `set_font` not called — Task 2 test "ASCII-only translation keeps the original font".

---

### Task 1: Font option plumbing + injected globals

Threads an opt-in font option from the MCP/CLI surface down to the injection script, and makes `buildInjectScript` emit the two globals the hook will read. No hook behavior yet — the globals are defined but unused, so existing tests stay green.

**Files:**
- Modify: `src/frida-ctrl.js` (`buildInjectScript`, `injectData`, `injectFromMap`; add `normalizeFontSpec`)
- Modify: `src/cli.js` (`injectFile`, `cmd_inject`; the `na-hook play`/auto-inject callers pass the default)
- Modify: `src/mcp-server.js` (`translate_inject` schema + dispatch)
- Test: `test/inject.js`

**Interfaces:**
- Produces: `normalizeFontSpec(font) -> null | {name: string, tmp: boolean}`. `undefined`/`null`/`false` → `null`; `true` → `{name:"Segoe UI", tmp:true}`; a non-empty string → `{name, tmp:true}`; `{name, tmp?}` → `{name, tmp: tmp !== false}`; throws on an empty/non-string name.
- Produces: `buildInjectScript(mapData, encMode="utf8", font=null) -> {js, count}` — prepends `var NAHOOK_FONT = <json|null>;` and `var NAHOOK_VI = <vi-letters-string>;` to the `unity_text.js` section (next to `NAHOOK_MODE`). `NAHOOK_VI` is `fonts.VI_CHARS.join("")`.
- Produces: `injectData(mapData, encMode, filePath, font)`, `injectFromMap(filePath, encMode, font)`, `injectFile(file, encMode, font)` — all thread `font` through.
- Consumes: `VI_CHARS` from `src/fonts.js`.

- [ ] **Step 1: Write failing tests in `test/inject.js`**

```js
// normalizeFontSpec
const { normalizeFontSpec } = require("../src/frida-ctrl");
ok(normalizeFontSpec() === null && normalizeFontSpec(false) === null, "normalizeFontSpec: off by default");
ok(JSON.stringify(normalizeFontSpec(true)) === '{"name":"Segoe UI","tmp":true}', "normalizeFontSpec: true -> default font");
ok(JSON.stringify(normalizeFontSpec("Arial")) === '{"name":"Arial","tmp":true}', "normalizeFontSpec: string name");
ok(normalizeFontSpec({name:"X",tmp:false}).tmp === false, "normalizeFontSpec: tmp opt-out");
let t=false; try{normalizeFontSpec({name:""});}catch(e){t=true;} ok(t, "normalizeFontSpec: rejects empty name");
// buildInjectScript globals
ok(/var NAHOOK_FONT = null;/.test(buildInjectScript(MAP,"utf8").js), "buildInjectScript: NAHOOK_FONT null by default");
ok(/var NAHOOK_FONT = \{"name":"Segoe UI","tmp":true\};/.test(buildInjectScript(MAP,"utf8",true).js), "buildInjectScript: NAHOOK_FONT set when requested");
ok(/var NAHOOK_VI = "[^"]*đ[^"]*";/.test(buildInjectScript(MAP,"utf8").js), "buildInjectScript: NAHOOK_VI letters emitted");
```

- [ ] **Step 2: Run to verify they fail** — `node test/inject.js` → FAIL (`normalizeFontSpec` undefined / globals absent).

- [ ] **Step 3: Implement**
Add `normalizeFontSpec`; require `VI_CHARS` from `./fonts`; add the `font` parameter to `buildInjectScript`/`injectData`/`injectFromMap` and emit the two `var` lines. Thread `font` through `injectFile` and `cmd_inject` (parse `--font <name>` and `--no-tmp`). Add to `translate_inject`: `font` (string: OS font name; omit = off) and `font_tmp` (boolean, default true); dispatch passes `args.font ? {name:args.font, tmp:args.font_tmp!==false} : null`. Keep all existing callers passing the default (off).

- [ ] **Step 4: Run tests** — `node test/inject.js` → PASS (new + all existing).

- [ ] **Step 5: Commit** — `git add src/frida-ctrl.js src/cli.js src/mcp-server.js test/inject.js && git commit -m "feat(font): plumb opt-in font override option + injected globals"`

---

### Task 2: B1 — UGUI font override

Replaces the typeface of translated UGUI `Text` labels that contain Vietnamese diacritics, using a dynamic OS font created once on the main thread.

**Files:**
- Modify: `src/hooks/unity_text.js`
- Test: `test/inject.js` (extend `fakeUnity`)

**Interfaces:**
- Consumes: `NAHOOK_FONT`, `NAHOOK_VI` globals (Task 1); existing `api`, `invoke`, `newManaged`, `busy`, `hookSetter`, `hookEnable`.
- Produces (in-script): `ensureFont()` (lazy, one-shot, main-thread) building `sharedFont` via `UnityEngine.Font::CreateDynamicFontFromOSFont(name, 16)` pinned with `gcNew`; `hasVi(s)`; `applyFont(compPtr)` calling `UnityEngine.UI.Text::set_font` once per component.

- [ ] **Step 1: Extend `fakeUnity` and write failing tests in `test/inject.js`**
Extend `fakeUnity`: add a `Font` class under `UnityEngine.TextRenderingModule` with static `CreateDynamicFontFromOSFont` (argc 2) returning a font pointer and counting calls; add `set_font` (argc 1) to `ARGC`; in `runtimeInvoke` handle `CreateDynamicFontFromOSFont` (return a shared font ptr, bump `rt.fontCreated`) and `set_font` (record `rt.objFont[o.a]=params.readPointer().a`). Expose `rt.fontOf(comp)`.

```js
// font on, translated label with diacritics -> set_font called with the shared font
const uf = fakeUnity(kind);
run(buildInjectScript({strings:[{key:"New Game",value:"Trò chơi mới"},{key:"Quit",value:"Quit game"}]},"utf8",true).js, uf);
uf.runTimers(20);
const c = uf.ptr(0x111); const aF=[c, uf.managed("New Game"), uf.ptr(0)]; call(uf.setter("UnityEngine.UI.Text::set_text"), aF);
ok(uf.fontOf(c) && uf.fontCreated === 1, kind+": UGUI diacritic label gets the override font (created once)");
// ASCII-only translation -> original font kept
const c2 = uf.ptr(0xABC); const a2=[c2, uf.managed("Quit"), uf.ptr(0)]; call(uf.setter("UnityEngine.UI.Text::set_text"), a2);
ok(!uf.fontOf(c2), kind+": ASCII-only translation keeps the original font");
// off by default -> never
const uoff = fakeUnity(kind); run(buildInjectScript({strings:[{key:"New Game",value:"Trò chơi mới"}]},"utf8").js, uoff); uoff.runTimers(20);
const c3=uoff.component("New Game"); call(uoff.setter("UnityEngine.UI.Text::set_text"),[c3,uoff.managed("New Game"),uoff.ptr(0)]);
ok(!uoff.fontOf(c3), kind+": font off by default -> no set_font");
// Font API missing -> no crash, text still injected
const unofont = fakeUnity(kind,{classes:{"UnityEngine.UI":[["UnityEngine.UI","Text"]]}}); // no TextRenderingModule
run(buildInjectScript({strings:[{key:"New Game",value:"Trò chơi mới"}]},"utf8",true).js, unofont); unofont.runTimers(20);
const c4=unofont.component("New Game"); let thr=false; try{ const a4=[c4,unofont.managed("New Game"),unofont.ptr(0)]; call(unofont.setter("UnityEngine.UI.Text::set_text"),a4); ok(unofont.readManaged(a4[1])==="Trò chơi mới", kind+": text injected even without Font API"); }catch(e){thr=true;} ok(!thr, kind+": UGUI override no-ops when Font API missing");
```
(The exact fixture wiring is the builder's; assertions above are the contract.)

- [ ] **Step 2: Run to verify they fail** — `node test/inject.js` → FAIL.

- [ ] **Step 3: Implement in `unity_text.js`**
Read `NAHOOK_FONT`/`NAHOOK_VI`; build a `VISET`. In `trySetup`, when `FONT` is set, additionally resolve the `Font` class (try assemblies `UnityEngine.TextRenderingModule` then `UnityEngine`) + its static `CreateDynamicFontFromOSFont` (argc 2), and `UnityEngine.UI.Text::set_font` (argc 1). `ensureFont()` creates `sharedFont` once (box the size int for `invoke`), pinned with `gcNew`, guarded by a `fontReady` flag. In `hookSetter`/`hookEnable`, after a successful text replacement, if `FONT && hasVi(translation) && setFontM && comp not in fontDone`, call `ensureFont()` then `invoke(setFontM, comp, [sharedFont])` under `busy`, record `fontDone[comp]`. Wrap all font work in try/catch. Add the override state to the reported info line.

- [ ] **Step 4: Run tests** — `node test/inject.js` → PASS (including existing Unity tests).

- [ ] **Step 5: Commit** — `git add src/hooks/unity_text.js test/inject.js && git commit -m "feat(font): B1 UGUI runtime font override for Vietnamese labels"`

---

### Task 3: B2 — TextMeshPro fallback font

Adds a single TMP font asset built from the same dynamic OS font to TextMeshPro's global fallback list, so TMP labels fall back to it for missing glyphs without changing their primary font. Idempotent across reloads.

**Files:**
- Modify: `src/hooks/unity_text.js`
- Test: `test/inject.js` (extend `fakeUnity`)

**Interfaces:**
- Consumes: `sharedFont`, `ensureFont`, `FONT.tmp`, `invoke`, `api` (Task 2).
- Produces (in-script): `ensureTmpFallback()` — one-shot; resolves `TMPro.TMP_FontAsset::CreateFontAsset(Font)` (static, argc 1) and `TMPro.TMP_Settings::get_fallbackFontAssets` (static, argc 0 → a `List<TMP_FontAsset>`); creates the asset once, names it `NAHOOK-VI` (`UnityEngine.Object::set_name`), and appends it to the list via the list object's `Add` method **only if** no entry already named `NAHOOK-VI` is present (iterate with `get_Count`/`get_Item` + `UnityEngine.Object::get_name`). No-op if any symbol is unresolved.

- [ ] **Step 1: Extend `fakeUnity` and write failing tests**
Extend `fakeUnity`: add `TMP_FontAsset` (static `CreateFontAsset` argc 1 → a tagged asset ptr, honoring `set_name`/`get_name`), `TMP_Settings` (static `get_fallbackFontAssets` argc 0 → a persistent fake `List` living on `rt` so it survives a second `run`), and a fake `List` supporting `Add`/`get_Count`/`get_Item`. Record names.

```js
// tmp fallback created once and added
const ut = fakeUnity(kind);
run(buildInjectScript({strings:[{key:"New Game",value:"Trò chơi mới"}]},"utf8",true).js, ut); ut.runTimers(20);
const ct=ut.component("New Game"); call(ut.setter("TMPro.TMP_Text::set_text"),[ct,ut.managed("New Game"),ut.ptr(0)]);
ok(ut.tmpFallback().length === 1 && ut.tmpFallback()[0] === "NAHOOK-VI", kind+": TMP fallback asset added once, tagged");
// reload (second run on same rt / same persistent list) does not duplicate
run(buildInjectScript({strings:[{key:"New Game",value:"Trò chơi mới"}]},"utf8",true).js, ut); ut.runTimers(20);
call(ut.setter("TMPro.TMP_Text::set_text"),[ut.component("New Game"),ut.managed("New Game"),ut.ptr(0)]);
ok(ut.tmpFallback().length === 1, kind+": second inject does not duplicate the fallback");
// CreateFontAsset missing -> no-op, text still injected
const un = fakeUnity(kind,{noCreateFontAsset:true});
run(buildInjectScript({strings:[{key:"New Game",value:"Trò chơi mới"}]},"utf8",true).js, un); un.runTimers(20);
const a=[un.ptr(0x222),un.managed("New Game"),un.ptr(0)]; call(un.setter("TMPro.TMP_Text::set_text"),a);
ok(un.readManaged(a[1])==="Trò chơi mới" && un.tmpFallback().length===0, kind+": TMP override no-ops when CreateFontAsset is missing");
// tmp:false -> never created
const u0=fakeUnity(kind); run(buildInjectScript({strings:[{key:"New Game",value:"Trò chơi mới"}]},"utf8",{name:"Segoe UI",tmp:false}).js,u0); u0.runTimers(20);
call(u0.setter("TMPro.TMP_Text::set_text"),[u0.component("New Game"),u0.managed("New Game"),u0.ptr(0)]);
ok(u0.tmpFallback().length===0, kind+": tmp:false skips the TMP fallback");
```
(Assertion contract; exact fixture + arg indices are the builder's.)

- [ ] **Step 2: Run to verify they fail** — `node test/inject.js` → FAIL.

- [ ] **Step 3: Implement `ensureTmpFallback()` in `unity_text.js`**
Call it from the same lazy one-shot point as `ensureFont` (after `sharedFont` exists and when `FONT.tmp`). Resolve the TMP symbols; on any missing symbol, log once and return. Build + name the asset, scan the list for `NAHOOK-VI`, append only if absent. All in try/catch; failure must not affect text or B1.

- [ ] **Step 4: Run tests** — `node test/inject.js` → PASS.

- [ ] **Step 5: Commit** — `git add src/hooks/unity_text.js test/inject.js && git commit -m "feat(font): B2 TextMeshPro global fallback font (idempotent)"`

---

### Task 4: Part A — font_check reads packed Unity fonts

Adds offline inspection of fonts packed in Unity assets to `font_check`, classifying each as verifiable (embedded TTF / TMP asset) or not (dynamic / bitmap), reusing `readCmap`.

**Files:**
- Modify: `src/py/unity_extract.py` (add `scan_fonts`)
- Modify: `src/fonts.js` (add `coverageFromCodepoints`, `classifyPackedFonts`, `checkPackedFonts`; extend `FONT_ADVICE`)
- Modify: `src/cli.js` (`cmd_fonts` prints loose + packed; cache per game root; `--refresh`)
- Modify: `src/mcp-server.js` (`font_check` `refresh` param + updated description)
- Create: `test/fonts.js`; wire into `package.json` test script
- Modify: `test/unity_extract_test.py` (fonts of the fake UnityPy)

**Interfaces:**
- Produces (Python): `scan_fonts(paths, out_dir, unitypy=None) -> {"fonts":[record], "errors":[...]}` where a record is one of `{source, kind:"embedded", ttf_file}` (bytes written under `out_dir`), `{source, kind:"dynamic", os_font}`, `{source, kind:"tmp", codepoints:[int,...]}`.
- Produces (Node): `coverageFromCodepoints(cps:number[]) -> {covered, total, missing}` against `VI_CHARS`; `coverageFromTtf(buffer) -> same` (via `readCmap`); `classifyPackedFonts(records) -> [{source, kind, verifiable, ok?, covered?, total?, missing_sample?, note?}]` (embedded records resolved by reading+unlinking `ttf_file`); `checkPackedFonts(root, {refresh}) -> [...]` (spawns the Python scan like `unityExtract`, caches per root, returns `[]`+note when Python/UnityPy absent).

- [ ] **Step 1: Write failing tests**
In `test/unity_extract_test.py`, extend the fake UnityPy with a `Font` (embedded `m_FontData` bytes), a `Font` (dynamic: empty data + an OS font name), and a `TMP_FontAsset` MonoBehaviour (a character table), and assert `scan_fonts` emits the three record kinds (embedded writes a file, dynamic carries the name, tmp carries codepoints).
Create `test/fonts.js`:
```js
const fonts = require("../src/fonts");
const all = fonts.VI_CHARS.map(c=>c.codePointAt(0));
ok(fonts.coverageFromCodepoints(all).covered === fonts.VI_CHARS.length, "coverageFromCodepoints: full set -> fully covered");
const miss = fonts.coverageFromCodepoints(all.slice(0,-5));
ok(miss.covered === fonts.VI_CHARS.length-5 && miss.missing.length===5, "coverageFromCodepoints: missing letters counted");
const cl = fonts.classifyPackedFonts([{source:"F:dyn",kind:"dynamic",os_font:"Arial"},{source:"F:tmp",kind:"tmp",codepoints:all}]);
ok(cl.find(r=>r.kind==="dynamic").verifiable===false && cl.find(r=>r.kind==="tmp").ok===true, "classifyPackedFonts: dynamic unverifiable, full TMP ok");
```
Gate a `readCmap` sanity check on a system font if present (`C:\\Windows\\Fonts\\segoeui.ttf`): `coverageFromTtf(fs.readFileSync(p)).covered > 0`.

- [ ] **Step 2: Run to verify they fail** — `node test/fonts.js` and `node test/unity-extract.js` → FAIL.

- [ ] **Step 3: Implement**
Python `scan_fonts` (reuse `find_inputs`/UnityPy load; iterate `Font` and `TMP_FontAsset` objects). Node `fonts.js` functions as specified; `cmd_fonts` runs loose instantly then packed (cached per root, `--refresh` to rescan) and prints both labeled `loose`/`packed:<asset>`; add a `font_check` `refresh` param and mention the `--font`/`font` override in `FONT_ADVICE`. Degrade (packed `[]` + note) when Python/UnityPy is missing.

- [ ] **Step 4: Run tests** — `node test/fonts.js`, `node test/unity-extract.js` → PASS; then full `npm test`.

- [ ] **Step 5: Commit** — `git add src/py/unity_extract.py src/fonts.js src/cli.js src/mcp-server.js test/fonts.js test/unity_extract_test.py package.json && git commit -m "feat(font): font_check inspects packed Unity fonts"`

---

### Task 5: Docs + skill + workflow wiring

Surfaces the new capability in the user-facing docs and the agent workflow skill so agents actually use it.

**Files:**
- Modify: `README.md` (font section + the `--font` option; fix the tool count if touched)
- Modify: `src/skills/game-translation-workflow/SKILL.md` (step 4 font note: run `font_check`, then `translate_inject` with `font` when boxes appear)
- Modify: `src/mcp-server.js` `instructions` string (one clause on the font override)

**Interfaces:**
- Consumes: the `font` param and packed `font_check` from Tasks 1–4.

- [ ] **Step 1: Update README** — document packed `font_check`, the `font`/`--font` override, the UGUI-replaces-typeface tradeoff, and that it is Windows-only, opt-in, RAM-only, injectable-games-only.
- [ ] **Step 2: Update the workflow skill** — in the inject/iterate step, add: if Vietnamese shows boxes, re-run `translate_inject` with `font` (UGUI replaces typeface on diacritic labels; TMP gets a fallback).
- [ ] **Step 3: Update the MCP `instructions`** — one clause: "Boxes after inject = font lacks Vietnamese; retry translate_inject with font (RAM-only, injectable games only)."
- [ ] **Step 4: Verify** — `npm test` (no behavior change; confirms nothing broke) and `node bin/na-hook-mcp.js` starts without error.
- [ ] **Step 5: Commit** — `git add README.md src/skills/game-translation-workflow/SKILL.md src/mcp-server.js && git commit -m "docs(font): document packed font_check + runtime font override"`

---

### Task 6: Elevated-session font plumbing + doc-comment fix

Carries the `font` option across the elevated-helper IPC so an elevated session applies the font override too (found by the Task 1 review), and fixes a misplaced doc comment from Task 1.

**Files:**
- Modify: `src/elevated-protocol.js` (`OP_FIELDS.injectData` optional `font`; validate its shape in the operation validator)
- Modify: `src/elevated-ctrl.js` (`injectData`/`injectFromMap` accept `font`, send it in the `injectData` request)
- Modify: `bin/na-hook-helper.js` (read `font` from the injectData frame, pass it to `buildInjectScript`)
- Modify: `src/frida-ctrl.js` (move the `/** Build the Frida JS ... */` doc comment back above `buildInjectScript`)
- Test: `test/elevated.js`

**Interfaces:**
- Consumes: `normalizeFontSpec`, `buildInjectScript(mapData, encMode, font)` (Task 1).
- Produces: `ElevatedFridaCtrl.injectData(mapData, encMode, filePath, font)` and `injectFromMap(filePath, encMode, font)` matching the real `FridaCtrl` signatures; the `injectData` IPC frame gains an optional `font` field (null when off).

- [ ] **Step 1: Write failing tests in `test/elevated.js`**
Assert: (a) `ElevatedFridaCtrl.injectData(map, "utf8", null, {name:"Segoe UI",tmp:true})` sends an `injectData` frame whose `font` equals the normalized spec; (b) with no font argument the frame's `font` is `null` (or absent) — i.e. default unchanged; (c) `elevated-protocol` validation accepts an `injectData` op carrying a well-formed `font` and rejects a malformed one (e.g. `font` with an unexpected type). Mirror the existing fake-transport pattern in `test/elevated.js`.

- [ ] **Step 2: Run to verify they fail** — `node test/elevated.js` → FAIL.

- [ ] **Step 3: Implement**
Add `font` to `OP_FIELDS.injectData.optional` and validate it in the operation validator (null, or an object `{name:string, tmp?:boolean}`; reuse/mirror `normalizeFontSpec`'s shape). Thread `font` through `ElevatedFridaCtrl.injectData`/`injectFromMap` and into the request frame (omit or null when off). In `bin/na-hook-helper.js`, read `font` from the frame and pass it to `buildInjectScript`. Move the misplaced doc comment in `frida-ctrl.js`.

- [ ] **Step 4: Run tests** — `node test/elevated.js` → PASS; then `npm test`.

- [ ] **Step 5: Commit** — `git add src/elevated-protocol.js src/elevated-ctrl.js bin/na-hook-helper.js src/frida-ctrl.js test/elevated.js && git commit -m "feat(font): carry font override across the elevated-helper IPC"`
