"use strict";
const fs=require("fs"), path=require("path"), os=require("os");
const readline=require("readline");
const detect=require("./detect");
const pe=require("./pe");
const {FridaCtrl,loadFrida,isFridaOk}=require("./frida-ctrl");
const auto=require("./autocomplete");
const {spawnSync}=require("child_process");

// ---- minimal colour (plain when not a TTY) -------------------------
const USE_COLOR=process.stdout.isTTY;
function c(code,s){ return USE_COLOR?("\x1b["+code+"m"+s+"\x1b[0m"):s; }
const bold=s=>c("1",s), dim=s=>c("2",s), cyan=s=>c("36",s), green=s=>c("32",s), yellow=s=>c("33",s), red=s=>c("31",s);

const HELP=`
Available commands:
  /scan [path]                 Detect engine/runtime/arch in a game directory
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
                               Hook arbitrary exported functions by name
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
    if((s.engines||[]).includes("Unity")) return "unity_mono";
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
    else console.error(red("Vẫn không nạp được frida sau khi cài. Thử chạy lại na-frida."));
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
  cmd_help(){ console.log(HELP); }

  async dispatch(line){
    line=line.trim();
    if(!line) return;
    if(!line.startsWith("/")){ console.log(dim("commands start with '/'. type /help")); return; }
    const m=line.slice(1).match(/^(\S+)(?:\s+(.*))?$/);
    if(!m){ return; }
    const name=(m[1]||"").toLowerCase(); let arg=(m[2]||"").trim();
    if(name==="quit"||name==="exit"){ this._quit=true; return; }
    const H={scan:a=>this.cmd_scan(a),info:()=>this.cmd_info(),files:a=>this.cmd_files(a),pe:a=>this.cmd_pe(a),strings:a=>this.cmd_strings(a),attach:a=>this.cmd_attach(a),spawn:a=>this.cmd_spawn(a),resume:()=>this.cmd_resume(),modules:()=>this.cmd_modules(),hook:a=>this.cmd_hook(a),hook_exports:a=>this.cmd_hook_exports(a),log:a=>this.cmd_log(a),search:a=>this.cmd_search(a),dump:a=>this.cmd_dump(a),events:a=>this.cmd_events(a),help:()=>this.cmd_help()};
    const h=H[name];
    if(!h){ console.log(red("unknown command: /")+name+dim("  (see /help)")); return; }
    try{ await h(arg); }catch(e){ console.log(red("error: ")+e.message); }
  }

  async run(){
    await this._ensureFrida();
    console.log(bold("na-frida ")+dim("(frida: "+(isFridaOk()?"ok":"NOT INSTALLED")+")"));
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
  if(first.startsWith("-")) return {help:true};
  const looksPath=path.isAbsolute(first)||/^[A-Za-z]:[\\/]/.test(first)||first.includes("/")||first.includes("\\");
  if(looksPath) return {dir:first};
  try{ if(fs.existsSync(first)&&fs.statSync(first).isDirectory()) return {dir:first}; }catch(e){}
  return {help:true,bad:first};
}

function main(argv){
  const {dir,help,bad}=parseArgs(argv);
  if(help){
    console.log(bold("na-frida")+" - Frida-based game inspection CLI");
    console.log("\nUsage:");
    console.log("  na-frida                       # use current directory");
    console.log('  na-frida run "C:\\Games\\X"      # a specific directory');
    console.log('  na-frida "C:\\Games\\X"          # same (positional)');
    if(bad) console.log(yellow("note: '"+bad+"' is not a directory; use: na-frida run <dir>"));
    return 0;
  }
  const app=new App(dir);
  app.run().catch(e=>{ console.error(red(e.stack||e.message)); process.exitCode=1; });
  return 0;
}

module.exports={main,App};
