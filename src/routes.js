"use strict";
// Recommend how to translate a game, per engine. Runtime injection (Frida) is
// one route; for many engines translating the data files, or a dedicated
// community tool, gives complete and permanent results.

const ROUTES = {
  "Unity-IL2CPP": {
    route: "frida",
    frida: "good: load_hook unity hooks UI text setters through the exported il2cpp_* API (fails only if the game strips/obfuscates those exports)",
    tools: ["na-hook load_hook unity + translate_inject (RAM only, game folder untouched)", "Alternative that ADDS files to the game folder: XUnity.AutoTranslator (BepInEx 6 IL2CPP)"],
    steps: ["frida_spawn -> load_hook unity -> frida_resume; play through menus/dialogue", "export_translations -> translation_batch / translation_apply -> translate_inject", "Fonts live in assets: if Vietnamese shows boxes, a font override is needed (XUnity OverrideFont / TMP font asset) — not possible without adding files"],
  },
  "Unity-Mono": {
    route: "frida",
    frida: "good: load_hook unity hooks UI text setters through the mono_* API",
    tools: ["na-hook load_hook unity + translate_inject (RAM only, game folder untouched)", "Alternative that ADDS files to the game folder: XUnity.AutoTranslator (BepInEx 5)"],
    steps: ["frida_spawn -> load_hook unity -> frida_resume; play through menus/dialogue", "export_translations -> translation_batch / translation_apply -> translate_inject", "Fonts live in assets: if Vietnamese shows boxes, a font override is needed (XUnity OverrideFont / TMP font asset)"],
  },
  "Unity": {
    route: "files",
    frida: "scripting backend unknown",
    tools: ["na-hook game_profile", "na-hook game_inventory"],
    steps: ["Confirm IL2CPP or Mono from the game layout before selecting runtime tools", "Check for supported localization data sources"],
  },
  "Unreal": {
    route: "files",
    frida: "experimental (shipping builds export no FString/FText)",
    tools: ["FModel or UnrealPak/repak to unpack Content/Paks", "UnrealLocres (or similar) to edit .locres", "UE4SS for runtime mods"],
    steps: ["Find Content/Localization/Game/<lang>/Game.locres inside the .pak", "Convert .locres to CSV/JSON, translate, convert back", "Repack as a *_P.pak patch in Content/Paks/~mods (load order wins)", "Check the game's font assets support Vietnamese"],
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
    tools: ["Any JSON editor / Translator++"],
    steps: ["Text is in www/data/*.json (Map*.json, CommonEvents.json, Items.json, System.json ...)", "Translate the JSON string values, keep escape codes like \\C[2] \\N[1] \\V[3]", "Fonts: www/fonts/gamefont.css -> a font with Vietnamese glyphs"],
  },
  "RPG Maker MZ": {
    route: "files",
    frida: "not applicable (NW.js / JavaScript)",
    tools: ["Any JSON editor / Translator++"],
    steps: ["Text is in data/*.json", "Translate string values, keep escape codes like \\C[2] \\N[1]", "Fonts: fonts/ folder + System.json advanced.mainFontFilename"],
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
    tools: ["unrpa / unrpyc to extract scripts", "Ren'Py SDK 'Generate Translations' (game/tl/<language>/)"],
    steps: ["Extract .rpa / decompile .rpyc if needed", "Generate a tl/vietnamese translation folder and translate the .rpy files", "Fonts: translate python block setting gui.text_font for the language"],
  },
  "Kirikiri": {
    route: "external_tool",
    frida: "possible but unusual",
    tools: ["KrkrExtract / GARbro to unpack .xp3", "patch.xp3 for replaced scripts"],
    steps: ["Extract scenario .ks/.scn files, translate, repack as patch.xp3"],
  },
  "Lua": {
    route: "frida_or_native",
    frida: "good when Lua is a separate DLL or exports lua_* (load_hook lua)",
    tools: ["na-hook Frida inject", "na-hook native runtime (native_build: launcher + DLL, no Frida, game folder untouched)"],
    steps: ["Capture with load_hook lua, export/translate/validate, translate_inject", "For play without Frida: native_build -> build.bat -> play.bat", "Fonts: run font_check; Lua games often ship their own TTF"],
  },
  "Native": {
    route: "frida",
    frida: "depends: try hook_exports on text/localization exports, or GDI *W hooks",
    tools: ["na-hook pe_info / extract_strings / hook_exports"],
    steps: ["pe_info on the exe, look for text/localization exports", "extract_strings on big data files to find plain-text tables (translate those directly if found)"],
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
