"use strict";
const fs=require("fs"), path=require("path"), os=require("os");
const readline=require("readline");
const detect=require("./detect");
const pe=require("./pe");
const {FridaCtrl,loadFrida,isFridaOk}=require("./frida-ctrl");
const auto=require("./autocomplete");
const {spawnSync}=require("child_process");
const mcp=require("./mcp-server");
const {TranslateModule}=require("./translate");
const {DllProxyGenerator,SUPPORTED,scanProxyCandidates}=require("./dll-proxy-gen");
const {recommendRoutes}=require("./routes");
const fonts=require("./fonts");

// ---- minimal colour (plain when not a TTY) -------------------------
const USE_COLOR=process.stdout.isTTY;
function c(code,s){ return USE_COLOR?("\x1b["+code+"m"+s+"\x1b[0m"):s; }
const bold=s=>c("1",s), dim=s=>c("2",s), cyan=s=>c("36",s), green=s=>c("32",s), yellow=s=>c("33",s), red=s=>c("31",s);

const HELP=`
Available commands:
  /scan [path]                 Detect engine/runtime/arch in a game directory
  /profile [path] [--json]     Full game profile (scan + PE imports + data files
                               + suggested next commands). --json = pure JSON,
                               ready to paste into an AI for per-game advice.
  /info                        Show last scan result
  /files [subdir]              List files under the game dir (find data files)
  /pe <file>                   PE info + import table of an exe/dll
  /strings <file> [minlen]     Extract ASCII/UTF16 strings from any file

  /attach <name|pid>           Attach Frida to a running process
  /spawn <exe> [args...]       Launch a game with Frida injected (paused)
  /resume                      Resume a spawned (paused) process
  /modules                     List loaded modules of the attached process

  /hook <lua|unity_mono|unreal|godot|generic|tag_detect|auto>
                               Load a capture hook (auto = pick by detection)
  /hook_exports <n1,n2,...> [--arg N] [--enc ansi|utf16]
                               Hook arbitrary exported functions by name (N=0-based arg index)

  /list_hooks                  List all available hook scripts

  /export <file> [--from captures|untranslated|<tr.json>] [--lang vi]
                               Write captures to translations.json (merges, keeps
                               finished values) or .csv/.po/.tsv (proxy format)
  /validate <tr.json>          Check placeholders/tags, duplicates, progress
  /inject <tr.json> [utf8|utf16]  Validate + inject translations (capture keeps running)
  /translate <tr.json>         Same as /inject <file> utf8
  /untranslated [n]            Strings seen while injecting that have no translation

  /fonts [dir]                 Check game fonts for Vietnamese glyph coverage
  /proxy_scan [dir]            Find DLLs a translation proxy can wrap (lua/mono)
  /dll_proxy <game.dll> [--fns a,b] [--tr tr.json] [--out dir]
                               Generate a DLL proxy project (build/install/uninstall)

  /log [n]                     Show last n captured strings (default 50)
  /search <pattern>            Search captured strings (regex or substring)
  /dump <out.txt>              Export captures as TSV:  fn<TAB>text
  /events [n]                  Show hook info/error events

  /help                        This help
  /quit                        Exit
`.trim();

// Split a command line into args, honouring "double quotes" (paths with spaces).
function splitArgs(str){
  const out=[]; const re=/"([^"]*)"|(\S+)/g; let m;
  while((m=re.exec(String(str||"")))!==null) out.push(m[1]!==undefined?m[1]:m[2]);
  return out;
}

// Single-path argument: the whole string (spaces allowed), optional surrounding quotes.
function pathArg(str){ return String(str||"").trim().replace(/^"(.*)"$/,"$1"); }

function human(n){
  for(const u of ["B","KB","MB","GB"]){ if(n<1024||u==="GB") return u==="B"?n+" B":(n/1).toFixed(1)+" "+u; n/=1024; }
}

// Deterministic advice: map a profile to concrete na-hook commands.
// (An external AI can refine this per game — see README "Quy trình game mới".)
function buildAdvice(p){
  const a=[];
  if((p.runtimes||[]).includes("Lua")){
    a.push("Lua runtime detected -> /spawn <main_exe> (or /attach <process name>), then /hook lua, then /resume. Play the game, then /log and /export translations.json. If a Lua DLL exists, /proxy_scan shows whether a DLL proxy is possible.");
  }
  if((p.engines||[]).includes("Unity")){
    if(p.il2cpp){ a.push("Unity IL2CPP: mono_* exports are NOT available, so Frida text capture is limited. Prefer AssetRipper on the asset bundles, or /strings GameAssembly.dll to hunt function names."); }
    else { a.push("Unity Mono detected -> /spawn <main_exe>, /hook unity_mono, /resume."); }
  }
  if((p.engines||[]).includes("Unreal")){
    a.push("Unreal Engine detected. Frida hooks are experimental (shipping builds rarely export FString/FText). Prefer localization files (Content/Paks *.locres via UE4SS/FModel); /hook unreal is a last resort.");
  }
  if((p.engines||[]).includes("Godot")){
    a.push("Godot engine detected. Godot exports no text API, so Frida capture is very limited. Prefer the game's .translation / CSV resources inside the .pck.");
  }
  if((p.runtimes||[]).includes(".NET/Mono")) a.push(".NET/Mono runtime present — mono_* hooks (unity_mono) should work.");
  const imp=p.imports||{};
  if(imp.lua&&imp.lua.length){ a.push("Main exe imports the Lua C API: "+imp.lua.slice(0,12).join(", ")+" -> /hook lua is the right target (or /hook_exports with these names). "); }
  for(const e of ["RPG Maker MV","RPG Maker MZ","RPG Maker XP/VX/Ace","Ren'Py","Kirikiri"]){
    if((p.engines||[]).includes(e)) a.push(e+" detected: text lives in data/script files, translate those directly (see routes). Frida is not the right tool here.");
  }
  if(!(p.engines||[]).length&&!(p.runtimes||[]).length){
    a.push("No known engine/runtime signature. Fallback: /pe <main_exe> to read its import table, pick string/localization functions, then /hook_exports <names> --arg N --enc ansi; also /strings on the big data_files listed.");
  }
  if(!a.length) a.push("No strong signal — start with /files + /pe <main_exe>, then choose /hook generic or /hook_exports.");
  return a;
}

class App{
  constructor(startDir){
    this.gameDir=path.resolve(startDir||process.cwd());
    this.lastScan=null;
    this.fc=new FridaCtrl();
  }
  _resolve(p){ return path.isAbsolute(p)?p:path.join(this.gameDir,p); }
  _autoHookTarget(){
    const s=this.lastScan||{};
    if((s.runtimes||[]).includes("Lua")) return "lua";
    if((s.engines||[]).includes("Unity") && !s.il2cpp) return "unity_mono";
    if((s.engines||[]).includes("Unreal")) return "unreal";
    if((s.engines||[]).includes("Godot")) return "godot";
    return "generic";
  }

  // ---- auto-install frida -----------------------------------------
  async _ensureFrida(){
    if(isFridaOk()) return true;
    const pkgRootHint=path.join(__dirname,"..");
    // Never install silently: only on an interactive terminal, after a yes.
    if(process.env.NA_HOOK_NO_AUTOINSTALL||!process.stdin.isTTY||!process.stdout.isTTY){
      console.log(yellow("frida chưa được cài — các lệnh /attach, /spawn, /hook, /inject sẽ không chạy.")+dim('  Cài: cd "'+pkgRootHint+'" && npm install frida'));
      return false;
    }
    const answer=await new Promise(res=>{ const rl=readline.createInterface({input:process.stdin,output:process.stdout}); rl.question(yellow("frida chưa được cài. Cài ngay bằng npm (vài chục MB)? [y/N] "),a=>{ rl.close(); res(a); }); });
    if(!/^(y|yes|c|có|co)$/i.test(String(answer).trim())){ console.log(dim("bỏ qua — các lệnh phân tích tĩnh vẫn dùng được.")); return false; }
    console.log(yellow("đang cài frida..."));
    const pkgRoot=path.join(__dirname,"..");
    const pkgs=["frida","pe-library"];
    const npmCmd=process.platform==="win32"?"npm.cmd":"npm";
    console.log(dim("  $ "+npmCmd+" install "+pkgs.join(" ")+"   (trong "+pkgRoot+")"));
    try{
      const r=spawnSync(npmCmd,["install"].concat(pkgs,["--no-audit","--no-fund"]),{cwd:pkgRoot,stdio:"inherit",shell:process.platform==="win32"});
      if(r.error) throw r.error;
      if(r.status!==0) throw new Error("npm install exited "+r.status);
    }catch(e){
      console.error(red("Tự cài thất bại: ")+e.message);
      console.error(dim('Cài thủ công: cd "'+pkgRoot+'" && npm install frida'));
      return false;
    }
    const ok=loadFrida();
    if(ok) console.log(green("\u2713 Đã cài & nạp frida thành công."));
    else console.error(red("Vẫn không nạp được frida sau khi cài. Thử chạy lại na-hook."));
    return ok;
  }

  // ---- live hint line + tab completion (best-effort, TTY only) ----
  _setupHints(rl){
    this._hintActive=false; this._hintsBroken=false;
    let buf=""; const self=this;
    try{ readline.emitKeypressEvents(process.stdin); }catch(e){ this._hintsBroken=true; return; }
    process.stdin.on("keypress",function(str,key){
      if(self._hintsBroken) return;
      try{
        if(key&&key.name==="tab"){ self._clearHint(); return; }                       // native completer fills the line
        if(key&&key.name==="backspace"){ if(buf.length) buf=buf.slice(0,-1); self._showHint(auto.hintFor(buf)); return; }
        if(key&&(key.ctrl||key.meta)){ self._clearHint(); return; }
        if(key&&["arrowleft","arrowright","up","down","home","end"].indexOf(key.name)>=0){ self._clearHint(); return; }
        if(str&&!key.ctrl&&!key.meta&&str.length===1){ buf+=str; self._showHint(auto.hintFor(buf)); }
      }catch(e){ self._hintsBroken=true; }
    });
    rl.on("line",function(){ buf=""; self._clearHint(); });
  }
  _showHint(text){
    if(!process.stdout.isTTY||this._hintsBroken) return;
    try{
      process.stdout.write(this._hintActive?"\x1b[1B\x1b[2K":"\x1b[1B");
      if(text) process.stdout.write(dim(text));
      process.stdout.write("\x1b[1A");
      this._hintActive=!!text;
    }catch(e){ this._hintsBroken=true; }
  }
  _clearHint(){
    if(!process.stdout.isTTY||!this._hintActive) return;
    try{ process.stdout.write("\x1b[1B\x1b[2K\x1b[1A"); this._hintActive=false; }catch(e){ this._hintsBroken=true; }
  }

  // ---- static commands --------------------------------------------
  cmd_scan(arg){
    const p=this._resolve(arg)||this.gameDir;
    if(!fs.existsSync(p)||!fs.statSync(p).isDirectory()){ throw new Error("not a directory: "+p); }
    console.log(cyan("Scanning ")+p+" ...");
    const t0=Date.now();
    this.lastScan=detect.detect(p);
    this.gameDir=p;
    console.log(green(detect.formatReport(this.lastScan)));
    const _elapsed = ((Date.now() - t0) / 1000).toFixed(2);
    console.log(dim("time " + _elapsed + "s"));
  }
  cmd_info(){ if(!this.lastScan) throw new Error("no scan yet. run /scan [path]"); console.log(green(detect.formatReport(this.lastScan))); }

  // ---- game profile (for humans and for AI) ------------------------
  async cmd_profile(arg){
    const asJson=/(^|\s)--json(?=\s|$)/.test(arg||"");
    const pArg=pathArg(String(arg||"").replace(/(^|\s)--json(?=\s|$)/g," "));
    const p=this._resolve(pArg)||this.gameDir;
    if(!fs.existsSync(p)||!fs.statSync(p).isDirectory()){ throw new Error("not a directory: "+p); }
    const scan=detect.detect(p);
    this.lastScan=scan; this.gameDir=p;

    let exeBits=null, imports=null;
    if(scan.main_exe){
      try{ const info=pe.readPeInfo(scan.main_exe); exeBits=info.bits||null; }catch(e){}
      try{
        const [names,err]=await pe.getImports(scan.main_exe);
        if(names) imports={ total:names.length,
          lua:names.filter(n=>/^lua/i.test(n)).slice(0,40),
          mono:names.filter(n=>/mono/i.test(n)).slice(0,20) };
      }catch(e){}
    }

    // big non-code files = likely text/data containers
    const dataFiles=[];
    (function walk(dp,depth){ if(depth>4) return; let es; try{es=fs.readdirSync(dp,{withFileTypes:true});}catch(e){return;} for(const ent of es){ const full=path.join(dp,ent.name); if(ent.isDirectory()) walk(full,depth+1); else { try{ const st=fs.statSync(full); const ext=path.extname(ent.name).toLowerCase(); if(st.size>=50*1024&&![".exe",".dll",".so",".bin",".pak",".w3d",".md5"].includes(ext)) dataFiles.push({file:path.relative(p,full),size_kb:Math.round(st.size/1024)}); }catch(e){} } } })(p,0);
    dataFiles.sort((a,b)=>b.size_kb-a.size_kb);

    const profile={ tool:"na-hook",
      dir:p,
      engines:scan.engines,
      il2cpp:scan.il2cpp===null?null:!!scan.il2cpp,
      runtimes:scan.runtimes,
      arch:scan.arch||null,
      main_exe:scan.main_exe?path.relative(p,scan.main_exe):null,
      exe_candidates:scan.exe_candidates||[],
      exe_bits:exeBits,
      imports:imports,
      data_files:dataFiles.slice(0,15),
      notes:scan.notes||[] };
    profile.routes=recommendRoutes(profile);
    try{ profile.fonts=fonts.checkFonts(p).slice(0,20); }catch(e){ profile.fonts=[]; }
    profile.advice=buildAdvice(profile).map(x=>profile.main_exe?x.split("<main_exe>").join('"'+profile.main_exe+'"'):x);

    if(asJson){ console.log(JSON.stringify(profile,null,2)); return; }

    console.log(bold("GAME PROFILE — ")+p);
    console.log(detect.formatReport(scan));
    if(imports) console.log("  imports  : "+imports.total+" total"+(imports.lua.length?" | lua: "+imports.lua.join(", "):"")+(imports.mono.length?" | mono: "+imports.mono.slice(0,8).join(", "):""));
    if(dataFiles.length){ console.log(bold("  big data files (top "+Math.min(10,dataFiles.length)+"):")); for(const d of dataFiles.slice(0,10)) console.log("    "+String(d.size_kb+" KB").padStart(10)+"  "+d.file); }
    console.log(bold("\nSuggested next steps (tự động) — hoặc paste /profile --json vào AI để được tư vấn cho đúng game:"));
    for(const s of profile.advice) console.log(green("  • ")+s);
    if(profile.fonts.length){
      const bad=profile.fonts.filter(f=>!f.ok);
      console.log(bold("  fonts     : ")+profile.fonts.length+" file(s), "+(bad.length?yellow(bad.length+" without full Vietnamese coverage"):green("all cover Vietnamese"))+dim("  (/fonts for details)"));
    } else console.log(bold("  fonts     : ")+dim("no loose .ttf/.otf (fonts are inside engine assets) — check Vietnamese rendering in game"));
    console.log(bold("\nRecommended route per engine:"));
    for(const r of profile.routes){
      console.log("  "+cyan(r.engine)+"  route="+r.route+dim("  (frida: "+r.frida+")"));
      console.log(dim("    tools: ")+r.tools.join("; "));
      for(const st of r.steps) console.log(dim("    - ")+st);
    }
    console.log(dim('  JSON: /profile'+(pArg?" "+pArg:"")+" --json"));
  }

  cmd_files(arg){
    const root=this._resolve(arg)||this.gameDir;
    if(!fs.existsSync(root)||!fs.statSync(root).isDirectory()){ throw new Error("not a directory: "+root); }
    const rows=[];
    (function walk(dp){
      let es; try{es=fs.readdirSync(dp,{withFileTypes:true});}catch(e){return;}
      for(const ent of es){ const full=path.join(dp,ent.name); if(ent.isDirectory()) walk(full); else { try{rows.push([fs.statSync(full).size,path.relative(root,full)]);}catch(e){} } }
    })(root);
    rows.sort((a,b)=>b[0]-a[0]);
    console.log(bold("top "+Math.min(60,rows.length)+" files by size (under "+root+"):"));
    for(const [sz,rel] of rows.slice(0,60)) console.log("  "+human(sz).padStart(12)+" "+rel);
  }

  async cmd_pe(arg){
    if(!arg){ throw new Error("usage: /pe <file>"); }
    const p=this._resolve(arg);
    if(!fs.existsSync(p)||!fs.statSync(p).isFile()){ throw new Error("no file: "+p); }
    const info=pe.readPeInfo(p);
    console.log(bold(path.basename(p)));
    console.log("  bits      : "+({32:"x86 (32-bit)",64:"x64 (64-bit)"}[info.bits]||"?"));
    console.log("  subsystem : "+(info.subsystem||"?"));
    console.log("  size      : "+human(info.size||0));
    const [names,err]=await pe.getImports(p);
    if(names===null){ console.log(dim("imports   : unavailable ("+err+")")); }
    else{
      console.log("  imports   : "+names.length+" total");
      const lua=names.filter(n=>/^lua/i.test(n));
      const mono=names.filter(n=>/mono/i.test(n));
      if(lua.length) console.log(green("  lua fns   : ")+lua.slice(0,40).join(", "));
      if(mono.length) console.log(green("  mono fns  : ")+mono.slice(0,20).join(", "));
    }
  }

  cmd_strings(arg){
    const parts=arg.split(/\s+/).filter(Boolean);
    if(!parts.length){ throw new Error("usage: /strings <file> [minlen]"); }
    const p=this._resolve(parts[0]);
    const minlen=/^\d+$/.test(parts[1]||"")?parseInt(parts[1],10):4;
    if(!fs.existsSync(p)||!fs.statSync(p).isFile()){ throw new Error("no file: "+p); }
    const strs=pe.fileStrings(p,minlen);
    console.log(bold(strs.length+" strings in "+path.basename(p)+" (minlen="+minlen+")"));
    for(const s of strs.slice(0,200)) console.log("  "+s.slice(0,160));
    if(strs.length>200) console.log(dim("  ... ("+(strs.length-200)+" more; use /dump or a tool to export all)"));
  }

  // ---- dynamic commands -------------------------------------------
  async cmd_attach(arg){
    if(!arg){ throw new Error("usage: /attach <process_name|pid>"); }
    const pid=await this.fc.attach(arg); console.log(green("attached to ")+arg+" (pid "+pid+")");
  }
  async cmd_spawn(arg){
    const parts=arg.split(/\s+/).filter(Boolean);
    if(!parts.length){ throw new Error("usage: /spawn <exe> [args...]"); }
    const exe=this._resolve(parts[0]);
    if(!fs.existsSync(exe)) throw new Error("no file: "+exe);
    const pid=await this.fc.spawn(exe,parts.slice(1)); console.log(green("spawned (paused) ")+path.basename(exe)+" (pid "+pid+")"); console.log(dim("load a hook with /hook <target>, then /resume"));
  }
  async cmd_resume(){
    if(!this.fc.session) throw new Error("not attached. use /spawn first.");
    if(!this.fc._spawned) throw new Error("nothing to resume: process was attached, not spawned (it is already running)");
    await this.fc.resume(); console.log(green("resumed"));
  }
  async cmd_modules(){ const mods=await this.fc.modules(); console.log(bold(mods.length+" modules")); for(const m of mods) console.log("  "+m); }

  async cmd_hook(arg){
    let target=(arg||"").trim().toLowerCase();
    if(!target){ throw new Error("usage: /hook <lua|unity_mono|generic|auto>"); }
    if(target==="auto"){ target=this._autoHookTarget(); console.log(dim("auto-selected hook: ")+cyan(target)); }
    await this.fc.loadHook(target); console.log(green("loaded hook: ")+target); for(const [ts,kind,text] of this.fc.lastEvents(5)) console.log("  ["+kind+"] "+text);
  }
  async cmd_hook_exports(arg){
    const tokens=arg.split(/\s+/).filter(Boolean);
    if(!tokens.length){ throw new Error("usage: /hook_exports <n1,n2,...> [--arg N] [--enc ansi|utf16]"); }
    let names=tokens[0], enc="ansi", aidx=1;
    for(let i=1;i<tokens.length;i++){ if(tokens[i]==="--arg"&&i+1<tokens.length){aidx=parseInt(tokens[++i],10);} else if(tokens[i]==="--enc"&&i+1<tokens.length){enc=tokens[++i];} }
    if(isNaN(aidx)||aidx<0) throw new Error("invalid --arg: must be a non-negative integer (default 1)");
    if(enc!=="ansi"&&enc!=="utf16") throw new Error("invalid --enc: ansi or utf16");
    if(aidx>20){ console.log(yellow("warning: --arg "+aidx+" is unusually high — most string functions use arg 1 or 2")); }
    await this.fc.hookExports(names,enc,aidx); console.log(green("hooking exports (arg="+aidx+", enc="+enc+"): ")+names); for(const [ts,kind,text] of this.fc.lastEvents(5)) console.log("  ["+kind+"] "+text);
  }

  cmd_log(arg){
    const n=/^\d+$/.test(arg||"")?parseInt(arg,10):50;
    const caps=this.fc.captures;
    if(!caps.length){ console.log(yellow("no captures yet (load a hook and let the game run)")); return; }
    console.log(bold("last "+Math.min(n,caps.length)+" of "+caps.length+" captures:"));
    for(const [ts,fn,text] of caps.slice(-n)) console.log("  ["+dim(fn)+"] "+text.slice(0,200));
  }
  cmd_search(arg){
    if(!arg){ throw new Error("usage: /search <pattern>"); }
    let match;
    try{ const rx=new RegExp(arg,"i"); match=t=>rx.test(t); }
    catch(e){ const low=arg.toLowerCase(); match=t=>t.toLowerCase().includes(low); }
    const hits=this.fc.captures.filter(([,fn,t])=>match(t));
    console.log(bold(hits.length+" matches:"));
    for(const [ts,fn,t] of hits.slice(0,200)) console.log("  ["+dim(fn)+"] "+t.slice(0,200));
  }
  cmd_dump(arg){
    if(!arg){ throw new Error("usage: /dump <out.txt>"); }
    const out=this._resolve(pathArg(arg));
    const lines=this.fc.captures.map(([,fn,text])=>{ const clean=text.replace(/[\t\n\r]/g," "); return fn+"\t"+clean; });
    fs.writeFileSync(out,lines.join("\n")+(lines.length? "\n":""),"utf8");
    console.log(green("dumped "+this.fc.captures.length+" lines -> "+out));
  }
  cmd_events(arg){
    const n=/^\d+$/.test(arg||"")?parseInt(arg,10):20;
    const ev=this.fc.lastEvents(n);
    if(!ev.length){ console.log(yellow("no events")); return; }
    for(const [ts,kind,text] of ev) console.log("  ["+(kind==="info"?green(kind):red(kind))+"] "+text);
  }

  cmd_list_hooks(){
    const hooks=this.fc.availableHooks();
    if(!hooks.length){ console.log(yellow("no hook scripts found")); return; }
    console.log(bold(hooks.length+" hook scripts available:"));
    for(const h of hooks) console.log("  /hook "+cyan(h));
  }

  async cmd_translate(arg){
    const parts=splitArgs(arg);
    if(!parts.length) throw new Error("usage: /translate <translations.json>");
    return this.injectFile(parts[0],"utf8");
  }

  async cmd_inject(arg){
    const parts=splitArgs(arg);
    if(!parts.length) throw new Error("usage: /inject <translations.json> [utf8|utf16]");
    return this.injectFile(parts[0], /^(utf8|utf16)$/i.test(parts[1]||"")?parts[1].toLowerCase():"utf8");
  }

  async injectFile(file, encMode="utf8"){
    const p=this._resolve(file);
    if(!fs.existsSync(p)||!fs.statSync(p).isFile()) throw new Error("no file: "+p);
    const t=new TranslateModule();
    const v=t.validate(t.readFile(p));
    if(!v.valid){ for(const e of v.errors.slice(0,20)) console.log(red("  ✗ ")+e); throw new Error(v.errors.length+" validation error(s) — fix them before injecting (see /validate)"); }
    const usable=await this.fc.injectFromMap(p,encMode);
    console.log(green("injected "+usable+" translated entries")+dim(" ("+v.stats.untranslated+" untranslated, "+v.warnings.length+" warnings) from "+path.basename(p)));
    console.log(dim("capture hook keeps running; new untranslated strings: /untranslated"));
    for(const [ts,kind,text] of this.fc.lastEvents(6)) console.log("  ["+kind+"] "+text);
  }

  // ---- translation files ------------------------------------------
  /** /export <file.json|.csv|.po|.tsv> [--from captures|untranslated|<translations.json>] [--lang vi] [--format json|csv|po|proxy_tsv] */
  cmd_export(arg){
    const tokens=splitArgs(arg);
    let out=null, from="captures", lang="", format=null;
    for(let i=0;i<tokens.length;i++){
      if(tokens[i]==="--from"&&tokens[i+1]) from=tokens[++i];
      else if(tokens[i]==="--lang"&&tokens[i+1]) lang=tokens[++i];
      else if(tokens[i]==="--format"&&tokens[i+1]) format=tokens[++i];
      else if(!out) out=tokens[i];
    }
    if(!out) throw new Error("usage: /export <file.json|.csv|.po|.tsv> [--from captures|untranslated|<translations.json>] [--lang vi]");
    return this.exportTranslations({ out, from, lang, format });
  }

  /** opts: { out, from: "captures"|"untranslated"|<path>, lang, format } */
  exportTranslations({ out, from="captures", lang="", format=null }){
    const outPath=this._resolve(out);
    const ext=path.extname(outPath).toLowerCase();
    format=format||({".json":"json",".csv":"csv",".po":"po",".tsv":"proxy_tsv"})[ext];
    if(!["json","csv","po","proxy_tsv"].includes(format)) throw new Error("unknown format for "+out+" (use .json/.csv/.po/.tsv or --format)");
    const t=new TranslateModule();
    let items;
    if(from==="captures") items=this.fc.captures;
    else if(from==="untranslated") items=this.fc.misses;
    else { const fp=this._resolve(from); if(!fs.existsSync(fp)) throw new Error("no file: "+fp); items=t.readFile(fp).strings; }
    if(format==="json"){
      if(!Array.isArray(items[0]||[])) throw new Error("JSON export takes captures/untranslated; to copy a translation file just copy it");
      const r=t.exportJSON(items,outPath,{mergeFrom:outPath,language:lang});
      console.log(green("wrote "+outPath)+"  total "+r.total+" (kept "+r.kept+", added "+r.added+" new from "+from+")");
      return;
    }
    if(format==="proxy_tsv"&&Array.isArray(items[0]||[])) throw new Error("proxy_tsv needs translated pairs: use --from <translations.json>");
    const n=format==="csv"?t.exportCSV(items,outPath):format==="po"?t.exportPO(items,outPath,lang||"vi","na-hook"):t.exportProxyTSV(items,outPath);
    console.log(green("wrote "+n+" entries -> "+outPath)+dim(" ("+format+")"));
  }

  cmd_validate(arg){
    const f=pathArg(arg);
    if(!f) throw new Error("usage: /validate <translations.json>");
    const p=this._resolve(f);
    if(!fs.existsSync(p)) throw new Error("no file: "+p);
    const t=new TranslateModule();
    const r=t.validate(t.readFile(p));
    console.log(bold(path.basename(p))+": "+r.stats.total+" entries, "+r.stats.translated+" translated, "+r.stats.untranslated+" untranslated");
    for(const e of r.errors.slice(0,50)) console.log(red("  ✗ ")+e);
    if(r.errors.length>50) console.log(dim("  ... "+(r.errors.length-50)+" more errors"));
    for(const w of r.warnings.slice(0,50)) console.log(yellow("  ! ")+w);
    if(r.warnings.length>50) console.log(dim("  ... "+(r.warnings.length-50)+" more warnings"));
    if(!r.valid) throw new Error(r.errors.length+" validation error(s)");
    console.log(green("OK")+(r.warnings.length?dim(" ("+r.warnings.length+" warnings)"):""));
  }

  /** Next batch of entries to translate (JSON, for AI agents). opts: {file, offset, limit, only} */
  translationBatch({ file, offset=0, limit=50, only="untranslated" }){
    const p=this._resolve(file);
    if(!fs.existsSync(p)) throw new Error("no file: "+p);
    const t=new TranslateModule();
    const r=t.batch(t.readFile(p),{offset,limit,only});
    console.log(JSON.stringify(r,null,1));
    if(r.matched>offset+r.items.length) console.log("more: call again with offset="+(offset+r.items.length));
    return r;
  }

  /** Write translations / glossary into the file. opts: {file, entries:[{key|index,value}], glossary:[{term,translation,note}]} */
  translationApply({ file, entries=[], glossary=null }){
    const p=this._resolve(file);
    if(!fs.existsSync(p)) throw new Error("no file: "+p);
    const t=new TranslateModule();
    const data=t.readFile(p);
    const r=t.apply(data,entries,glossary);
    t.writeFile(p,data);
    const v=t.validate(data);
    console.log("applied "+r.applied+" / "+(entries||[]).length+(glossary&&glossary.length?", glossary now "+data.glossary.length+" terms":"")+" — progress "+v.stats.translated+"/"+v.stats.total);
    for(const x of r.rejected) console.log("REJECTED #"+x.index+" "+JSON.stringify(x.key)+": "+x.errors.join("; "));
    for(const k of r.unknown) console.log("UNKNOWN key (not in file): "+JSON.stringify(k));
    for(const w of r.warnings.slice(0,30)) console.log("warning "+w);
    if(r.rejected.length||r.unknown.length) throw new Error(r.rejected.length+" rejected, "+r.unknown.length+" unknown — fix and resend those entries only ("+r.applied+" applied)");
    return r;
  }

  cmd_untranslated(arg){
    const n=/^\d+$/.test(arg||"")?parseInt(arg,10):50;
    const m=this.fc.misses;
    if(!this.fc.injected) console.log(yellow("no translations injected yet (/inject <file>)"));
    console.log(bold(m.length+" untranslated strings seen")+(m.length?dim(" (last "+Math.min(n,m.length)+"; export: /export translations.json --from untranslated)"):""));
    for(const [ts,fn,text] of m.slice(-n)) console.log("  ["+dim(fn)+"] "+text.slice(0,200));
  }

  // ---- DLL proxy (no Frida at play time) ---------------------------
  cmd_proxy_scan(arg){
    const root=this._resolve(pathArg(arg));
    if(!fs.existsSync(root)||!fs.statSync(root).isDirectory()) throw new Error("not a directory: "+root);
    const list=scanProxyCandidates(root);
    if(!list.length){ console.log(yellow("no DLL exports a supported function (")+Object.keys(SUPPORTED).join(", ")+yellow("). The text API is probably linked statically — use Frida (/hook) instead.")); return; }
    console.log(bold(list.length+" proxy candidate(s):"));
    for(const c of list) console.log("  "+cyan(c.dll)+"  ("+c.bits+"-bit, "+c.exports+" exports)  intercept: "+c.supported.join(", "));
  }

  /** /dll_proxy <game.dll> [--fns a,b] [--tr translations.json] [--out dir] */
  cmd_dll_proxy(arg){
    const tokens=splitArgs(arg);
    let dll=null, fns=null, tr=null, out=null;
    for(let i=0;i<tokens.length;i++){
      if(tokens[i]==="--fns"&&tokens[i+1]) fns=tokens[++i].split(",").map(x=>x.trim()).filter(Boolean);
      else if(tokens[i]==="--tr"&&tokens[i+1]) tr=this._resolve(tokens[++i]);
      else if(tokens[i]==="--out"&&tokens[i+1]) out=this._resolve(tokens[++i]);
      else if(!dll) dll=this._resolve(tokens[i]);
    }
    if(!dll) throw new Error("usage: /dll_proxy <game.dll> [--fns lua_tolstring,...] [--tr translations.json] [--out dir]");
    const r=new DllProxyGenerator().generate({ originalDll:dll, functions:fns, translationFile:tr, outDir:out });
    console.log(green("proxy project for "+r.dllName+" ("+r.bits+"-bit) -> ")+r.outDir);
    console.log("  intercept : "+r.intercepted.join(", "));
    console.log("  forwarded : "+r.forwarded+" exports to "+r.origName+(r.noname?" (+"+r.noname+" by ordinal)":""));
    if(r.translations!=null) console.log("  translations: "+r.translations+" pairs in na-hook-translations.tsv");
    console.log("  files     : "+r.files.join(", "));
    for(const w of r.warnings) console.log(yellow("  ! ")+w);
    console.log(bold("next: ")+"run build.bat, then install.bat (renames the game DLL; undo with uninstall.bat)");
  }

  cmd_fonts(arg){
    const root=this._resolve(pathArg(arg));
    if(!fs.existsSync(root)||!fs.statSync(root).isDirectory()) throw new Error("not a directory: "+root);
    const list=fonts.checkFonts(root);
    if(!list.length) console.log(yellow("no .ttf/.otf/.ttc files under ")+root+yellow(" — fonts are packed in engine assets."));
    for(const f of list){
      if(f.error) console.log("  "+red("? ")+f.file+dim("  ("+f.error+")"));
      else console.log("  "+(f.ok?green("✓ "):red("✗ "))+f.file+"  "+f.covered+"/"+f.total+" Vietnamese letters"+(f.ok?"":dim("  missing e.g. ")+f.missing_sample));
    }
    console.log(bold("tips:"));
    for(const t of fonts.FONT_ADVICE) console.log(dim("  - ")+t);
  }

  cmd_help(){ console.log(HELP); }

  async dispatch(line){
    line=line.trim();
    if(!line) return;
    if(!line.startsWith("/")){ console.log(dim("commands start with '/'. type /help")); return; }
    const m=line.slice(1).match(/^(\S+)(?:\s+(.*))?$/);
    if(!m){ return; }
    const name=(m[1]||"").toLowerCase(); let arg=(m[2]||"").trim();
    if(name==="quit"||name==="exit"){ this._quit=true; return; }
    const H={scan:a=>this.cmd_scan(a),profile:a=>this.cmd_profile(a),info:()=>this.cmd_info(),files:a=>this.cmd_files(a),pe:a=>this.cmd_pe(a),strings:a=>this.cmd_strings(a),attach:a=>this.cmd_attach(a),spawn:a=>this.cmd_spawn(a),resume:()=>this.cmd_resume(),modules:()=>this.cmd_modules(),hook:a=>this.cmd_hook(a),hook_exports:a=>this.cmd_hook_exports(a),list_hooks:()=>this.cmd_list_hooks(),translate:a=>this.cmd_translate(a),inject:a=>this.cmd_inject(a),export:a=>this.cmd_export(a),validate:a=>this.cmd_validate(a),untranslated:a=>this.cmd_untranslated(a),proxy_scan:a=>this.cmd_proxy_scan(a),fonts:a=>this.cmd_fonts(a),dll_proxy:a=>this.cmd_dll_proxy(a),log:a=>this.cmd_log(a),search:a=>this.cmd_search(a),dump:a=>this.cmd_dump(a),events:a=>this.cmd_events(a),help:()=>this.cmd_help()};
    const h=H[name];
    if(!h){ console.log(red("unknown command: /")+name+dim("  (see /help)")); return; }
    try{ await h(arg); }catch(e){ console.log(red("error: ")+e.message); }
  }

  async run(){
    await this._ensureFrida();
    console.log(bold("na-hook ")+dim("(frida: "+(isFridaOk()?"ok":"NOT INSTALLED")+")"));
    console.log(dim("game dir: ")+this.gameDir);
    if(!isFridaOk()) console.log(yellow("note: frida chưa khả dụng — /attach, /spawn, /hook sẽ không chạy"));
    if(fs.existsSync(this.gameDir)&&fs.statSync(this.gameDir).isDirectory()) this.cmd_scan("");
    else console.log(yellow("starting dir is not a folder; use /scan <path> to point at a game"));

    const interactive=!!process.stdin.isTTY;
    const rl=readline.createInterface({input:process.stdin,output:process.stdout,prompt:"fg> ",terminal:interactive});
    if(interactive){
      try{ rl.setCompletions(auto.makeCompleter()); }catch(e){}
      this._setupHints(rl);
      console.log(dim("gõ /help để xem lệnh · Tab để hoàn thành câu lệnh"));
    }
    this._quit=false;
    rl.prompt();
    for await (const line of rl){
      if(this._quit) break;
      await this.dispatch(line);
      if(this._quit) break;
      rl.prompt();
    }
    rl.close();
    await this.fc.stop();
    console.log(dim("bye."));
  }
}

function parseArgs(argv){
  if(!argv.length) return {dir:null};
  const first=argv[0];
  if(first==="run") return {dir:argv[1]||null};
  if(first==="profile"){
    const rest=argv.slice(1);
    return {profile:true,dir:rest.find(t=>!t.startsWith("--"))||null,json:rest.includes("--json")};
  }
  if(first.startsWith("-")) return {help:true};
  const looksPath=path.isAbsolute(first)||/^[A-Za-z]:[\\/]/.test(first)||first.includes("/")||first.includes("\\");
  if(looksPath) return {dir:first};
  try{ if(fs.existsSync(first)&&fs.statSync(first).isDirectory()) return {dir:first}; }catch(e){}
  return {help:true,bad:first};
}

// ---- MCP auto-config -------------------------------------------------
// Never destroys a user's config: files that are not plain JSON (comments,
// YAML) are left untouched and a snippet is printed instead; every write keeps
// a .na-hook.bak copy of the previous file.

function detectMcpClients(home=os.homedir(), env=process.env, platform=process.platform){
  const clients=[];
  const exists=p=>{ try{ return fs.existsSync(p); }catch(e){ return false; } };
  const add=(id,name,configPath,type,format)=>clients.push({id,name,configPath,type,format:format||"json"});
  // opencode: global config lives in ~/.config/opencode (all platforms)
  const ocDir=path.join(home,".config","opencode");
  const oc=[path.join(ocDir,"opencode.json"),path.join(ocDir,"opencode.jsonc"),path.join(home,".opencode","opencode.json")].find(exists);
  if(oc) add("opencode","opencode",oc,"opencode",/\.jsonc$/.test(oc)?"jsonc":"json");
  else if(exists(ocDir)) add("opencode","opencode",path.join(ocDir,"opencode.json"),"opencode");
  // Claude Code (CLI): user-scope servers in ~/.claude.json
  if(exists(path.join(home,".claude.json"))) add("claude-code","Claude Code (CLI)",path.join(home,".claude.json"),"mcpServers");
  // Claude Desktop
  const cdDir=platform==="win32"?path.join(env.APPDATA||path.join(home,"AppData","Roaming"),"Claude")
    :platform==="darwin"?path.join(home,"Library","Application Support","Claude"):path.join(home,".config","Claude");
  if(exists(cdDir)) add("claude-desktop","Claude Desktop",path.join(cdDir,"claude_desktop_config.json"),"mcpServers");
  // Cursor: global ~/.cursor/mcp.json
  const cuDir=path.join(home,".cursor");
  if(exists(cuDir)) add("cursor","Cursor",path.join(cuDir,"mcp.json"),"mcpServers");
  return clients;
}

/** Command that starts the MCP server, as [command, ...args]. */
function defaultMcpCommand(){
  const bin=path.join(__dirname,"..","bin","na-hook-mcp.js");
  if(/[\\/]_npx[\\/]/.test(__dirname)) return ["npx","-y","na-hook","mcp"];   // temp npx dir: don't pin it
  return [process.execPath,path.resolve(bin)];
}
function normalizeMcpCommand(parts){
  const last=parts[parts.length-1]||"";
  return (/na-hook-mcp(\.js)?$/i.test(last)||last==="mcp")?parts:parts.concat("mcp");
}

/**
 * Merge the na-hook server into a client's config text.
 * Returns { ok:true, text, existed } or { ok:false, error, snippet }.
 */
function mergeMcpConfig(existingText, client, cmdParts){
  const entry=client.type==="opencode"
    ? {mcp:{"na-hook":{type:"local",command:cmdParts,enabled:true}}}
    : {mcpServers:{"na-hook":{command:cmdParts[0],args:cmdParts.slice(1)}}};
  const snippet=JSON.stringify(entry,null,2);
  let existing={};
  const raw=String(existingText||"").replace(/^\uFEFF/,"");
  if(raw.trim()){
    try{ existing=JSON.parse(raw); }
    catch(e){ return {ok:false,error:"cannot parse "+client.configPath+" as plain JSON ("+e.message+"); it may contain comments. Not modified.",snippet}; }
    if(!existing||typeof existing!=="object"||Array.isArray(existing)) return {ok:false,error:client.configPath+" is not a JSON object. Not modified.",snippet};
  }
  const key=Object.keys(entry)[0];
  const merged=Object.assign({},existing);
  merged[key]=Object.assign({},(existing[key]&&typeof existing[key]==="object")?existing[key]:{},entry[key]);
  return {ok:true,text:JSON.stringify(merged,null,2)+"\n",existed:!!(existing[key]&&existing[key]["na-hook"])};
}

/** na-hook mcp-config [--agent <id>] [--cmd <command...>] [--print] */
async function cmdMcpConfig(argv){
  const args=splitArgs((argv||[]).map(a=>/\s/.test(a)?'"'+a+'"':a).join(" "));
  let agent=null, cmdParts=null, printOnly=false;
  for(let i=0;i<args.length;i++){
    if(args[i]==="--agent"&&args[i+1]) agent=args[++i];
    else if(args[i]==="--print") printOnly=true;
    else if(args[i]==="--cmd"){ cmdParts=args.slice(i+1); break; }
  }
  cmdParts=normalizeMcpCommand(cmdParts&&cmdParts.length?cmdParts:defaultMcpCommand());
  const clients=detectMcpClients();
  if(printOnly||!clients.length){
    if(!clients.length) console.log(yellow("Không phát hiện AI agent nào (opencode, Claude Code, Claude Desktop, Cursor). Thêm thủ công:"));
    console.log(JSON.stringify({mcpServers:{"na-hook":{command:cmdParts[0],args:cmdParts.slice(1)}}},null,2));
    return 0;
  }
  let client=null;
  if(agent){
    client=clients.find(c=>c.id===agent);
    if(!client){ console.log(red("không tìm thấy agent: ")+agent+dim("  (có: "+clients.map(c=>c.id).join(", ")+")")); return 1; }
  } else {
    if(!process.stdin.isTTY){ console.log(red("cần --agent <"+clients.map(c=>c.id).join("|")+"> khi không chạy trong terminal")); return 1; }
    console.log(bold("\nPhát hiện các AI agent sau:"));
    clients.forEach((c,i)=>console.log(`  ${i+1}. ${c.name}  ${dim("("+c.configPath+")")}`));
    console.log(`  ${clients.length+1}. ${dim("Bỏ qua (config thủ công)")}`);
    const rl=readline.createInterface({input:process.stdin,output:process.stdout});
    const answer=await new Promise(res=>rl.question(cyan("\nChọn agent để config (1-"+(clients.length+1)+"): "),res));
    rl.close();
    client=clients[parseInt(answer,10)-1];
    if(!client){ console.log(dim("Đã bỏ qua.")); return 0; }
  }
  let text="";
  try{ text=fs.existsSync(client.configPath)?fs.readFileSync(client.configPath,"utf8"):""; }catch(e){ console.log(red("không đọc được: ")+e.message); return 1; }
  const r=client.format==="jsonc"&&text.trim()?{ok:false,error:client.configPath+" is JSONC (may contain comments). Not modified.",snippet:mergeMcpConfig("",client,cmdParts).text}:mergeMcpConfig(text,client,cmdParts);
  if(!r.ok){
    console.log(yellow(r.error));
    console.log(dim("Thêm đoạn này vào file thủ công:"));
    console.log(r.snippet);
    return 1;
  }
  fs.mkdirSync(path.dirname(client.configPath),{recursive:true});
  if(text) fs.writeFileSync(client.configPath+".na-hook.bak",text,"utf8");
  fs.writeFileSync(client.configPath,r.text,"utf8");
  console.log(green("\u2713 "+(r.existed?"Đã cập nhật":"Đã thêm")+" na-hook vào: ")+client.configPath+(text?dim("  (backup: .na-hook.bak)"):""));
  console.log(dim("lệnh: ")+cmdParts.join(" "));
  console.log(dim("Khởi động lại ")+client.name+dim(" để nạp MCP server."));
  return 0;
}

function main(argv){
  if(argv[0]==="mcp"){ mcp.runMcpServer(); return 0; }
  if(argv[0]==="mcp-config"){ return cmdMcpConfig(argv.slice(1)); }
  const {dir,help,bad,profile,json}=parseArgs(argv);
  if(help){
    console.log(bold("na-hook")+" - Game Translation Toolkit");
    console.log("\nUsage:");
    console.log("  na-hook                       # use current directory");
    console.log('  na-hook run "C:\\Games\\X"      # a specific directory');
    console.log('  na-hook "C:\\Games\\X"          # same (positional)');
    console.log("  na-hook mcp                     # run MCP server (stdio) for AI agents");
    console.log("  na-hook mcp-config [--agent <id>] [--print] [--cmd <cmd...>]  # add na-hook to an AI agent's MCP config");
    console.log('  na-hook profile [dir] [--json] # one-shot game profile (no frida needed, for AI)');
    if(bad) console.log(yellow("note: '"+bad+"' is not a directory; use: na-hook run <dir>"));
    return 0;
  }
  if(profile){
    const app=new App(dir);
    app.cmd_profile((dir||"")+(json?" --json":"")).catch(e=>{ console.error(red(e.stack||e.message)); process.exitCode=1; });
    return 0;
  }
  const app=new App(dir);
  app.run().catch(e=>{ console.error(red(e.stack||e.message)); process.exitCode=1; });
  return 0;
}

module.exports={main,App,splitArgs,detectMcpClients,mergeMcpConfig,normalizeMcpCommand};
