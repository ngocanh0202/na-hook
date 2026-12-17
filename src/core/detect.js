"use strict";
const fs = require("fs");
const path = require("path");
const pe = require("./pe");
const { resolveWithin } = require("./project");

// File-name signatures (lower-case basenames). Keep these specific: generic
// DLLs such as ffmpeg.dll / libegl.dll / d3dcommon.dll ship with many engines.
const ENGINE_FILES = {
  Unity:    ["unityplayer.dll","gameassembly.dll","unitycrashhandler64.exe","unitycrashhandler32.exe"],
  Unreal:   ["crashreportclient.exe","unrealversionselector.exe"],
  Godot:    ["godot.exe","godot_console.exe"],
  Electron: ["electron.exe","app.asar"],
};
const RUNTIME_FILES = {
  Lua:            ["lua50.dll","lua51.dll","lua52.dll","lua53.dll","lua54.dll","luajit.dll","lua.dll","liblua.dll","lualib.dll","xlua.dll","tolua.dll","slua.dll","toluaattribute.dll","toluacore.dll"],
  HybridCLR:      ["hybridclr.runtime.dll"],
  ".NET/Mono":    ["mono.dll","mono-2.0-bdwgc.dll","mono-2.0-sgen.dll"],
  ".NET":         ["mscorwks.dll","coreclr.dll","clrjit.dll"],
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
  const files=new Map(), dirtree=new Map(), assemblyManifests=[];
  (function walk(dp, depth){
    let entries;
    try { entries = fs.readdirSync(dp, { withFileTypes:true }); } catch(e){ return; }
    for(const ent of entries){
      const full=path.join(dp, ent.name);
      const rel=path.relative(root, full).split(path.sep).join("/");
      if(ent.isDirectory()){
        if(depth<maxdepth){
          dirtree.set(rel.toLowerCase(),rel);
          walk(full, depth+1);
        }
      } else if(ent.isFile()){
        const name=ent.name.toLowerCase();
        if(!files.has(name)) files.set(name,rel);
        if(name==="scriptingassemblies.json" && /_data\/scriptingassemblies\.json$/i.test(rel) && assemblyManifests.length<8){
          assemblyManifests.push(rel);
        }
      }
    }
  })(root, 0);
  return {files,dirtree,assemblyManifests};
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
      else if(ent.isFile()&&/\.exe$/i.test(ent.name)) cands.push({file:full, depth});
    }
  })(root,0);
  const folder=path.basename(root).toLowerCase().replace(/[^a-z0-9]/g,"");
  const out=cands.map(c=>{
    const base=path.basename(c.file,path.extname(c.file)); const low=base.toLowerCase();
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
  out.sort((a,b)=>b.score-a.score || (a.file<b.file?-1:a.file>b.file?1:0));
  return out;
}

function pickMainExe(root){ const r=rankExes(root); return r.length&&r[0].score>-500?r[0].file:null; }

function readAssemblyNames(file){
  const data=Buffer.alloc(256*1024+1);
  let fd;
  try {
    fd=fs.openSync(file,"r");
    const count=fs.readSync(fd,data,0,data.length,0);
    if(count===data.length) return [];
    const manifest=JSON.parse(data.toString("utf8",0,count).replace(/^\ufeff/,""));
    if(!Array.isArray(manifest?.names)) return [];
    return manifest.names.filter(name=>typeof name==="string").map(name=>name.toLowerCase());
  } catch(e){ return []; }
  finally { if(fd!==undefined) fs.closeSync(fd); }
}

function selectExecutable(root,ranked,exe){
  if(exe===undefined||exe===null){
    return ranked[0]?.score>-500 ? ranked[0] : null;
  }
  if(typeof exe!=="string"||!exe||!(/\.exe$/i.test(exe))) throw new Error("expected a game executable (.exe)");
  const file=path.resolve(root,exe);
  const canonical=resolveWithin(root,path.relative(root,file));
  if(!fs.statSync(canonical,{throwIfNoEntry:false})?.isFile()) throw new Error("executable must be an existing file: "+exe);
  const info=pe.readPeInfo(canonical);
  if(!info.is_pe) throw new Error("selected executable is not a PE file: "+exe);
  return {file,info,reasons:["explicit selection",...(ranked.find(candidate=>candidate.file===file)?.reasons||[])]};
}

function detect(root,{exe}={}){
  root=path.resolve(root);
  const res={root,engines:[],runtimes:[],arch:null,main_exe:null,il2cpp:null,scripting_backend:null,notes:[],file_count:0,exe_candidates:[],selected_exe:null,runtime_signals:[]};
  const {files,dirtree,assemblyManifests}=scanDirectory(root);
  const fileNames=[...files.keys()], directories=[...dirtree.keys()];
  res.file_count=files.size;

  const engHits={};
  const hit=(eng,why)=>{ (engHits[eng]=engHits[eng]||[]); if(!engHits[eng].includes(why)) engHits[eng].push(why); };
  for(const [eng,sigs] of Object.entries(ENGINE_FILES)) for(const s of sigs) if(files.has(s)) hit(eng,files.get(s));
  for(const [eng,res_] of Object.entries(ENGINE_DIR_RE)) for(const d of directories) if(res_.some(r=>r.test(d))) hit(eng,"dir:"+dirtree.get(d));
  // Unreal: *.pak files together with a Binaries/Win64 folder
  if(fileNames.some(f=>f.endsWith(".pak")) && directories.some(d=>/(^|\/)binaries\/win(64|32)$/.test(d))) hit("Unreal","pak+binaries");
  // Engines whose text lives in plain/packed data files (best translated at file level)
  if(fileNames.some(f=>f.endsWith(".pck"))) hit("Godot","*.pck");
  if(files.has("rmmz_core.js")) hit("RPG Maker MZ","rmmz_core.js");
  else if(files.has("rpg_core.js")||files.has("rpg_managers.js")) hit("RPG Maker MV","rpg_core.js");
  if(fileNames.some(f=>/^game\.rgss(ad|2a|3a)$/.test(f)||/^rgss\d.*\.dll$/.test(f))) hit("RPG Maker XP/VX/Ace","rgss");
  if(directories.some(d=>/(^|\/)renpy$/.test(d))&&fileNames.some(f=>/\.(rpyc|rpa|rpy)$/.test(f))) hit("Ren'Py","renpy/ + .rpyc/.rpa");
  if(fileNames.some(f=>f.endsWith(".xp3"))) hit("Kirikiri","*.xp3");
  res.engines=Object.keys(engHits).sort();
  res.engine_evidence=engHits;

  const signal=(kind,source,detail,confidence="strong")=>{
    res.runtime_signals.push({kind,source,detail,confidence});
  };
  for(const [runtime,names] of Object.entries(RUNTIME_FILES)){
    for(const name of names) if(files.has(name)) signal(runtime===".NET/Mono"?"Mono":runtime,files.get(name),"runtime library: "+name);
  }
  for(const manifest of assemblyManifests){
    const names=readAssemblyNames(path.join(root,manifest));
    if(names.includes("hybridclr.runtime.dll")) signal("HybridCLR",manifest,"HybridCLR.Runtime.dll assembly");
    if(names.some(name=>name==="toluaattribute.dll"||name==="toluacore.dll")) signal("Lua",manifest,"tolua scripting assemblies");
  }
  const luaBytes=directories.find(d=>/_data\/streamingassets\/(?:[^/]+\/)*luabytes$/.test(d));
  if(luaBytes) signal("Lua",dirtree.get(luaBytes),"Unity StreamingAssets luabytes directory","supporting");
  res.runtimes=[...new Set(res.runtime_signals.map(({kind})=>kind==="Mono"?".NET/Mono":kind))];

  // IL2CPP vs Mono from the file layout (reliable), exe strings only as fallback.
  const il2cppFolder=directories.find(d=>/_data\/il2cpp_data$/.test(d));
  const monoFolder=directories.find(d=>/(^|\/)monobleedingedge$/.test(d));
  const managedFolder=directories.find(d=>/_data\/managed$/.test(d));
  const il2cppSource=files.get("gameassembly.dll")||files.get("global-metadata.dat")||dirtree.get(il2cppFolder);
  const monoSource=dirtree.get(monoFolder)||(files.has("assembly-csharp.dll")&&dirtree.get(managedFolder));
  if(il2cppSource){ res.il2cpp=true; signal("IL2CPP",il2cppSource,"Unity IL2CPP layout"); }
  else if(monoSource){ res.il2cpp=false; signal("Mono",monoSource,"Unity Mono layout"); }

  const ranked=rankExes(root);
  res.exe_candidates=ranked.slice(0,5).map(r=>({exe:path.relative(root,r.file),score:r.score,size_kb:Math.round(r.size/1024),reasons:r.reasons}));
  const selected=selectExecutable(root,ranked,exe);
  const mainExe=selected?.file||null;
  res.main_exe=mainExe;
  const ambiguous=exe==null&&ranked.length>1&&mainExe&&ranked[0].score-ranked[1].score<40;
  if(ambiguous) res.notes.push("main exe is ambiguous: "+res.exe_candidates.slice(0,3).map(c=>c.exe).join(" / ")+" — confirm which one starts the game");
  if(mainExe){
    const pei=selected.info||pe.readPeInfo(mainExe);
    res.arch=pei.bits;
    res.selected_exe={
      path:path.relative(root,mainExe), architecture:pei.bits, machine:pei.machine,
      reasons:selected.reasons.length?selected.reasons:["ranked candidate by directory depth and file size"],
      requires_confirmation:Boolean(ambiguous||!pei.bits),
    };
    if(!pei.bits) res.notes.push("architecture unknown for the selected executable — confirm the PE or choose another candidate");
    try{
      const blob=pe.fileStrings(mainExe,6,32*1024*1024).join("\n");
      for(const [eng,marks] of Object.entries(MARKERS)){
        if(marks.some(m=>blob.includes(m))&&!res.engines.includes(eng)){ res.engines.push(eng); hit(eng,"exe marker"); }
      }
      if(res.il2cpp===null&&res.engines.includes("Unity")){
        const low=blob.toLowerCase();
        if(low.includes("il2cpp")){ res.il2cpp=true; signal("IL2CPP",res.selected_exe.path,"executable strings","supporting"); }
        else if(low.includes("mono_")){ res.il2cpp=false; signal("Mono",res.selected_exe.path,"executable strings","supporting"); }
      }
    }catch(e){ res.notes.push("exe string scan failed: "+e); }
  } else if(ranked.length) res.notes.push("no game exe found (only tools/installers): "+res.exe_candidates.map(c=>c.exe).join(", "));
  if(!res.engines.includes("Unity")) res.il2cpp=null;
  else {
    res.scripting_backend=res.il2cpp===null?"unknown":res.il2cpp?"IL2CPP":"Mono";
    if(res.il2cpp===null) res.notes.push("Unity scripting backend unknown — verify IL2CPP or Mono evidence before choosing a runtime route");
  }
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
  const targetArch=res.selected_exe?.machine==="0xaa64"?"ARM64 (64-bit)":arch[res.arch];
  L.push("Arch     : "+(targetArch||"unknown"));
  if(res.main_exe) L.push("Main exe : "+path.relative(res.root,res.main_exe));
  for(const n of res.notes||[]) L.push("note     : "+n);
  return L.join("\n");
}

module.exports={detect,formatReport,rankExes,pickMainExe};
