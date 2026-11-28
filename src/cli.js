"use strict";
const fs=require("fs"), path=require("path"), os=require("os");
const readline=require("readline");
const detect=require("./detect");
const pe=require("./pe");
const {FridaCtrl,loadFrida,isFridaOk}=require("./frida-ctrl");
const {ElevatedFridaCtrl}=require("./elevated-ctrl");
const auto=require("./autocomplete");
const {spawnSync}=require("child_process");
const mcp=require("./mcp-server");
const {TranslateModule}=require("./translate");
const nativeGen=require("./native-gen");
const {recommendRoutes}=require("./routes");
const fonts=require("./fonts");
const unreal=require("./unreal");
const templateMatch=require("./template-match");
const {flattenMap}=require("./frida-ctrl");
const inventory=require("./inventory");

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
  /inventory [path] [--refresh]
                               Game file inventory: cached scan -> summary + largest files
  /pe <file>                   PE info + import table of an exe/dll
  /strings <file> [minlen]     Extract ASCII/UTF16 strings from any file

  /attach <name|pid> [--elevated]
                               Attach Frida to a running process (--elevated: UAC helper, offline games only)
  /spawn <exe> [args...] [--elevated]
                               Launch a game with Frida injected (paused; --elevated: UAC helper)
  /resume                      Resume a spawned (paused) process
  /stop                        End the target session (kills a spawned game) + close the helper
  /detach                      Detach without killing the game + close the helper
  /modules                     List loaded modules of the attached process

  /hook <unity|lua|unity_mono|unreal|godot|generic|tag_detect|auto>
                               Load a capture hook (auto = pick by detection)
  /hook_exports <n1,n2,...> [--arg N] [--enc ansi|utf16]
                               Hook arbitrary exported functions by name (N=0-based arg index)

  /list_hooks                  List all available hook scripts

  /export <file> [--from captures|untranslated|<tr.json>] [--lang vi]
                               Write captures to translations.json (merges, keeps
                               finished values) or .csv/.po/.tsv (native runtime format).
                               --from also accepts untranslated.txt from the native runtime
  /validate <tr.json>          Check placeholders/tags, duplicates, progress
  /inject <tr.json> [utf8|utf16]  Validate + inject translations (capture keeps running)
  /translate <tr.json>         Same as /inject <file> utf8
  /untranslated [n]            Strings seen while injecting that have no translation

  /fonts [dir]                 Check game fonts for Vietnamese glyph coverage

  /unity_extract [path]        Read TextAsset/MonoBehaviour text from Unity assets (UnityPy)
                               and merge it into translations.json — translate before playing

  Unreal (UE4/UE5) — all files in the work dir, game folder untouched:
  /unreal_extract [--aes KEY]  Unpack Localization (.locres) from the game paks (needs repak)
  /unreal_import [culture] [tr.json]   .locres texts of a culture (default en) -> translations.json
  /unreal_build [culture] [tr.json]    Translated .locres -> patch pak zz_na-hook_P.pak (work dir)
  /unreal_mount [pak]          Show the patch pak to the engine in RAM (after /spawn, before /resume)
  /native [--exe game.exe] [--tr tr.json]
                               Generate the native runtime project in the work dir
                               (launcher + DLL, play without Frida, game folder untouched)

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
    a.push("Lua runtime detected -> /spawn <main_exe> (or /attach <process name>), then /hook lua, then /resume. Play the game, then /log and /export translations.json. To play without Frida later: /native (launcher + runtime DLL, nothing added to the game folder).");
  }
  if((p.engines||[]).includes("Unity")){
    a.push("Unity "+(p.il2cpp?"IL2CPP":"Mono")+" detected -> /spawn <main_exe>, /hook unity, /resume (hooks Text/TMP_Text/TextMesh/TextElement/GUIContent setters through the "+(p.il2cpp?"il2cpp":"mono")+" API; capture + in-memory translation, nothing written to the game folder).");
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
    this.inventoryCache=null;
    this.fc=new FridaCtrl();
  }
  _resolve(p){ return path.isAbsolute(p)?p:path.join(this.gameDir,p); }

  // ---- work directory: everything na-hook writes lives OUTSIDE the game folder ----
  // Default ~/.na-hook/games/<game folder name>; override with NA_HOOK_WORKDIR.
  get workDir(){
    if(process.env.NA_HOOK_WORKDIR) return path.resolve(process.env.NA_HOOK_WORKDIR);
    const name=path.basename(this.gameDir).replace(/[^\w .-]/g,"_")||"game";
    return path.join(os.homedir(),".na-hook","games",name);
  }
  _under(dir,p){
    const d=path.resolve(dir).toLowerCase(), x=path.resolve(p).toLowerCase();
    return x===d||x.startsWith(d.endsWith(path.sep)?d:d+path.sep);
  }
  // Inside the game folder, unless it is inside our own work dir (e.g. the "game dir"
  // is still the user's home because no game was selected yet).
  _inGame(p){ return this._under(this.gameDir,p)&&!this._under(this.workDir,p); }
  /** Path of a file na-hook reads/writes (translations, dumps, builds): relative -> work dir. */
  _work(p){ return path.isAbsolute(p)?p:path.join(this.workDir,p); }
  /** Same as _work, and refuses locations inside the game folder (na-hook never adds files there). */
  _workOut(p){
    const out=this._work(p);
    if(this._inGame(out)) throw new Error("refusing to write inside the game folder ("+out+"). na-hook keeps all its files in "+this.workDir+" (set NA_HOOK_WORKDIR to change).");
    fs.mkdirSync(path.dirname(out),{recursive:true});
    return out;
  }
  _autoHookTarget(){
    const s=this.lastScan||{};
    if((s.runtimes||[]).includes("Lua")) return "lua";
    if((s.engines||[]).includes("Unity")) return "unity";              // UI text setters, IL2CPP + Mono
    if((s.engines||[]).includes("Unreal")) return "unreal";
    if((s.engines||[]).includes("Godot")) return "godot";
    return "generic";
  }

  // ---- game inventory (one cached snapshot + bounded queries) ------
  /** Cache key for a game root; Windows path comparison is case-insensitive. */
  inventoryRootKey(p){
    const norm=path.resolve(p);
    return process.platform==="win32"?norm.toLowerCase():norm;
  }
  /**
   * One cached inventory snapshot per game root, queried without rescanning.
   * opts: { dir?, refresh?, offset?, limit?, kind?, extension?, name_contains?, min_size?, sort?, maxBytes? }
   * Returns the bounded query response (files/summary/highlights/errors + paging metadata).
   */
  async gameInventory(options){
    options=options||{};
    const target=options.dir?this._resolve(String(options.dir)):this.gameDir;
    const prevGameDir=this.gameDir;
    const prevCache=this.inventoryCache;
    const queryOpts={offset:options.offset,limit:options.limit,kind:options.kind,extension:options.extension,name_contains:options.name_contains,min_size:options.min_size,sort:options.sort};
    if(options.maxBytes!=null) queryOpts.maxBytes=options.maxBytes;
    try{
      let manifest=null;
      const key=this.inventoryRootKey(target);
      const cached=this.inventoryCache;
      if(!options.refresh && cached && cached.rootKey===key) manifest=cached.manifest;
      let response;
      if(manifest){
        this.gameDir=target; // cache hit: the resolved root is also the current game dir (keep cache + gameDir consistent)
        response=inventory.queryInventory(manifest,queryOpts);
        response.cached=true;
      }else{
        const scan=await inventory.scanInventory(target);
        this.gameDir=target; // a new root keeps its own work dir for the new manifest
        const payload=await inventory.writeInventory(scan,this._workOut("inventory.json"));
        response=inventory.queryInventory(payload,queryOpts);
        response.cached=false;
        this.inventoryCache={rootKey:key,manifest:payload};
      }
      return response;
    }catch(e){
      this.gameDir=prevGameDir;
      this.inventoryCache=prevCache;
      throw e;
    }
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

  /** /inventory [path] [--refresh] — compact human summary from the cached inventory snapshot. */
  async cmd_inventory(arg){
    const tokens=splitArgs(arg||"");
    let refresh=false, target=null;
    for(const t of tokens){ if(t==="--refresh") refresh=true; else if(target===null) target=t; }
    const dir=this._resolve(pathArg(target||""));
    const res=await this.gameInventory({dir,refresh});
    console.log(bold("INVENTORY — ")+dir);
    console.log("  files   : "+res.summary.files+" regular / "+res.summary.symlinks+" symlink(s) / "+res.summary.directories+" director(ies)");
    console.log("  bytes   : "+human(res.summary.total_bytes));
    console.log("  manifest: "+res.manifest_file);
    console.log("  errors  : "+(res.errors?res.errors.total:0));
    const largest=(res.highlights&&res.highlights.largest&&res.highlights.largest.files)||[];
    for(const f of largest.slice(0,5)) console.log("    "+human(f.size_bytes)+"  "+f.path);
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
  /** Factory for the elevated remote controller (tests override this to inject the helper transport). */
  _newElevatedCtrl(){
    return new ElevatedFridaCtrl({ workDir:this.workDir, gameRoot:this.gameDir, pkg:require("../package.json").version });
  }
  /**
   * One target session per App, elevation is explicit only:
   * elevated:true  -> a fresh elevated helper + remote controller;
   * default        -> the local FridaCtrl (a retained remote controller is replaced by a fresh local one).
   * Never kills/swaps an ACTIVE target: the caller must stop/detach it first.
   */
  _newLocalCtrl(){ return new FridaCtrl(); }
  /**
   * Atomic controller transition: the candidate is built WITHOUT being published, App.fc is only
   * replaced after the start succeeds, and a failed start keeps the previous controller (and its
   * retained captures). `_starting` rejects concurrent starts before either can launch a helper.
   */
  async _startWith(elevated,start){
    if(this._starting) throw new Error("a target start is already in progress; wait for it to finish");
    if(this.fc.session) throw new Error("a target session is already active; stop/detach it before starting another target");
    this._starting=true;
    const prev=this.fc;
    let candidate=null;
    try{
      const remote=prev instanceof ElevatedFridaCtrl;
      candidate=elevated?this._newElevatedCtrl():(remote?this._newLocalCtrl():prev);
      const pid=await start(candidate);
      this.fc=candidate;
      return pid;
    }catch(e){
      if(candidate&&candidate!==prev){ try{ await candidate.stop(); }catch(e2){} }
      this.fc=prev;
      throw e;
    }finally{ this._starting=false; }
  }
  async attachTarget(target,{elevated=false}={}){
    const pid=await this._startWith(elevated,(fc)=>fc.attach(target));
    console.log(green("attached to ")+target+" (pid "+pid+")"+(elevated?dim("  [elevated helper]"):""));
    return pid;
  }
  async spawnGame(exe,args=[],{elevated=false}={}){
    const pid=await this._startWith(elevated,(fc)=>fc.spawn(exe,args));
    console.log(green("spawned (paused) ")+path.basename(exe)+" (pid "+pid+")"+(elevated?dim("  [elevated helper]"):""));
    console.log(dim("load a hook with /hook <target>, then /resume"));
    return pid;
  }
  /** /stop — end the target session (kills a spawned game, detaches otherwise) and close the helper. */
  async cmd_stop(){
    await this.fc.stop();
    console.log(green("stopped")+dim("  (captures/misses retained; start a new target with /spawn or /attach)"));
  }
  /** /detach — detach without killing the game; the elevated helper (if any) shuts down too. */
  async cmd_detach(){
    await this.fc.detach();
    console.log(green("detached")+dim("  (captures/misses retained; start a new target with /spawn or /attach)"));
  }
  async cmd_attach(arg){
    const tokens=splitArgs(arg||"");
    const elevated=tokens.indexOf("--elevated")>=0;
    const target=tokens.filter(t=>t!=="--elevated").join(" ").trim();
    if(!target){ throw new Error("usage: /attach <process_name|pid> [--elevated]"); }
    await this.attachTarget(target,{elevated});
  }
  async cmd_spawn(arg){
    const parts=splitArgs(arg||"");
    const elevated=parts.indexOf("--elevated")>=0;
    const rest=parts.filter(t=>t!=="--elevated");
    if(!rest.length){ throw new Error("usage: /spawn <exe> [args...] [--elevated]"); }
    const exe=this._resolve(rest[0]);
    if(!fs.existsSync(exe)) throw new Error("no file: "+exe);
    await this.spawnGame(exe,rest.slice(1),{elevated});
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
    const out=this._workOut(pathArg(arg));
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
    const p=this._work(file);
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
    const outPath=this._workOut(out);
    const ext=path.extname(outPath).toLowerCase();
    format=format||({".json":"json",".csv":"csv",".po":"po",".tsv":"proxy_tsv"})[ext];
    if(!["json","csv","po","proxy_tsv"].includes(format)) throw new Error("unknown format for "+out+" (use .json/.csv/.po/.tsv or --format)");
    const t=new TranslateModule();
    let items;
    if(from==="captures") items=this.fc.captures;
    else if(from==="untranslated") items=this.fc.misses;
    else {
      const fp=this._work(from); if(!fs.existsSync(fp)) throw new Error("no file: "+fp);
      if(/\.txt$/i.test(fp)){   // untranslated.txt from the native runtime: one escaped string per line
        const unesc=x=>x.replace(/\\(.)/g,(m,c)=>c==="n"?"\n":c==="t"?"\t":c==="r"?"\r":c);
        items=fs.readFileSync(fp,"utf8").split(/\r?\n/).filter(Boolean).map(l=>[0,"native",unesc(l)]);
      } else items=t.readFile(fp).strings;
    }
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
    const p=this._work(f);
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
    const p=this._work(file);
    if(!fs.existsSync(p)) throw new Error("no file: "+p);
    const t=new TranslateModule();
    const r=t.batch(t.readFile(p),{offset,limit,only});
    console.log(JSON.stringify(r,null,1));
    if(r.matched>offset+r.items.length) console.log("more: call again with offset="+(offset+r.items.length));
    return r;
  }

  /** Write translations / glossary into the file. opts: {file, entries:[{key|index,value}], glossary:[{term,translation,note}]} */
  translationApply({ file, entries=[], glossary=null }){
    const p=this._work(file);
    if(this._inGame(p)) throw new Error("refusing to write inside the game folder: "+p);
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

  // ---- Unity static extraction (UnityPy) ----
  _python(){
    const { spawnSync }=require("child_process");
    const cands=process.env.NA_HOOK_PYTHON?[[process.env.NA_HOOK_PYTHON]]:(process.platform==="win32"?[["py","-3"],["python"],["python3"]]:[["python3"],["python"]]);
    for(const c of cands){ const r=spawnSync(c[0],c.slice(1).concat(["-c","import sys;print(sys.version_info[0])"]),{encoding:"utf8"}); if(r.status===0&&/3/.test(r.stdout)) return c; }
    return null;
  }
  /** Extract TextAsset / MonoBehaviour text with UnityPy and merge it into translations.json. */
  unityExtract({ source=null, file="translations.json" }={}){
    const { spawnSync }=require("child_process");
    const py=this._python();
    if(!py) throw new Error("Python 3 not found (set NA_HOOK_PYTHON). Then: pip install UnityPy");
    const src=source?this._resolve(source):this.gameDir;
    const outJson=this._workOut(path.join("unity","extract.json"));
    const r=spawnSync(py[0],py.slice(1).concat([path.join(__dirname,"py","unity_extract.py"),src,outJson]),{encoding:"utf8",maxBuffer:256*1024*1024});
    if(r.status===3) throw new Error("UnityPy is not installed for "+py.join(" ")+": run  "+py.join(" ")+" -m pip install UnityPy");
    if(r.status!==0) throw new Error("unity_extract failed: "+(r.stderr||r.stdout||"").trim().slice(0,800));
    const res=JSON.parse(fs.readFileSync(outJson,"utf8"));
    const tr=this._workOut(file);
    const st=new TranslateModule().exportJSON(res.strings.map(x=>[0,x.source,x.text]),tr,{ mergeFrom:tr });
    console.log("unity assets: "+res.files+" files, "+res.strings.length+" strings"+(res.monobehaviours_without_typetree?", "+res.monobehaviours_without_typetree+" MonoBehaviours skipped (no type tree: IL2CPP build)":"")+(res.errors.length?", "+res.errors.length+" unreadable":""));
    console.log("merged into "+tr+": "+st.added+" new (total "+st.total+")");
    return { files:res.files, strings:res.strings.length, added:st.added, noTypetree:res.monobehaviours_without_typetree };
  }

  // ---- play with Frida: spawn + mount + inject + resume, RAM only ----
  async play({ exe=null, file="translations.json" }={}){
    if(!(await this._ensureFrida())) throw new Error("frida is required for na-hook play (or use /native to build the launcher)");
    const scan=detect.detect(this.gameDir); this.lastScan=scan;
    const gameExe=exe?this._resolve(exe):scan.main_exe;
    if(!gameExe||!fs.existsSync(gameExe)) throw new Error("game exe not found"+(exe?": "+gameExe:" (use --exe)"));
    const tr=this._work(file);
    if(!fs.existsSync(tr)) throw new Error("no translation file: "+tr);
    const pid=await this.fc.spawn(gameExe,[]);
    console.log(green("spawned ")+path.basename(gameExe)+" (pid "+pid+")");
    const pak=path.join(this.workDir,"unreal",unreal.PATCH_NAME);
    if(unreal.paksDir(this.gameDir)&&fs.existsSync(pak)) await this.unrealMount({});
    await this.injectFile(tr);
    await this.fc.resume();
    console.log(green("playing with translations")+dim(" — close the game to finish; untranslated strings are merged into "+path.basename(tr)));
    const why=await this.fc.waitDetached();
    const n=this.fc.misses.length;
    if(n){
      new TranslateModule().exportJSON(this.fc.misses,tr,{ mergeFrom:tr });
      console.log(green("game closed ("+why+"): ")+n+" untranslated strings added to "+tr);
    } else console.log(green("game closed ("+why+"): no new untranslated strings"));
    return n;
  }

  // ---- native runtime (play without Frida, game folder untouched) ----
  /** opts: { exe (relative to game dir or absolute), file (translations.json) } */
  nativeBuild({ exe=null, file="translations.json" }={}){
    const scan=detect.detect(this.gameDir);
    const gameExe=exe?this._resolve(exe):scan.main_exe;
    if(!gameExe||!fs.existsSync(gameExe)) throw new Error("game exe not found"+(exe?": "+gameExe:" (pass exe)"));
    const bits=pe.readPeInfo(gameExe).bits;
    if(!bits) throw new Error("cannot read the architecture of "+gameExe);
    const tr=this._work(file);
    let ue=null;
    const pak=path.join(this.workDir,"unreal",unreal.PATCH_NAME), pd=unreal.paksDir(this.gameDir);
    if(pd&&fs.existsSync(pak)) ue={ paksDir:pd, pak };
    const outDir=this._workOut(path.join("native",bits+"bit"));
    const r=nativeGen.generate({ outDir, gameExe, bits, translationFile:fs.existsSync(tr)?tr:null, unreal:ue });
    console.log(green("native runtime project ("+bits+"-bit) -> ")+r.outDir);
    console.log("  game      : "+gameExe);
    console.log("  translations: "+(r.translations==null?yellow("none yet (export translations.json, then run again)"):r.translations+" pairs"));
    if(ue) console.log("  unreal    : virtual mount of "+path.basename(pak)+" into "+pd);
    console.log(bold("next: ")+(r.needsBuild?"run build.bat once, then play.bat":"play.bat (already built; translations refreshed)"));
    return r;
  }

  // ---- Unreal (UE4 / UE5): .locres <-> translations.json, patch pak, virtual mount ----
  _translator(file){
    const t=new TranslateModule();
    const flat=flattenMap(t.readFile(this._work(file)));
    const L=templateMatch.compileTemplates(flat);
    return s=>Object.prototype.hasOwnProperty.call(flat,s)?flat[s]:templateMatch.matchTemplate(L,s);
  }
  unrealExtract({ aesKey=null }={}){
    const r=unreal.extract({ gameDir:this.gameDir, workDir:this.workDir, aesKey });
    const version=unreal.pickVersion(r.paks);
    fs.writeFileSync(path.join(this.workDir,"unreal","extract.json"),JSON.stringify({ paks:r.paks, version, paks_dir:unreal.paksDir(this.gameDir) },null,2));
    const okN=r.paks.filter(p=>p.ok).length;
    console.log("paks: "+okN+"/"+r.paks.length+" read (pak version "+(version||"?")+") -> "+r.root);
    for(const p of r.paks.filter(p=>!p.ok)) console.log("  FAILED "+path.basename(p.pak)+": "+p.error);
    const c=unreal.cultures(r.root);
    console.log(".locres files: "+r.locres.length+"  cultures: "+(Object.entries(c).map(([k,v])=>k+"("+v+")").join(", ")||"none"));
    if(!r.locres.length) throw new Error("no .locres found"+(r.paks.some(p=>/aes|encrypt|key/i.test(p.error||""))?" — the paks look encrypted: pass the game's AES key (aes_key)":" — text may be hard-coded or in IoStore-only containers"));
    return { cultures:c, version };
  }
  unrealImport({ culture="en", file="translations.json" }={}){
    const root=path.join(this.workDir,"unreal","extract");
    const out=this._workOut(file);
    const t=new TranslateModule();
    const data=fs.existsSync(out)?t.readFile(out):{ metadata:{ tool:"na-hook", created:new Date().toISOString(), language:"", format_version:"1.0", source:"unreal:"+culture }, strings:[] };
    const r=unreal.importToMap(root,culture,data);
    if(!r.files) throw new Error("no '"+culture+"' .locres in "+root+" (cultures: "+Object.keys(unreal.cultures(root)).join(", ")+")");
    t.writeFile(out,data);
    console.log("imported "+r.added+" new strings from "+r.files+" .locres ("+culture+") -> "+out+"  (total "+r.total+")");
  }
  unrealBuild({ culture="en", file="translations.json", pack=true }={}){
    let meta={}; try{ meta=JSON.parse(fs.readFileSync(path.join(this.workDir,"unreal","extract.json"),"utf8")); }catch(e){}
    const r=unreal.buildPatch({ workDir:this.workDir, culture, translate:this._translator(file), version:meta.version, pack });
    console.log("translated "+r.translated+"/"+r.total+" entries in "+r.files+" .locres ("+culture+")");
    console.log(r.pakPath?"patch pak: "+r.pakPath+"  (game folder untouched; load it with unreal_mount before frida_resume)":"translated .locres: "+r.buildRoot);
    return r;
  }
  async unrealMount({ pak=null }={}){
    const dir=unreal.paksDir(this.gameDir);
    if(!dir) throw new Error("no Content/Paks folder found under "+this.gameDir);
    const real=pak?this._work(pak):path.join(this.workDir,"unreal",unreal.PATCH_NAME);
    if(!fs.existsSync(real)) throw new Error("no patch pak at "+real+" (run unreal_build)");
    if(this._inGame(real)) throw new Error("the patch pak must live outside the game folder: "+real);
    await this.fc.mountUnreal(dir,[{ name:unreal.PATCH_NAME, real }]);
    console.log("virtual mount: "+unreal.PATCH_NAME+" appears in "+dir+" (real file: "+real+")");
    for(const [ts,kind,text] of this.fc.lastEvents(3)) console.log("  ["+kind+"] "+text);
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
    const H={scan:a=>this.cmd_scan(a),profile:a=>this.cmd_profile(a),info:()=>this.cmd_info(),files:a=>this.cmd_files(a),inventory:a=>this.cmd_inventory(a),pe:a=>this.cmd_pe(a),strings:a=>this.cmd_strings(a),attach:a=>this.cmd_attach(a),spawn:a=>this.cmd_spawn(a),resume:()=>this.cmd_resume(),stop:()=>this.cmd_stop(),detach:()=>this.cmd_detach(),modules:()=>this.cmd_modules(),hook:a=>this.cmd_hook(a),hook_exports:a=>this.cmd_hook_exports(a),list_hooks:()=>this.cmd_list_hooks(),translate:a=>this.cmd_translate(a),inject:a=>this.cmd_inject(a),export:a=>this.cmd_export(a),validate:a=>this.cmd_validate(a),untranslated:a=>this.cmd_untranslated(a),unreal_extract:a=>{ const t=splitArgs(a); const i=t.indexOf("--aes"); return this.unrealExtract({ aesKey:i>=0?t[i+1]:null }); },
      unreal_import:a=>{ const t=splitArgs(a); return this.unrealImport({ culture:t[0]||"en", file:t[1]||"translations.json" }); },
      unreal_build:a=>{ const t=splitArgs(a); return this.unrealBuild({ culture:t[0]||"en", file:t[1]||"translations.json" }); },
      unreal_mount:a=>this.unrealMount({ pak:pathArg(a)||null }),fonts:a=>this.cmd_fonts(a),unity_extract:a=>this.unityExtract({ source:pathArg(a)||null }),native:a=>{ const t=splitArgs(a); const ie=t.indexOf("--exe"), it=t.indexOf("--tr"); return this.nativeBuild({ exe:ie>=0?t[ie+1]:null, file:it>=0?t[it+1]:"translations.json" }); },log:a=>this.cmd_log(a),search:a=>this.cmd_search(a),dump:a=>this.cmd_dump(a),events:a=>this.cmd_events(a),help:()=>this.cmd_help()};
    const h=H[name];
    if(!h){ console.log(red("unknown command: /")+name+dim("  (see /help)")); return; }
    try{ await h(arg); }catch(e){ console.log(red("error: ")+e.message); }
  }

  async run(){
    await this._ensureFrida();
    console.log(bold("na-hook ")+dim("(frida: "+(isFridaOk()?"ok":"NOT INSTALLED")+")"));
    console.log(dim("game dir: ")+this.gameDir);
    console.log(dim("work dir: ")+this.workDir+dim("  (translations, dumps, builds — never written into the game folder)"));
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
  if(first==="play"){
    const rest=argv.slice(1); const opt=k=>{ const i=rest.indexOf(k); return i>=0?rest[i+1]:null; };
    const dir=rest.find((t,i)=>!t.startsWith("--")&&!(i>0&&rest[i-1].startsWith("--")))||null;
    return {play:true,dir,exe:opt("--exe"),tr:opt("--tr")};
  }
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
  const {dir,help,bad,profile,json,play,exe,tr}=parseArgs(argv);
  if(play){
    const app=new App(dir);
    return app.play({ exe, file:tr||"translations.json" }).then(()=>app.fc.stop()).then(()=>0,e=>{ console.error(red("play failed: ")+e.message); return 1; });
  }
  if(help){
    console.log(bold("na-hook")+" - Game Translation Toolkit");
    console.log("\nUsage:");
    console.log("  na-hook                       # use current directory");
    console.log('  na-hook run "C:\\Games\\X"      # a specific directory');
    console.log('  na-hook "C:\\Games\\X"          # same (positional)');
    console.log('  na-hook play "C:\\Games\\X" [--exe Game.exe] [--tr translations.json]  # play translated (Frida, RAM only)');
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
