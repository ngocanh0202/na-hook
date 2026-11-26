"use strict";
const fs = require("fs");
const path = require("path");
const pe = require("./pe");

const ENGINE_FILES = {
  Unity:    ["unityplayer.dll","gameassembly.dll","crashreport64.exe","crashreporter.dll","unitycrashhandler64.dll"],
  Unreal:   ["crashreportclient.exe","unrealversionselector.exe","fab.ico","d3dcommon.dll"],
  Godot:    ["godot.exe","godot_console.exe"],
  Electron: ["electron.exe","ffmpeg.dll","libegl.dll"],
};
const RUNTIME_FILES = {
  Lua:            ["lua50.dll","lua51.dll","lua52.dll","lua53.dll","lua54.dll","luajit.dll","lua.dll","liblua.dll","lualib.dll"],
  ".NET/Mono":    ["mono.dll","mscorwks.dll","coreclr.dll","clrjit.dll","system.core.dll"],
  "V8/Chakra(JS)":["v8.dll","chakracore.dll","jsrt.dll"],
};
const ENGINE_DIRS = {
  Unity:  ["monobleedingedge","data/managed","data/plugins","data/resources"],
  Unreal: ["binaries/win64","binaries/win32","content","config"],
  Godot:  [],
};
const MARKERS = {
  Unity:  [Buffer.from("UnityPlayer"),Buffer.from("IL2CPP"),Buffer.from("Mono"),Buffer.from("GameAssembly")],
  Unreal: [Buffer.from("UnrealEngine"),Buffer.from("FEngineLoop"),Buffer.from("UE5"),Buffer.from("UE4")],
  Godot:  [Buffer.from("Godot")],
};

function scanDirectory(root, maxdepth=3){
  const files=new Set(), dirnames=new Set(), dirtree=new Set();
  (function walk(dp, depth){
    let entries;
    try { entries = fs.readdirSync(dp, { withFileTypes:true }); } catch(e){ return; }
    for(const ent of entries){
      const full=path.join(dp, ent.name);
      const rel=path.relative(root, full).toLowerCase();
      if(ent.isDirectory()){
        if(depth<maxdepth){
          dirtree.add(rel); dirnames.add(path.basename(full).toLowerCase());
          walk(full, depth+1);
        }
      } else {
        files.add(ent.name.toLowerCase());
      }
    }
  })(root, 0);
  return {files,dirnames,dirtree};
}

function pickMainExe(candidates){
  if(!candidates.length) return null;
  candidates.sort((a,b)=>{ try{return fs.statSync(b).size-fs.statSync(a).size;}catch(e){return 0;} });
  return candidates[0];
}

function detect(root){
  root=path.resolve(root);
  const res={root,engines:[],runtimes:[],arch:null,main_exe:null,il2cpp:null,notes:[],file_count:0};
  const {files,dirnames,dirtree}=scanDirectory(root);
  res.file_count=files.size;

  const engHits={};
  for(const [eng,sigs] of Object.entries(ENGINE_FILES)){
    const hit=sigs.filter(s=>files.has(s));
    if(hit.length) engHits[eng]=hit;
  }
  for(const [eng,dirs] of Object.entries(ENGINE_DIRS)){
    for(const d of dirs){
      if(dirtree.has(d)||dirnames.has(d)){ (engHits[eng]=engHits[eng]||[]); if(!engHits[eng].includes("dir:"+d)) engHits[eng].push("dir:"+d); }
    }
  }
  res.engines=Object.keys(engHits).sort();

  for(const [rt,sigs] of Object.entries(RUNTIME_FILES)){
    if(sigs.some(s=>files.has(s))) res.runtimes.push(rt);
  }

  // candidate exes near root (depth<=2)
  const cands=[];
  (function walk(dp, depth){
    let entries; try{entries=fs.readdirSync(dp,{withFileTypes:true});}catch(e){return;}
    for(const ent of entries){
      const full=path.join(dp,ent.name);
      if(ent.isDirectory()){ if(depth<2) walk(full,depth+1); }
      else if(ent.name.toLowerCase().endsWith(".exe")) cands.push(full);
    }
  })(root,0);
  const mainExe=pickMainExe(cands);
  res.main_exe=mainExe;
  if(mainExe){
    const pei=pe.readPeInfo(mainExe);
    res.arch=pei.bits;
    try{
      const strs=pe.fileStrings(mainExe,6,32*1024*1024);
      const blob=Buffer.from(strs.join("\n"),"latin1");
      for(const [eng,marks] of Object.entries(MARKERS)){
        if(marks.some(m=>blob.includes(m))){ if(!res.engines.includes(eng)) res.engines.push(eng); }
      }
      const low=blob.toString("latin1").toLowerCase();
      if(low.includes("il2cpp")) res.il2cpp=true;
      else if(low.includes("mono")||low.includes("monobleedingedge")) res.il2cpp=false;
    }catch(e){ res.notes.push("exe string scan failed: "+e); }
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
  L.push("Arch     : "+(arch[res.arch]||"unknown"));
  if(res.main_exe) L.push("Main exe : "+path.basename(res.main_exe));
  for(const n of res.notes||[]) L.push("note     : "+n);
  return L.join("\n");
}

module.exports={detect,formatReport};
