"use strict";
const fs = require("fs");
const path = require("path");
const pe = require("./pe");

// File-name signatures (lower-case basenames). Keep these specific: generic
// DLLs such as ffmpeg.dll / libegl.dll / d3dcommon.dll ship with many engines.
const ENGINE_FILES = {
  Unity:    ["unityplayer.dll","gameassembly.dll","unitycrashhandler64.exe","unitycrashhandler32.exe"],
  Unreal:   ["crashreportclient.exe","unrealversionselector.exe"],
  Godot:    ["godot.exe","godot_console.exe"],
  Electron: ["electron.exe","app.asar"],
};
const RUNTIME_FILES = {
  Lua:            ["lua50.dll","lua51.dll","lua52.dll","lua53.dll","lua54.dll","luajit.dll","lua.dll","liblua.dll","lualib.dll","xlua.dll","tolua.dll","slua.dll","toluaattribute.dll","toluacore.dll","hybridclr.runtime.dll"],
  ".NET/Mono":    ["mono.dll","mono-2.0-bdwgc.dll","mono-2.0-sgen.dll","mscorwks.dll","coreclr.dll","clrjit.dll"],
  "V8/Chakra(JS)":["v8.dll","chakracore.dll","jsrt.dll"],
};
// Directory signatures, matched against forward-slash, lower-case relative paths.
const ENGINE_DIR_RE = {
  Unity:  [/(^|\/)[^/]+_data\/(managed|il2cpp_data|streamingassets)$/, /(^|\/)monobleedingedge$/],
  Unreal: [/(^|\/)content\/paks$/, /(^|\/)engine\/binaries\/(win64|win32|thirdparty)$/],
  Godot:  [],
};
// Binary markers searched in the main exe's strings (avoid short/generic words like "Mono").
const MARKERS = {
  Unity:  ["UnityPlayer","GameAssembly","UnityMain"],
  Unreal: ["UnrealEngine","FEngineLoop","/Script/Engine"],
  Godot:  ["Godot Engine","godot_"],
};
// Executables that are never the game itself.
const NOT_GAME_EXE = /(crash|unitycrashhandler|crashreport|vc_?redist|vcredist|dxsetup|directx|dxwebsetup|uninst|unins\d*|setup|install|ue4prereq|ueprereq|prereq|dotnet|ndp\d|oalinst|physx|easyanticheat|eac_|beservice|battleye|update|patcher|cefsharp|subprocess|helper|7z|unitycrash|winpty|redist)/i;

function scanDirectory(root, maxdepth=4){
  const files=new Set(), dirnames=new Set(), dirtree=new Set();
  (function walk(dp, depth){
    let entries;
    try { entries = fs.readdirSync(dp, { withFileTypes:true }); } catch(e){ return; }
    for(const ent of entries){
      const full=path.join(dp, ent.name);
      const rel=path.relative(root, full).toLowerCase().split(path.sep).join("/");
      if(ent.isDirectory()){
        if(depth<maxdepth){
          dirtree.add(rel); dirnames.add(ent.name.toLowerCase());
          walk(full, depth+1);
        }
      } else {
        files.add(ent.name.toLowerCase());
      }
    }
  })(root, 0);
  return {files,dirnames,dirtree};
}

/**
 * Rank candidate executables. Returns [{file, score, reasons[]}], best first.
 * Signals: Unity "<Name>.exe" next to "<Name>_Data", Unreal "*-Shipping.exe",
 * exe named like the game folder, shallow depth, size (tie-breaker). Crash
 * handlers / installers / redistributables are pushed to the bottom.
 */
function rankExes(root, maxDepth=3){
  const cands=[];
  (function walk(dp, depth){
    let entries; try{entries=fs.readdirSync(dp,{withFileTypes:true});}catch(e){return;}
    for(const ent of entries){
      const full=path.join(dp,ent.name);
      if(ent.isDirectory()){ if(depth<maxDepth && !/^(redist|_commonredist|directx|vcredist|support|prereq)/i.test(ent.name)) walk(full,depth+1); }
      else if(/\.exe$/i.test(ent.name)) cands.push({file:full, depth});
    }
  })(root,0);
  const folder=path.basename(root).toLowerCase().replace(/[^a-z0-9]/g,"");
  const out=cands.map(c=>{
    const base=path.basename(c.file,".exe"); const low=base.toLowerCase();
    let score=0; const reasons=[];
    let size=0; try{ size=fs.statSync(c.file).size; }catch(e){}
    if(NOT_GAME_EXE.test(base)){ score-=1000; reasons.push("tool/installer name"); }
    if(fs.existsSync(path.join(path.dirname(c.file), base+"_Data"))){ score+=200; reasons.push("Unity "+base+"_Data folder"); }
    if(/-shipping$/i.test(base)){ score+=150; reasons.push("Unreal shipping build"); }
    if(/launcher/i.test(base)){ score-=60; reasons.push("launcher"); }
    if(folder && low.replace(/[^a-z0-9]/g,"")===folder){ score+=60; reasons.push("matches folder name"); }
    score-=c.depth*10;
    score+=Math.min(50, Math.log2(1+size/1024)*3);   // size only breaks ties
    return {file:c.file, score:Math.round(score), size, reasons};
  });
  out.sort((a,b)=>b.score-a.score);
  return out;
}

function pickMainExe(root){ const r=rankExes(root); return r.length&&r[0].score>-500?r[0].file:null; }

function detect(root){
  root=path.resolve(root);
  const res={root,engines:[],runtimes:[],arch:null,main_exe:null,il2cpp:null,notes:[],file_count:0,exe_candidates:[]};
  const {files,dirtree}=scanDirectory(root);
  res.file_count=files.size;

  const engHits={};
  const hit=(eng,why)=>{ (engHits[eng]=engHits[eng]||[]); if(!engHits[eng].includes(why)) engHits[eng].push(why); };
  for(const [eng,sigs] of Object.entries(ENGINE_FILES)) for(const s of sigs) if(files.has(s)) hit(eng,s);
  for(const [eng,res_] of Object.entries(ENGINE_DIR_RE)) for(const d of dirtree) if(res_.some(r=>r.test(d))) hit(eng,"dir:"+d);
  // Unreal: *.pak files together with a Binaries/Win64 folder
  if([...files].some(f=>f.endsWith(".pak")) && [...dirtree].some(d=>/(^|\/)binaries\/win(64|32)$/.test(d))) hit("Unreal","pak+binaries");
  // Engines whose text lives in plain/packed data files (best translated at file level)
  if([...files].some(f=>f.endsWith(".pck"))) hit("Godot","*.pck");
  if(files.has("rmmz_core.js")) hit("RPG Maker MZ","rmmz_core.js");
  else if(files.has("rpg_core.js")||files.has("rpg_managers.js")) hit("RPG Maker MV","rpg_core.js");
  if([...files].some(f=>/^game\.rgss(ad|2a|3a)$/.test(f)||/^rgss\d.*\.dll$/.test(f))) hit("RPG Maker XP/VX/Ace","rgss");
  if([...dirtree].some(d=>/(^|\/)renpy$/.test(d))&&([...files].some(f=>/\.(rpyc|rpa|rpy)$/.test(f)))) hit("Ren'Py","renpy/ + .rpyc/.rpa");
  if([...files].some(f=>f.endsWith(".xp3"))) hit("Kirikiri","*.xp3");
  res.engines=Object.keys(engHits).sort();
  res.engine_evidence=engHits;

  for(const [rt,sigs] of Object.entries(RUNTIME_FILES)) if(sigs.some(s=>files.has(s))) res.runtimes.push(rt);

  // IL2CPP vs Mono from the file layout (reliable), exe strings only as fallback.
  const il2cppLayout=files.has("gameassembly.dll")||files.has("global-metadata.dat")||[...dirtree].some(d=>/_data\/il2cpp_data$/.test(d));
  const monoLayout=[...dirtree].some(d=>/(^|\/)monobleedingedge$|_data\/managed$/.test(d))&&files.has("assembly-csharp.dll");
  if(il2cppLayout) res.il2cpp=true;
  else if(monoLayout||[...dirtree].some(d=>/(^|\/)monobleedingedge$/.test(d))) res.il2cpp=false;

  const ranked=rankExes(root);
  res.exe_candidates=ranked.slice(0,5).map(r=>({exe:path.relative(root,r.file),score:r.score,size_kb:Math.round(r.size/1024),reasons:r.reasons}));
  const mainExe=ranked.length&&ranked[0].score>-500?ranked[0].file:null;
  res.main_exe=mainExe;
  if(ranked.length>1&&mainExe&&ranked[0].score-ranked[1].score<40) res.notes.push("main exe is ambiguous: "+res.exe_candidates.slice(0,3).map(c=>c.exe).join(" / ")+" — confirm which one starts the game");
  if(mainExe){
    const pei=pe.readPeInfo(mainExe);
    res.arch=pei.bits;
    try{
      const blob=pe.fileStrings(mainExe,6,32*1024*1024).join("\n");
      for(const [eng,marks] of Object.entries(MARKERS)){
        if(marks.some(m=>blob.includes(m))&&!res.engines.includes(eng)){ res.engines.push(eng); hit(eng,"exe marker"); }
      }
      if(res.il2cpp===null&&res.engines.includes("Unity")){
        const low=blob.toLowerCase();
        if(low.includes("il2cpp")) res.il2cpp=true; else if(low.includes("mono_")) res.il2cpp=false;
      }
    }catch(e){ res.notes.push("exe string scan failed: "+e); }
  } else if(ranked.length) res.notes.push("no game exe found (only tools/installers): "+res.exe_candidates.map(c=>c.exe).join(", "));
  if(!res.engines.includes("Unity")) res.il2cpp=null;
  if(!res.engines.length) res.notes.push("no known engine signature found (custom/native engine?)");
  return res;
}

function formatReport(res){
  const L=[];
  L.push("Game dir : "+res.root);
  L.push("Engine   : "+(res.engines.join(", ")||"(unknown)"));
  if(res.il2cpp!==null && res.il2cpp!==undefined) L.push("Managed  : "+(res.il2cpp?"IL2CPP":"Mono (managed, non-IL2CPP)"));
  L.push("Runtimes : "+(res.runtimes.join(", ")||"(none detected)"));
  const arch={32:"x86 (32-bit)",64:"x64 (64-bit)"};
  L.push("Arch     : "+(arch[res.arch]||"unknown"));
  if(res.main_exe) L.push("Main exe : "+path.relative(res.root,res.main_exe));
  for(const n of res.notes||[]) L.push("note     : "+n);
  return L.join("\n");
}

module.exports={detect,formatReport,rankExes,pickMainExe};
