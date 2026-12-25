"use strict";
// Recommend how to translate a game, per engine. Runtime injection (Frida) is
// one route; for many engines translating the data files, or a dedicated
// community tool, gives complete and permanent results.

const ROUTES = {
  "Unity-IL2CPP": {
    route: "files_then_frida",
    frida: "good: load_hook unity hooks UI text setters through the exported il2cpp_* API (fails only if the game strips/obfuscates those exports)",
    tools: ["na-hook load_hook unity + translate_inject (RAM only, game folder untouched)", "Alternative that ADDS files to the game folder: XUnity.AutoTranslator (BepInEx 6 IL2CPP)"],
    steps: ["FIRST offline: project_extract reads TextAsset/MonoBehaviour (I2 Localization, dialogue tables) with UnityPy (pip install UnityPy TypeTreeGeneratorAPI), or source=<StreamingAssets .json>; no Frida, no human playing needed",
      "Only text still missing after extraction (UI built in code): with the user's consent, frida_spawn -> load_hook unity -> frida_resume; play through menus/dialogue -> project_import_captures",
      "translation_batch / translation_apply -> release_prepare writes translated copies of the asset files (TextAsset, readable MonoBehaviour) and the installer; translate_inject is a quick test in game", "Fonts live in assets: if Vietnamese shows boxes, a font override is needed (XUnity OverrideFont / TMP font asset) — not possible without adding files",
      "Only for text missing from the asset files: proxy_template -> proxy_build -> human tests the DLL in a copy of the game -> proxy_evidence -> proxy_verify -> release_package proxy=adapter/<dll>"],
  },
  "Unity-Mono": {
    route: "files_then_frida",
    frida: "good: load_hook unity hooks UI text setters through the mono_* API",
    tools: ["na-hook load_hook unity + translate_inject (RAM only, game folder untouched)", "Alternative that ADDS files to the game folder: XUnity.AutoTranslator (BepInEx 5)"],
    steps: ["FIRST offline: project_extract reads TextAsset/MonoBehaviour (I2 Localization, dialogue tables) with UnityPy (pip install UnityPy TypeTreeGeneratorAPI), or source=<StreamingAssets .json>; no Frida, no human playing needed",
      "Only text still missing after extraction (UI built in code): with the user's consent, frida_spawn -> load_hook unity -> frida_resume; play through menus/dialogue -> project_import_captures",
      "translation_batch / translation_apply -> release_prepare writes translated copies of the asset files (TextAsset, readable MonoBehaviour) and the installer; translate_inject is a quick test in game", "Fonts live in assets: if Vietnamese shows boxes, a font override is needed (XUnity OverrideFont / TMP font asset)",
      "Only for text missing from the asset files: proxy_template -> proxy_build -> human tests the DLL in a copy of the game -> proxy_evidence -> proxy_verify -> release_package proxy=adapter/<dll>"],
  },
  "Unity": {
    route: "files",
    frida: "scripting backend unknown",
    tools: ["na-hook game_profile", "na-hook game_inventory"],
    steps: ["FIRST offline: project_extract (UnityPy reads TextAsset/MonoBehaviour) or source=<StreamingAssets .json>", "translation_batch / translation_apply -> release_prepare writes translated copies of the asset files", "Confirm IL2CPP or Mono from the game layout before selecting runtime tools (only for text still missing)"],
  },
  "Unreal": {
    route: "files",
    frida: "experimental (shipping builds export no FString/FText)",
    tools: ["na-hook project_extract (repak; aes_key for encrypted paks) + patch_build + release_package", "FModel to browse assets", "UE4SS for runtime mods"],
    steps: ["project_extract (aes_key if the paks are encrypted) unpacks Content/Localization/**/*.locres", "translation_batch / translation_apply -> validate_translations",
      "patch_build packs zz_na-hook_P.pak for Content/Paks/~mods -> release_package", "Check the game's font assets support Vietnamese (font_check)"],
  },
  "Godot": {
    route: "files",
    frida: "very limited (no exported text API)",
    tools: ["GDRE Tools (gdsdecomp) to extract the .pck", "Godot editor to export/import .translation / CSV"],
    steps: ["Extract the .pck", "Look for *.csv / *.po / *.translation localization files", "Add a Vietnamese column/file, rebuild the .pck (or load as a patch .pck)", "Fonts: replace the DynamicFont/FontFile with one that has Vietnamese glyphs"],
  },
  "RPG Maker MV": {
    route: "files",
    frida: "not applicable (NW.js / JavaScript)",
    tools: ["na-hook project_extract + patch_build + release_package"],
    steps: ["project_extract: player-visible text of www/data/*.json (messages, choices, database, System terms)", "translation_batch / translation_apply: keep escape codes like \\C[2] \\N[1] \\V[3] \\. \\|; at most 4 lines per message",
      "patch_build font=<.ttf with Vietnamese> (rewrites www/fonts/gamefont.css) -> release_package"],
  },
  "RPG Maker MZ": {
    route: "files",
    frida: "not applicable (NW.js / JavaScript)",
    tools: ["na-hook project_extract + patch_build + release_package"],
    steps: ["project_extract: player-visible text of data/*.json (messages, speaker names, choices, database, System terms)", "translation_batch / translation_apply: keep escape codes like \\C[2] \\N[1]; at most 4 lines per message",
      "patch_build font=<.ttf with Vietnamese> (sets System.json advanced.mainFontFilename) -> release_package"],
  },
  "RPG Maker XP/VX/Ace": {
    route: "external_tool",
    frida: "not useful (Ruby/RGSS)",
    tools: ["RPG Maker Trans / Translator++", "RGSS decrypter for Game.rgss*a archives"],
    steps: ["Decrypt the archive, export text with the tool, translate, re-import", "Fonts: Fonts/ folder + Font.default_name in scripts"],
  },
  "Ren'Py": {
    route: "files",
    frida: "not useful (Python)",
    tools: ["na-hook project_extract (reads .rpyc/.rpa/.rpy offline, Python 3) + patch_build + release_package"],
    steps: ["project_extract: dialogue, menu choices, _() and screen text", "translation_batch / translation_apply: keep {b}{/b} {w=0.5} [player] tags",
      "patch_build font=<.ttf with Vietnamese> writes game/zz_na_hook_vi.rpy (text filter + font map) -> release_package"],
  },
  "Kirikiri": {
    route: "external_tool",
    frida: "possible but unusual",
    tools: ["KrkrExtract / GARbro to unpack .xp3", "patch.xp3 for replaced scripts"],
    steps: ["Extract scenario .ks/.scn files, translate, repack as patch.xp3"],
  },
  "Lua": {
    route: "files_then_frida",
    frida: "good when Lua is a separate DLL or exports lua_* (load_hook lua)",
    tools: ["na-hook Frida inject", "na-hook native runtime (native_build: launcher + DLL, no Frida, game folder untouched)"],
    steps: ["FIRST offline: game_inventory + extract_strings on .lua/.luac/.txt/.json/.dat data files; plain JSON text -> project_extract source=<file>",
      "Only if the text is not in readable files, with the user's consent: capture with load_hook lua, export/translate/validate, translate_inject", "For play without Frida: native_build -> build.bat -> play.bat", "Fonts: run font_check; Lua games often ship their own TTF",
      "Installer for players: proxy_template -> proxy_build -> human test -> proxy_evidence -> proxy_verify -> release_package proxy=adapter/<dll>"],
  },
  "Native": {
    route: "files_then_frida",
    frida: "depends: try hook_exports on text/localization exports, or GDI *W hooks",
    tools: ["na-hook pe_info / extract_strings / hook_exports"],
    steps: ["FIRST offline: game_inventory (sort size) + extract_strings on big data files to find plain-text tables; JSON -> project_extract source=<file>", "Only if no readable text, with the user's consent: pe_info on the exe, look for text/localization exports -> hook_exports"],
  },
};

/** Return [{engine, route, frida, tools, steps}] for a profile/scan result. */
function recommendRoutes(p){
  const eng=p.engines||[], rt=p.runtimes||[];
  const keys=[];
  if(eng.includes("Unity")) keys.push(p.il2cpp===true?"Unity-IL2CPP":p.il2cpp===false?"Unity-Mono":"Unity");
  for(const e of ["Unreal","Godot","RPG Maker MV","RPG Maker MZ","RPG Maker XP/VX/Ace","Ren'Py","Kirikiri"]) if(eng.includes(e)) keys.push(e);
  if(rt.includes("Lua")||(p.imports&&p.imports.lua&&p.imports.lua.length)) keys.push("Lua");
  if(!keys.length) keys.push("Native");
  return keys.map(k=>Object.assign({engine:k},ROUTES[k]));
}

module.exports={recommendRoutes,ROUTES};
