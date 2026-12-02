# Vietnamese font handling for offline games (issue #6)

Date: 2026-12-02
Status: design, awaiting approval

## Intent / why

Translated Vietnamese text renders as boxes (□) in offline games because the
game's font lacks the 134 Vietnamese letters. na-hook today only reports
coverage of **loose** `.ttf/.otf/.ttc` files and explicitly says it "cannot fix
fonts" (issue #6). This work adds two things, for offline games where injection
already works:

- **A — packed-font diagnosis:** `font_check` also inspects fonts packed inside
  Unity `*.assets` and reports honest Vietnamese coverage per font.
- **B — a RAM-only runtime font override** so injected Vietnamese actually
  renders: **B1** for Unity UGUI (`UnityEngine.UI.Text`) and **B2** for
  TextMeshPro (`TMPro.TMP_Text`).

The user chose to combine A + B1 + B2 in one deliverable.

**Offline-first priority.** Per a standing project rule, na-hook reads data from
local files before running the game with Frida. Part A honors this directly: it
is pure offline file inspection, no Frida, no running game. Part B (the runtime
override) is the one exception — changing what the game renders can only happen
in the running process, and na-hook refuses to write into the game folder, so it
inherently needs injection. B therefore applies only to games na-hook can
inject; A works on any game whose fonts are in readable asset files.

## Scope boundary (important)

The runtime override **only helps offline games that na-hook can inject into**
(Unity Mono/IL2CPP indie titles such as "When The Past Was Around" from the
issue). It does **not** apply to Reverse 1999 or any game that blocks injection:
those games' translations are shown through an overlay/reader that draws with its
own Vietnamese-capable font, so they never had the box problem. This design does
not try to fix fonts inside a game we cannot inject.

## Goals

- `font_check` inspects Unity-packed fonts and reports per-font Vietnamese
  coverage, honestly flagging fonts it cannot verify offline.
- Optional runtime font override for Unity UGUI Text (B1), using an OS font that
  has Vietnamese glyphs. RAM only; nothing written to the game folder.
- Optional runtime font fallback for TextMeshPro (B2) so TMP games render
  Vietnamese too.
- Opt-in, **default off**: a `font` option on `translate_inject` (MCP), a
  `--font` flag on the `/inject` REPL command and the `inject` CLI verb. Current
  behavior and the game's original look are unchanged when the option is off.

## Non-goals

- No font fix for Reverse 1999 or any game that blocks injection.
- No regeneration of bitmap-font atlases (`.fnt` + `.png`) — report only.
- No writing any file into the game folder (na-hook invariant).
- Native-runtime (`native_build`) font override is **deferred** (B3); this round
  is the Frida path only.
- No bundling of a font file: B1/B2 use OS fonts already present on Windows.

## Anti-goals (a failure even if it technically works)

- Silently restyling every game's text when the user did not ask → so the
  override is opt-in and applied only to text na-hook translates.
- Crashing the game by calling a TMP or Font API that the game's engine version
  does not have → every font call is resolved by name and no-ops if missing,
  wrapped so it can never break text injection.
- `font_check` claiming coverage it could not actually verify (dynamic fonts
  store only an OS font name, no glyphs) → it must say "cannot verify offline".

## Constraints

- The override is Windows-only (OS fonts via `CreateDynamicFontFromOSFont`).
- Packed-font inspection needs Python + UnityPy (same as `unity_extract`); it
  must degrade gracefully when they are absent, exactly like `unity_extract`.
- RAM-only; no game-folder writes.
- Must not change existing injection when the option is off.
- TMP API is version-sensitive; resolve by name, no-op if unavailable.

## Approaches considered

**A — packed-font diagnosis.** Three Unity cases, each reported distinctly:

| Font kind in Unity | Verifiable offline? | Method |
|---|---|---|
| Font asset with embedded TTF (`m_FontData` bytes) | yes | feed TTF bytes to the existing `readCmap()` |
| Dynamic font (stores only an OS font *name*, no bytes) | no | report `dynamic: <name>`, cannot verify |
| `TMP_FontAsset` (baked SDF atlas) | yes, differently | read its baked character/glyph table, check the 134 letters against it |
| Bitmap font (`.fnt` + atlas) | no | report "cannot verify" |

Chosen because it is read-only, honest, and reuses `readCmap`. Rejected
alternative: add a `fontTools` Python dependency to compute coverage in Python —
unnecessary, `readCmap` already does it for TTF and a codepoint-set check covers
TMP.

**B1 — UGUI override.** After na-hook sets the translated text on a `Text`
component, also set `Text.font` to a `Font` created once via
`UnityEngine.Font::CreateDynamicFontFromOSFont(name, size)`. OS font has the
Vietnamese glyphs; no file needed. Chosen: smallest change, lives in the existing
hook, the setter already has the component as `args[0]`.

**Decision — UGUI replaces the whole font (confirmed by the user).** Legacy UGUI
`Text` has no clean per-label fallback list like TMP, so B1 replaces the typeface
of each translated label outright (the same approach XUnity.AutoTranslator's
OverrideFont uses). The user accepted the tradeoff: translated UGUI labels render
in the override font (Segoe UI) and therefore look different from untranslated
labels. The B1/B2 asymmetry — replace for UGUI, fallback-only for TMP — is
**intentional**, driven by what each text system supports; it is not an
oversight. The override is opt-in (default off), so this restyling only happens
when the user asks for it, which keeps the "don't silently restyle" anti-goal
intact.

**B2 — TMP fallback.** Create a `TMP_FontAsset` once from the same dynamic `Font`
via `TMPro.TMP_FontAsset::CreateFontAsset(Font)`, then add it to TextMeshPro's
**global fallback list** (`TMP_Settings.fallbackFontAssets`) so every TMP label
falls back to it for missing glyphs **without** changing its primary font or
styling. Chosen over: (a) replacing each TMP label's font outright — breaks
spacing/styling; (b) shipping a prebuilt SDF atlas — needs bundling and
per-game baking. If `CreateFontAsset` or the settings list cannot be resolved
(older TMP), log "TMP font override unavailable" and no-op.

**Rejected overall:** write a patched font into the game folder — violates the
no-write invariant.

## Design (the how)

### A. `font_check` sees packed fonts

- New Python font scan (reuse `unity_extract.py` infrastructure / UnityPy load).
  Per Unity object:
  - `Font`: if `m_FontData` is non-empty → emit `{source, kind:"embedded",
    temp_file}` (Python writes the TTF bytes to a temp file under the work dir to
    avoid giant JSON over stdout); else → `{source, kind:"dynamic",
    os_font_name}`.
  - `TMP_FontAsset` (a MonoBehaviour): emit `{source, kind:"tmp",
    codepoints:[...]}` from its baked character table (small, inline is fine).
- Node side (`src/fonts.js`): add `checkPackedFonts()` that consumes the scan:
  `embedded` → `readCmap(buffer)` then the same VI-coverage check, delete temp
  file; `tmp` → check `VI_CHARS` against the codepoint set; `dynamic`/bitmap →
  report `verifiable:false` with the reason. Merge with loose-font results.
- `cmd_fonts` / the `font_check` MCP tool print both, labeled loose vs
  `packed:<asset>`, and mention the new `--font` override in the advice.
- Degrade like `unity_extract`: if Python/UnityPy absent, still return
  loose-font results plus a note that packed inspection was skipped.

### B. Runtime override in `src/hooks/unity_text.js`

- New injected global `NAHOOK_FONT` — `null` (off) or
  `{ name: "Segoe UI", tmp: true }`. Substituted by `buildInjectScript`.
- Resolve once, after the runtime API is ready, all in try/catch:
  - `UnityEngine.Font::CreateDynamicFontFromOSFont(string,int)` → build the font
    name managed string, invoke with a boxed size (e.g. 16), pin the result with
    `gcNew`. This is the shared `Font`.
  - **B1:** resolve `UnityEngine.UI.Text::set_font`. In `hookSetter`/`hookEnable`,
    after replacing the text, call `set_font(args[0], sharedFont)` once per
    component (track a per-component "done" set or compare current font), guarded
    by `busy`. **Only override labels whose translated text actually contains a
    Vietnamese diacritic letter** (one of the 134 in `VI_CHARS`). Priority is
    showing Vietnamese correctly: a label that needs a diacritic gets the override
    font so it never boxes; a pure-ASCII translated label keeps its original font,
    which minimizes restyling. `set_font` changes only the typeface — size, color,
    alignment, and style flags stay on the component.
  - **B2:** resolve `TMP_FontAsset::CreateFontAsset(Font)` → make a
    `TMP_FontAsset` from the shared `Font` once; add it to
    `TMP_Settings.fallbackFontAssets` (global). No per-label change. No-op if any
    symbol is missing.
- The hook's info line reports whether the override is active and for which
  systems (UGUI / TMP).
- Any font failure is swallowed and must never stop text replacement.

### Plumbing

- `buildInjectScript(mapData, encMode, fontSpec=null)` → substitute
  `__NAHOOK_FONT__` (default `null`).
- `injectData(mapData, encMode, filePath, fontSpec)` and
  `injectFromMap(filePath, encMode, fontSpec)` thread it through.
- `injectFile(file, encMode, fontOpt)` (cli.js).
- MCP `translate_inject`: add `font` param — a string OS font name, or `true`
  (→ default "Segoe UI"), or `{name, tmp}`; default off. `font_check` tool
  description updated to mention it.
- REPL `/inject` and CLI `inject`: add `--font "Segoe UI"` (and `--no-tmp` to
  skip B2).

## Builder-check resolutions (my calls)

A reviewer read this doc cold. Three points it raised are settled here as builder
decisions; a fourth (UGUI replace vs preserve look) went back to the user.

- **Thread / timing of font API calls.** `CreateDynamicFontFromOSFont`,
  `CreateFontAsset`, and the `TMP_Settings` mutation run **lazily on the Unity
  main thread inside the first interceptor callback** that fires after the API is
  ready — never in the `setTimeout` poll loop (a Frida timer thread that may not
  be attached to Unity's main thread and may run before TMP init). A one-shot
  guard flag ensures it happens once. This avoids the "crash by calling a Font/TMP
  API off-thread / too early" anti-goal.
- **`font_check` packed-scan cost.** The packed scan must not re-load every
  `*.assets`/bundle on every call — `font_check` is a quick pre-inject check the
  agent calls routinely. It scans **only font-bearing objects** (Font,
  TMP_FontAsset) and **caches results per game fingerprint** (mirroring the
  inventory snapshot). Loose-font results remain instant; packed results come
  from cache after the first scan.
- **Reload idempotency.** `translate_inject` can be re-called to reload, and the
  font touches persistent *game* state (a GC-pinned Font, an appended entry in the
  global TMP fallback list) that a script reload does not reset. The created Font
  and TMP_FontAsset are **tagged with a distinctive name** (e.g. `NAHOOK-VI`); on
  each apply the hook checks the global fallback list for that tag and skips
  creation/append if already present, so repeated injects do not leak pinned
  fonts or duplicate fallback entries.

## What's left to the builder

- Exact UnityPy calls to read `Font.m_FontData` and the `TMP_FontAsset`
  character table, across UnityPy/engine versions.
- Packed-TTF transfer: recommended **temp file under the work dir** (delete after
  reading); TMP codepoints inline.
- Default OS font name: recommend **"Segoe UI"** (fallback "Arial"); both ship
  with Windows and cover Vietnamese.
- TMP fallback target: recommend the **global** `TMP_Settings.fallbackFontAssets`;
  graceful no-op if unresolved.
- Whether to also expose a standalone `font_apply` tool: recommend **no** — keep a
  single injection path (the `font` param on `translate_inject`), so font and text
  reload together.
- Tests: there is no real Unity runtime in CI. Mirror `test/inject.js`'s fake
  `NativePointer` harness and assert that (1) `buildInjectScript` threads
  `fontSpec` into the `NAHOOK_FONT` global and the script references the Font/TMP
  targets, (2) the override is absent when the option is off. Add a Python unit
  test for the font scan with a crafted fixture, skipped when UnityPy is absent
  (mirror `test/unity-extract.js`). Wire new test files into the `test` script in
  `package.json`.
```
