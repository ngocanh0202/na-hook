# Game Translation Agent — {{GAME_NAME}}

> **Template**: Copy this file to `docs/{{GAME_NAME}}-translation-agent.md` and fill in during investigation.
> This document becomes the **single source of truth** for translating this specific game.
> Update it at each step; future agents (or you) can resume from here.

---

## 1. Game Metadata

| Field | Value |
|-------|-------|
| **Game Name** | {{GAME_NAME}} |
| **Install Path** | `{{GAME_PATH}}` |
| **Executable** | `{{MAIN_EXE}}` ({{EXE_BITS}}-bit) |
| **Engine** | {{ENGINE}} ({{IL2CPP_STATUS}}) |
| **Runtime(s)** | {{RUNTIMES}} |
| **Architecture** | {{ARCH}} |
| **Profile Date** | {{PROFILE_DATE}} |
| **Profile JSON** | `{{PROFILE_JSON_PATH}}` |

---

## 2. Static Analysis Results (from `/profile --json`)

### Engine Detection
- **Detected Engine**: {{ENGINE}}
- **IL2CPP**: {{IL2CPP_STATUS}} (if Unity)
- **Confidence**: {{HIGH/MEDIUM/LOW}}

### Runtime Detection
{{RUNTIME_DETAILS}}

### Main Executable
- **File**: `{{MAIN_EXE}}`
- **Size**: {{EXE_SIZE}}
- **Imports (lua_*)**: {{LUA_IMPORTS}}
- **Imports (mono_*)**: {{MONO_IMPORTS}}
- **Other notable imports**: {{OTHER_IMPORTS}}

### Large Data Files (top 10)
| File | Size | Notes |
|------|------|-------|
| {{FILE1}} | {{SIZE1}} | {{NOTES1}} |
| {{FILE2}} | {{SIZE2}} | {{NOTES2}} |
| ... | ... | ... |

### AI Advice (from profile)
```
{{ADVICE_LINES}}
```

---

## 3. Dynamic Capture Session

### Session Log
| Date | Action | Result |
|------|--------|--------|
| {{DATE1}} | `/spawn {{MAIN_EXE}}` | {{SPAWN_RESULT}} |
| {{DATE1}} | `/hook {{HOOK_TARGET}}` | {{HOOK_RESULT}} |
| {{DATE1}} | `/resume` | {{RESUME_RESULT}} |
| {{DATE1}} | Played through: {{CONTENT_COVERED}} | Captured {{CAPTURE_COUNT}} strings |
| {{DATE1}} | `/dump {{DUMP_FILE}}` | {{DUMP_RESULT}} |

### Hook Used
- **Target**: `{{HOOK_TARGET}}` (lua / unity_mono / unreal / godot / generic / auto)
- **Functions hooked**: {{HOOKED_FUNCTIONS}}
- **Encoding**: {{ENCODING_USED}} (ansi / utf8 / utf16)
- **Argument index**: {{ARG_INDEX}}

### Captured Strings Summary
- **Total unique**: {{UNIQUE_COUNT}}
- **By function**:
  - `{{FN1}}`: {{COUNT1}}
  - `{{FN2}}`: {{COUNT2}}
- **Sample captures**:
  ```
  {{SAMPLE_1}}
  {{SAMPLE_2}}
  {{SAMPLE_3}}
  ```

### Capture Files
- **TSV**: `{{TSV_PATH}}`
- **JSON (translation template)**: `{{TRANSLATION_JSON_PATH}}`

---

## 4. Tag Detection Results

### Tag Analysis Method
- [ ] `/hook tag_detect` (MCP: `load_hook tag_detect`) run during gameplay
- [ ] `validate_translations` after each batch
- [ ] Manual review

### Tag Patterns Found
| Tag Pattern | Engine | Count | Examples |
|-------------|--------|-------|----------|
| `{{TAG1}}` | {{ENGINE1}} | {{COUNT1}} | {{EXAMPLE1}} |
| `{{TAG2}}` | {{ENGINE2}} | {{COUNT2}} | {{EXAMPLE2}} |
| ... | ... | ... | ... |

### Tag Preservation Rules for This Game
```
{{TAG_RULES}}
```

---

## 5. Translation Workflow

### Translation File
- **Path**: `{{TRANSLATION_JSON_PATH}}`
- **Format Version**: 1.0
- **Target Language**: {{TARGET_LANG}} (e.g., vi)
- **Translator**: {{TRANSLATOR_NAME/AI_MODEL}}
- **Last Updated**: {{LAST_UPDATE}}

### Glossary (keep consistent across batches)
| Source term | Translation | Notes (gender, pronoun, context) |
|-------------|-------------|----------------------------------|
| {{TERM1}} | {{TRANSLATION1}} | {{NOTE1}} |

### Translation Status
| Metric | Count |
|--------|-------|
| Total entries | {{TOTAL}} |
| Translated | {{TRANSLATED}} |
| Pending | {{PENDING}} |
| Validated | {{VALIDATED}} |
| With warnings | {{WARNINGS}} |

### Validation Results (last `validate_translations` / `/validate` run)
```
{{VALIDATION_OUTPUT}}
```

### Known Issues / Decisions
| Issue | Decision | Notes |
|-------|----------|-------|
| {{ISSUE1}} | {{DECISION1}} | {{NOTES1}} |
| {{ISSUE2}} | {{DECISION2}} | {{NOTES2}} |

---

## 6. Injection & Verification

### Frida Injection
- **Command used**: `/inject {{TRANSLATION_JSON}} {{ENCODING}}`
- **Encoding**: {{ENCODING}} (utf8 / utf16)
- **Result**: {{INJECTION_RESULT}}
- **Strings replaced**: {{REPLACED_COUNT}} / {{TOTAL_COUNT}}
- **Errors**: {{ERROR_COUNT}}

### DLL Proxy (runtime-translated engines: Unity UI text, Lua)
- **Proxied DLL**: {{DLL_NAME}}.dll (`proxy_template {dll}`; exports forwarded to System32)
- **Recipe**: `adapter/recipe.json` → `proxy_build` (Visual Studio C++)
- **DLL output**: `adapter/{{DLL_NAME}}.dll`
- **Human test** (copy of the game + DLL + `na-hook-translations.tsv`): {{YES/NO}} — observed: "{{OBSERVED_TEXT}}"
- **Evidence / verify**: `proxy_evidence` → `proxy_verify` → {{VERIFY_RESULT}}

### Patch (file-based engines: RPG Maker MV/MZ, Ren'Py, Unreal)
- **patch_build report**: files {{PATCH_FILES}}, applied {{APPLIED}}, stale {{STALE_COUNT}}, long messages {{LONG_COUNT}}
- **Font**: {{FONT_FILE}} (all 134 Vietnamese letters) / game fonts advice: {{FONT_ADVICE}}

### Installer
- **release_package**: `{{INSTALLER_PATH}}` (release id {{RELEASE_ID}})
- **Added files**: {{ADDED}} · **Replaced files (backed up, restored on uninstall)**: {{REPLACED}}
- **Tested on a clean copy (install → play → uninstall restores originals)**: {{YES/NO}}

### Verification Checklist
- [ ] Main menu text translated
- [ ] Dialogue text translated
- [ ] Item/skill descriptions translated
- [ ] System messages translated
- [ ] Tags render correctly (colors, placeholders, newlines)
- [ ] No UI overflow (text fits in boxes)
- [ ] No crashes during extended play
- [ ] Save/load works with translated text

---

## 7. Deliverables

| File | Purpose | Location |
|------|---------|----------|
| `{{TRANSLATION_JSON}}` | Frida injection source | `{{GAME_DIR}}` |
| `{{TRANSLATION_CSV}}` | Spreadsheet collaboration | `{{GAME_DIR}}` |
| `{{TRANSLATION_PO}}` | Crowdin/Weblate import | `{{GAME_DIR}}` |
| `adapter/{{DLL_NAME}}.dll` | Proxy runtime for the installer (Unity/Lua) | project |
| `release/patch/` | Translated game files (RPG Maker / Ren'Py / Unreal) | project |
| `release/na-hook-<id>.exe` | **One-file installer for players** (pick game folder → Cài đặt Việt hóa / Gỡ cài đặt) | project |
| `{{THIS_FILE}}` | Process documentation | `docs/{{GAME_NAME}}-translation-agent.md` |

---

## 8. Resume Instructions

> **If pausing and resuming later:**

1. **Restore Frida session** (if game still running):
   ```bash
   na-hook "{{GAME_PATH}}"
   fg> /attach {{MAIN_EXE}}   # or /spawn if restarting
   fg> /hook {{HOOK_TARGET}}
   fg> /resume
   ```

2. **Re-inject translations**:
   ```bash
   fg> /inject {{TRANSLATION_JSON}} {{ENCODING}}
   ```

3. **Continue translation**:
   - Edit `{{TRANSLATION_JSON}}` with new translations
   - Re-run `/inject` or rebuild DLL proxy

4. **Update this document** with new findings

---

## 9. Changelog

| Date | Author | Change |
|------|--------|--------|
| {{DATE}} | {{AUTHOR}} | Initial profile & capture |
| {{DATE}} | {{AUTHOR}} | Tag detection completed |
| {{DATE}} | {{AUTHOR}} | First translation pass ({{COUNT}} strings) |
| {{DATE}} | {{AUTHOR}} | Injection verified |
| {{DATE}} | {{AUTHOR}} | DLL proxy generated & tested |

---

## Appendix: Raw Profile JSON

```json
{{PROFILE_JSON}}
```