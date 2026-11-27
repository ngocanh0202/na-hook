"use strict";
const fs=require("fs"), path=require("path"), os=require("os");
const readline=require("readline");
const detect=require("./detect");
const pe=require("./pe");
const {FridaCtrl,loadFrida,isFridaOk}=require("./frida-ctrl");
const auto=require("./autocomplete");
const {spawnSync}=require("child_process");
const mcp=require("./mcp-server");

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

  /hook <lua|unity_mono|generic|auto>
                               Load a hook script (auto = pick by detection)
  /hook_exports <n1,n2,...> [--arg N] [--enc ansi|utf16]
                               Hook arbitrary exported functions by name (N=0-based arg index)

  /list_hooks                  List all available hook scripts

  /translate <file>            Inject translations from a JSON file (default utf8)
  /inject <file> [utf8|utf16]  Inject translations with explicit encoding mode

  /log [n]                     Show last n captured strings (default 50)
  /search <pattern>            Search captured strings (regex or substring)
  /dump <out.txt>              Export captures as TSV:  fn<TAB>text
  /events [n]                  Show hook info/error events

  /help                        This help
  /quit                        Exit
`.trim();

function human(n){
  for(const u of ["B","KB","MB","GB"]){ if(n<1024||u==="GB") return u==="B"?n+" B":(n/1).toFixed(1)+" "+u; n/=1024; }
}

// Deterministic advice: map a profile to concrete na-hook commands.
// (An external AI can refine this per game — see README "Quy trình game mới".)
function buildAdvice(p){
  const a=[];
  if((p.runtimes||[]).includes("Lua")){
    a.push("Lua runtime detected -> /spawn <main_exe> (or /attach <process name>), then /hook lua, then /resume. Play the game, then /log and /dump out.tsv.");
  }
  if((p.engines||[]).includes("Unity")){
    if(p.il2cpp){ a.push("Unity IL2CPP: mono_* exports are NOT available, so Frida text capture is limited. Prefer AssetRipper on the asset bundles, or /strings GameAssembly.dll to hunt function names."); }
    else { a.push("Unity Mono detected -> /spawn <main_exe>, /hook unity_mono, /resume."); }
  }
  if((p.engines||[]).includes("Unreal")){
    a.push("Unreal Engine detected -> /spawn <main_exe>, /hook unreal, /resume. Hooks FString/FText string functions.");
  }
  if((p.engines||[]).includes("Godot")){
    a.push("Godot engine detected -> /spawn <main_exe>, /hook godot, /resume. Hooks godot_print/godot_push_error exports.");
  }
  if((p.runtimes||[]).includes(".NET/Mono")) a.push(".NET/Mono runtime present — mono_* hooks (unity_mono) should work.");
  const imp=p.imports||{};
  if(imp.lua&&imp.lua.length){ a.push("Main exe imports the Lua C API: "+imp.lua.slice(0,12).join(", ")+" -> /hook lua is the right target (or /hook_exports with these names). "); }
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
    console.log(yellow("frida chưa được cài — đang tự động cài đặt..."));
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
    if(!fs.existsSync(p)||!fs.statSync(p).isDirectory()){ console.log(red("not a directory: ")+p); return; }
    console.log(cyan("Scanning ")+p+" ...");
    const t0=Date.now();
    this.lastScan=detect.detect(p);
    this.gameDir=p;
    console.log(green(detect.formatReport(this.lastScan)));
    const _elapsed = ((Date.now() - t0) / 1000).toFixed(2);
    console.log(dim("time " + _elapsed + "s"));
  }
  cmd_info(){ if(!this.lastScan){ console.log(yellow("no scan yet. run /scan [path]")); return; } console.log(green(detect.formatReport(this.lastScan))); }

  // ---- game profile (for humans and for AI) ------------------------
  async cmd_profile(arg){
    const tokens=(arg||"").split(/\s+/).filter(Boolean);
    const asJson=tokens.includes("--json");
    const pArg=tokens.find(t=>!t.startsWith("--"))||"";
    const p=this._resolve(pArg)||this.gameDir;
    if(!fs.existsSync(p)||!fs.statSync(p).isDirectory()){ console.log(red("not a directory: ")+p); return; }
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
      main_exe:scan.main_exe?path.basename(scan.main_exe):null,
      exe_bits:exeBits,
      imports:imports,
      data_files:dataFiles.slice(0,15),
      notes:scan.notes||[] };
    profile.advice=buildAdvice(profile);

    if(asJson){ console.log(JSON.stringify(profile,null,2)); return; }

    console.log(bold("GAME PROFILE — ")+p);
    console.log(detect.formatReport(scan));
    if(imports) console.log("  imports  : "+imports.total+" total"+(imports.lua.length?" | lua: "+imports.lua.join(", "):"")+(imports.mono.length?" | mono: "+imports.mono.slice(0,8).join(", "):""));
    if(dataFiles.length){ console.log(bold("  big data files (top "+Math.min(10,dataFiles.length)+"):")); for(const d of dataFiles.slice(0,10)) console.log("    "+String(d.size_kb+" KB").padStart(10)+"  "+d.file); }
    console.log(bold("\nSuggested next steps (tự động) — hoặc paste /profile --json vào AI để được tư vấn cho đúng game:"));
    for(const s of profile.advice) console.log(green("  • ")+s);
    console.log(dim('  JSON: /profile'+(pArg?" "+pArg:"")+" --json"));
  }

  cmd_files(arg){
    const root=this._resolve(arg)||this.gameDir;
    if(!fs.existsSync(root)||!fs.statSync(root).isDirectory()){ console.log(red("not a directory: ")+root); return; }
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
    if(!arg){ console.log(yellow("usage: /pe <file>")); return; }
    const p=this._resolve(arg);
    if(!fs.existsSync(p)||!fs.statSync(p).isFile()){ console.log(red("no file: ")+p); return; }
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
    if(!parts.length){ console.log(yellow("usage: /strings <file> [minlen]")); return; }
    const p=this._resolve(parts[0]);
    const minlen=/^\d+$/.test(parts[1]||"")?parseInt(parts[1],10):4;
    if(!fs.existsSync(p)||!fs.statSync(p).isFile()){ console.log(red("no file: ")+p); return; }
    const strs=pe.fileStrings(p,minlen);
    console.log(bold(strs.length+" strings in "+path.basename(p)+" (minlen="+minlen+")"));
    for(const s of strs.slice(0,200)) console.log("  "+s.slice(0,160));
    if(strs.length>200) console.log(dim("  ... ("+(strs.length-200)+" more; use /dump or a tool to export all)"));
  }

  // ---- dynamic commands -------------------------------------------
  async cmd_attach(arg){
    if(!arg){ console.log(yellow("usage: /attach <process_name|pid>")); return; }
    try{ const pid=await this.fc.attach(arg); console.log(green("attached to ")+arg+" (pid "+pid+")"); }
    catch(e){ console.log(red("attach failed: ")+e.message); }
  }
  async cmd_spawn(arg){
    const parts=arg.split(/\s+/).filter(Boolean);
    if(!parts.length){ console.log(yellow("usage: /spawn <exe> [args...]")); return; }
    const exe=this._resolve(parts[0]);
    try{ const pid=await this.fc.spawn(exe,parts.slice(1)); console.log(green("spawned (paused) ")+path.basename(exe)+" (pid "+pid+")"); console.log(dim("load a hook with /hook <target>, then /resume")); }
    catch(e){ console.log(red("spawn failed: ")+e.message); }
  }
  async cmd_resume(){ try{ await this.fc.resume(); console.log(green("resumed")); }catch(e){ console.log(red(e.message)); } }
  async cmd_modules(){ try{ const mods=await this.fc.modules(); console.log(bold(mods.length+" modules")); for(const m of mods) console.log("  "+m); }catch(e){ console.log(red(e.message)); } }

  async cmd_hook(arg){
    let target=(arg||"").trim().toLowerCase();
    if(!target){ console.log(yellow("usage: /hook <lua|unity_mono|generic|auto>")); return; }
    if(target==="auto"){ target=this._autoHookTarget(); console.log(dim("auto-selected hook: ")+cyan(target)); }
    try{ await this.fc.loadHook(target); console.log(green("loaded hook: ")+target); for(const [ts,kind,text] of this.fc.lastEvents(5)) console.log("  ["+kind+"] "+text); }
    catch(e){ console.log(red("hook failed: ")+e.message); }
  }
  async cmd_hook_exports(arg){
    const tokens=arg.split(/\s+/).filter(Boolean);
    if(!tokens.length){ console.log(yellow("usage: /hook_exports <n1,n2,...> [--arg N] [--enc ansi|utf16]")); return; }
    let names=tokens[0], enc="ansi", aidx=1;
    for(let i=1;i<tokens.length;i++){ if(tokens[i]==="--arg"&&i+1<tokens.length){aidx=parseInt(tokens[++i],10);} else if(tokens[i]==="--enc"&&i+1<tokens.length){enc=tokens[++i];} }
    if(isNaN(aidx)||aidx<0){ console.log(red("invalid --arg: must be a non-negative integer (default 1)")); return; }
    if(aidx>20){ console.log(yellow("warning: --arg "+aidx+" is unusually high — most string functions use arg 1 or 2")); }
    try{ await this.fc.hookExports(names,enc,aidx); console.log(green("hooking exports (arg="+aidx+", enc="+enc+"): ")+names); for(const [ts,kind,text] of this.fc.lastEvents(5)) console.log("  ["+kind+"] "+text); }
    catch(e){ console.log(red("hook_exports failed: ")+e.message); }
  }

  cmd_log(arg){
    const n=/^\d+$/.test(arg||"")?parseInt(arg,10):50;
    const caps=this.fc.captures;
    if(!caps.length){ console.log(yellow("no captures yet (load a hook and let the game run)")); return; }
    console.log(bold("last "+Math.min(n,caps.length)+" of "+caps.length+" captures:"));
    for(const [ts,fn,text] of caps.slice(-n)) console.log("  ["+dim(fn)+"] "+text.slice(0,200));
  }
  cmd_search(arg){
    if(!arg){ console.log(yellow("usage: /search <pattern>")); return; }
    let match;
    try{ const rx=new RegExp(arg,"i"); match=t=>rx.test(t); }
    catch(e){ const low=arg.toLowerCase(); match=t=>t.toLowerCase().includes(low); }
    const hits=this.fc.captures.filter(([,fn,t])=>match(t));
    console.log(bold(hits.length+" matches:"));
    for(const [ts,fn,t] of hits.slice(0,200)) console.log("  ["+dim(fn)+"] "+t.slice(0,200));
  }
  cmd_dump(arg){
    if(!arg){ console.log(yellow("usage: /dump <out.txt>")); return; }
    const out=this._resolve(arg);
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
    const parts=(arg||"").trim().split(/\s+/).filter(Boolean);
    if(!parts.length){ console.log(yellow("usage: /translate <translations.json>")); return; }
    const p=this._resolve(parts[0]);
    if(!fs.existsSync(p)||!fs.statSync(p).isFile()){ console.log(red("no file: ")+p); return; }
    try{
      const data=JSON.parse(fs.readFileSync(p,"utf8"));
      const count=data.strings?data.strings.length:0;
      console.log(bold("translation file: ")+path.basename(p));
      console.log(green(count+" entries loaded"));
      await this.fc.injectFromMap(p,"utf8");
    }catch(e){ console.log(red("error: ")+e.message); }
  }

  async cmd_inject(arg){
    const parts=(arg||"").trim().split(/\s+/).filter(Boolean);
    if(!parts.length){ console.log(yellow("usage: /inject <translations.json> [utf8|utf16]")); return; }
    const p=this._resolve(parts[0]);
    const encMode=/^(utf8|utf16)$/i.test(parts[1]||"")?parts[1].toLowerCase():"utf8";
    if(!fs.existsSync(p)||!fs.statSync(p).isFile()){ console.log(red("no file: ")+p); return; }
    try{
      const data=JSON.parse(fs.readFileSync(p,"utf8"));
      const count=data.strings?data.strings.length:0;
      console.log(bold("translation file: ")+path.basename(p));
      console.log(green(count+" entries loaded, encoding: "+encMode));
      await this.fc.injectFromMap(p,encMode);
    }catch(e){ console.log(red("error: ")+e.message); }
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
    const H={scan:a=>this.cmd_scan(a),profile:a=>this.cmd_profile(a),info:()=>this.cmd_info(),files:a=>this.cmd_files(a),pe:a=>this.cmd_pe(a),strings:a=>this.cmd_strings(a),attach:a=>this.cmd_attach(a),spawn:a=>this.cmd_spawn(a),resume:()=>this.cmd_resume(),modules:()=>this.cmd_modules(),hook:a=>this.cmd_hook(a),hook_exports:a=>this.cmd_hook_exports(a),list_hooks:()=>this.cmd_list_hooks(),translate:a=>this.cmd_translate(a),inject:a=>this.cmd_inject(a),log:a=>this.cmd_log(a),search:a=>this.cmd_search(a),dump:a=>this.cmd_dump(a),events:a=>this.cmd_events(a),help:()=>this.cmd_help()};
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

// ---- MCP auto-config detection ----
function detectMcpClients(){
  const home=os.homedir();
  const clients=[];
  // opencode
  const opencodeConfig=path.join(home,".opencode","opencode.json");
  if(fs.existsSync(opencodeConfig)){
    clients.push({id:"opencode",name:"opencode",configPath:opencodeConfig,type:"local"});
  }
  // Claude Code (CLI)
  const claudeCodeConfig=path.join(home,".claude.json");
  if(fs.existsSync(claudeCodeConfig)){
    clients.push({id:"claude-code",name:"Claude Code (CLI)",configPath:claudeCodeConfig,type:"claude"});
  }
  // Claude Desktop
  const claudeDesktopConfig=process.platform==="win32"
    ?path.join(process.env.APPDATA||"","Claude","claude_desktop_config.json")
    :path.join(home,"Library","Application Support","Claude","claude_desktop_config.json");
  if(fs.existsSync(claudeDesktopConfig)){
    clients.push({id:"claude-desktop",name:"Claude Desktop",configPath:claudeDesktopConfig,type:"claude"});
  }
  // Cursor
  const cursorConfig=process.platform==="win32"
    ?path.join(process.env.APPDATA||"","Cursor","mcp.json")
    :path.join(home,".config","Cursor","mcp.json");
  if(fs.existsSync(cursorConfig)){
    clients.push({id:"cursor",name:"Cursor",configPath:cursorConfig,type:"cursor"});
  }
  // Continue (Windsurf)
  const continueConfig=path.join(home,".continue","config.json");
  if(fs.existsSync(continueConfig)){
    clients.push({id:"continue",name:"Continue (Windsurf)",configPath:continueConfig,type:"continue"});
  }
  return clients;
}

function getMcpConfigForClient(client, naHookCmd){
  const cmd=naHookCmd||"na-hook";
  const cmdParts=cmd.split(/\s+/).filter(Boolean);
  if(client.type==="local"){ // opencode
    return {mcp:{"na-hook":{type:"local",command:[...cmdParts,"mcp"],enabled:true}}};
  }
  if(client.type==="claude"){ // Claude Code / Desktop
    return {mcpServers:{"na-hook":{command:cmdParts[0],args:[...cmdParts.slice(1),"mcp"]}}};
  }
  if(client.type==="cursor"){ // Cursor uses same format as Claude
    return {mcpServers:{"na-hook":{command:cmdParts[0],args:[...cmdParts.slice(1),"mcp"]}}};
  }
  if(client.type==="continue"){ // Continue uses mcpServers
    return {mcpServers:{"na-hook":{command:cmdParts[0],args:[...cmdParts.slice(1),"mcp"]}}};
  }
  return null;
}

async function cmdMcpConfig(argv){
  // Parse --cmd <command...> where command can have spaces
  let naHookCmd=null;
  const cmdMatch=argv.match(/--cmd\s+(.+)$/);
  if(cmdMatch) naHookCmd=cmdMatch[1].trim();
  const clients=detectMcpClients();
  if(!clients.length){
    console.log(yellow("Không phát hiện AI agent nào được cài (opencode, Claude, Cursor, Continue)."));
    console.log(dim("Cài đặt agent trước, hoặc config thủ công theo README."));
    return;
  }
  console.log(bold("\nPhát hiện các AI agent sau:"));
  clients.forEach((c,i)=>console.log(`  ${i+1}. ${c.name}  ${dim("("+c.configPath+")")}`));
  console.log(`  ${clients.length+1}. ${dim("Bỏ qua (config thủ công)")}`);
  const rl=readline.createInterface({input:process.stdin,output:process.stdout});
  const answer=await new Promise(res=>rl.question(cyan("\nChọn agent để config (1-"+(clients.length+1)+"): "),res));
  rl.close();
  const idx=parseInt(answer,10)-1;
  if(idx<0||idx>=clients.length){ console.log(dim("Đã bỏ qua.")); return; }
  const client=clients[idx];
  const config=getMcpConfigForClient(client,naHookCmd);
  if(!config){ console.log(red("Không hỗ trợ config cho: ")+client.name); return; }
  let existing={};
  try{ existing=JSON.parse(fs.readFileSync(client.configPath,"utf8")); }catch(e){}
  // Deep merge for mcp/mcpServers
  const merged=JSON.parse(JSON.stringify(existing));
  for(const [key,value] of Object.entries(config)){
    if(key==="mcp"||key==="mcpServers"){
      merged[key]={...(merged[key]||{}),...value};
    }else{
      merged[key]=value;
    }
  }
  fs.writeFileSync(client.configPath,JSON.stringify(merged,null,2),"utf8");
  console.log(green("\u2713 Đã cập nhật: ")+client.configPath);
  console.log(dim("Khởi động lại ")+client.name+dim(" để nạp MCP server."));
}

function main(argv){
  if(argv[0]==="mcp"){ mcp.runMcpServer(); return 0; }
  if(argv[0]==="mcp-config"){ return cmdMcpConfig(argv.slice(1).join(" ")).then(()=>0); }
  const {dir,help,bad,profile,json}=parseArgs(argv);
  if(help){
    console.log(bold("na-hook")+" - Game Translation Toolkit");
    console.log("\nUsage:");
    console.log("  na-hook                       # use current directory");
    console.log('  na-hook run "C:\\Games\\X"      # a specific directory');
    console.log('  na-hook "C:\\Games\\X"          # same (positional)');
    console.log("  na-hook mcp                     # run MCP server (stdio) for AI agents");
    console.log("  na-hook mcp-config [--cmd <cmd>] # auto-detect & config MCP for AI agents");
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

module.exports={main,App};
