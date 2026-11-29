"use strict";
const path=require("path"), fs=require("fs");

let frida=null, FRIDA_OK=false;
function loadFrida(){ try{ frida=require("frida"); FRIDA_OK=true; }catch(e){ frida=null; FRIDA_OK=false; } return FRIDA_OK; }
loadFrida();
function isFridaOk(){ return FRIDA_OK; }

const HOOK_DIR=path.join(__dirname,"hooks");

// Substitute a placeholder literally. A function replacer is used on purpose:
// a plain replacement string would interpret `$&`, `$'`, `` $` `` and `$$`
// inside translations (e.g. "$C$...") and corrupt the generated script.
function substitute(src, placeholder, value){
  if(src.indexOf(placeholder)<0) throw new Error("placeholder not found in hook template: "+placeholder);
  return src.split(placeholder).join(value);
}

// frida >= 15 exposes `script.message.connect(handler)`; very old bindings used
// an EventEmitter-style `script.on("message", handler)`. Support both.
function connectMessage(script, handler){
  if(script.message && typeof script.message.connect==="function") script.message.connect(handler);
  else if(typeof script.on==="function") script.on("message", handler);
  else throw new Error("unsupported frida Script API: no message signal");
}

// Windows error codes we can explain to the user (decimal + the hex Frida reports).
const WIN_ERROR_ACCESS_DENIED = 5;          // ERROR_ACCESS_DENIED
const WIN_ERROR_ELEVATION_REQUIRED = 740;  // ERROR_ELEVATION_REQUIRED (0x2E4)

/** Best-effort Windows error code from a thrown value (numeric code, else 0x.. / decimal inside the message). */
function winErrorCodeOf(error){
  if(!error) return null;
  if(typeof error.code==="number") return error.code;
  if(typeof error.error==="number") return error.error;
  const hex=String(error.message||"").match(/0x[0-9a-f]+/i);
  if(hex){ const v=parseInt(hex[0].slice(2),16); if(Number.isFinite(v)&&v>0) return v; }
  const dec=String(error.message||"").match(/\b(\d{1,5})\b/);
  if(dec){ const v=Number(dec[1]); if(Number.isFinite(v)&&v>0) return v; }
  return null;
}

/**
 * Map a Frida / Win32 failure to a concise, actionable error.
 * Pure. context: { operation, target?, pid?, exe? } — operation name and target for the report.
 * Error 740 -> elevation required (offer `elevated: true`); error 5 -> access denied (likely
 * causes, never claim elevation as fact); anything else -> concise original message.
 */
function describeFridaError(error, context){
  context=context||{};
  const op=String(context.operation||context.op||context.command||"").trim();
  const target=String(context.target||context.name||context.exe||context.pid||"").trim();
  const code=winErrorCodeOf(error);
  let message="";
  let elevated=false;
  const raw=String((error&&error.message)||"");
  if(/refused to load frida-agent|terminated during injection|injection (was )?refused|frida-agent (could not|did not)/i.test(raw)){
    message="frida agent injection refused or target terminated" + (target? " (pid "+target+")" : "") + " — the process refused to load the frida-agent or died during injection; next steps: make sure the game fully started before injecting, check the game/frida log (frida logcat) for the exact agent-load failure, and verify no anti-cheat blocked the agent dll (frida-agent.dll) from loading";
  } else if(code===WIN_ERROR_ELEVATION_REQUIRED){
    elevated=true;
    message="elevation required (Windows error "+code+" / 0x"+code.toString(16).toUpperCase()+") — retry with elevated: true";
  } else if(code===WIN_ERROR_ACCESS_DENIED){
    message="access denied (Windows error "+code+") — likely causes: the target process token lacks the required privilege or the process is protected";
  } else {
    message=String((error&&error.message)||"frida operation failed");
  }
  const err=new Error(message);
  if(code!=null) err.code=code;
  err.fridaErrorCode=code;
  err.elevated=elevated;
  err.operation=op;
  err.target=target||null;
  return err;
}

// Flatten a translation file ({strings:[{key,value}]}) into {key: value},
// dropping entries without a translation.
function flattenMap(mapData){
  const out={};
  const list=(mapData&&Array.isArray(mapData.strings))?mapData.strings:null;
  if(!list) throw new Error("translation file must contain a \"strings\" array");
  for(const s of list){
    if(s&&typeof s.key==="string"&&s.key&&typeof s.value==="string"&&s.value) out[s.key]=s.value;
  }
  return out;
}

/** Build the Frida JS for runtime injection (pure; exported for tests). */
function buildInjectScript(mapData, encMode="utf8"){
  if(encMode!=="utf8"&&encMode!=="utf16") throw new Error("encoding must be utf8 or utf16");
  const flat=flattenMap(mapData);
  let js=readLib("template-match.js")+"\n"+fs.readFileSync(path.join(HOOK_DIR,"inject_text.js"),"utf8");
  js=substitute(js,"__TRANSLATION_MAP__",JSON.stringify(flat));
  js=substitute(js,"__ENC_MODE__",JSON.stringify(encMode));
  // Unity UI setters (IL2CPP / Mono) share the same map, in inject mode.
  js+="\nvar NAHOOK_MODE = \"inject\";\n"+fs.readFileSync(path.join(HOOK_DIR,"unity_text.js"),"utf8");
  return { js, count:Object.keys(flat).length };
}

function readLib(name){ return fs.readFileSync(path.join(__dirname,name),"utf8"); }

/** Capture-only Unity UI text hook (IL2CPP + Mono). */
function buildUnityCaptureScript(){
  return "var TRANSLATION_MAP = {};\nvar NAHOOK_MODE = \"capture\";\n"+readLib("template-match.js")+"\n"+fs.readFileSync(path.join(HOOK_DIR,"unity_text.js"),"utf8");
}

/** Unreal virtual pak mount script. vfiles: [{name, real}] (real files outside the game folder). */
function buildMountScript(paksDirPath, vfiles){
  const list=vfiles.map(v=>({ name:v.name, real:path.resolve(v.real), size:fs.statSync(v.real).size }));
  let js=fs.readFileSync(path.join(HOOK_DIR,"unreal_mount.js"),"utf8");
  js=substitute(js,"__PAKS_DIR__",JSON.stringify(path.win32.isAbsolute(paksDirPath)&&/^[A-Za-z]:/.test(paksDirPath)?paksDirPath:path.resolve(paksDirPath)));
  js=substitute(js,"__VFILES__",JSON.stringify(list));
  return js;
}

// Hook scripts that are building blocks, not loadable on their own.
const INTERNAL_HOOKS=new Set(["inject_text","unity_text","unreal_mount"]);

const _EXPORT_HOOK_TEMPLATE = `
var NAMES = __NAMES__;
var ENC   = __ENC__;
var ARGIDX = __ARG__;
function readStr(p){ try{ if(!p || p.isNull()) return null; return ENC==="utf16" ? p.readUtf16String() : p.readUtf8String(); }catch(e){ return null; } }
NAMES.forEach(function(nm){
  var p = Module.findExportByName(null, nm);
  if(!p) return;
  Interceptor.attach(p, { onEnter: function(args){
      var s = readStr(args[ARGIDX]);
      if(s && s.length >= 3){ send({type:'string', fn:nm, text:s}); }
  }});
});
send({type:'info', text:"hooked exports: " + NAMES.join(", ")});
`;

class FridaCtrl{
  constructor(options={}){
    // Optional injected frida binding (tests); production uses the module-level `frida`.
    this._frida=options.frida||null;
    this.session=null; this.pid=null; this.target_name=null;
    // Two independent script slots so capturing keeps running while translations are injected.
    this.scripts={ capture:null, inject:null, mount:null };
    this._spawned=false; this.captures=[]; this.events=[]; this.tags={}; this._seen=new Set(); this.maxc=200000;
    this.misses=[]; this._missSeen=new Set(); this.injected=null;
    this._onMessage=this._onMessage.bind(this);
  }
  _require(){ if(!this._frida&&!FRIDA_OK) throw new Error("frida not installed. Run: npm i -g na-hook  (or: npm i frida)"); }
  _api(){ return this._frida||frida; }

  async attach(name){
    this._require();
    const target=/^\d+$/.test(String(name))?parseInt(name,10):name;
    try{
      this.session=await this._api().attach(target);
      this.target_name=name; this._spawned=false;
      this.pid=(this.session&&typeof this.session.pid==="number")?this.session.pid:null;
      if(this.pid==null){ try{ this.pid=await this._sendOnce("send(Process.id)"); }catch(e){} }
      return this.pid;
    }catch(e){ throw describeFridaError(e,{operation:"attach",target:name}); }
  }
  async spawn(exe,args=[]){
    this._require();
    const api=this._api();
    let pid;
    try{ pid=await api.spawn([exe].concat(args)); }catch(e){ throw describeFridaError(e,{operation:"spawn",exe}); }
    // Mark the spawn BEFORE attaching: a paused process we created must never be orphaned.
    this.pid=pid; this._spawned=true;
    try{ this.session=await api.attach(pid); }catch(e){
      try{ await api.kill(pid); }catch(e2){}
      this.pid=null; this._spawned=false;
      throw describeFridaError(e,{operation:"spawn",exe});
    }
    this.target_name=path.basename(exe);
    return this.pid;
  }
  async resume(){ if(this._spawned&&this.pid!=null) await this._api().resume(this.pid); }
  async stop(){ try{ if(this._spawned&&this.pid!=null) await this._api().kill(this.pid); }catch(e){} await this.detach(); }
  get script(){ return this.scripts.capture||this.scripts.inject; }
  async detach(){
    for(const k of Object.keys(this.scripts)){ try{ if(this.scripts[k]) await this.scripts[k].unload(); }catch(e){} this.scripts[k]=null; }
    try{ if(this.session) await this.session.detach(); }catch(e){}
    this.session=null; this._spawned=false; this.injected=null;
  }

  async _sendOnce(src){
    const s=await this.session.createScript(src); let out=null;
    await new Promise((res,rej)=>{
      connectMessage(s,(m)=>{ if(m&&m.type==="send"){ out=m.payload; res(); } else if(m&&m.type==="error"){ rej(new Error(m.description)); } });
      s.load().then(()=>setTimeout(res,1000)).catch(rej); // wait briefly for the message
    });
    try{ await s.unload(); }catch(e){}
    return out;
  }

  _onMessage(msg){
    if(msg&&msg.type==="send"){
      const p=msg.payload;
      if(p&&typeof p==="object"){
        if(p.type==="string"||p.type==="tags"){
          const t=p.text||"";
          if(p.type==="tags"&&Array.isArray(p.tags)&&p.tags.length) this.tags[t]=p.tags;
          if(this._seen.has(t)) return;
          if(this.captures.length>=this.maxc) return;
          this._seen.add(t); this.captures.push([Date.now()/1000,p.fn||"",t]);
        } else if(p.type==="miss"){
          const t=p.text||"";
          if(!t||this._missSeen.has(t)||this.misses.length>=this.maxc) return;
          this._missSeen.add(t); this.misses.push([Date.now()/1000,p.fn||"",t]);
        } else if(p.type==="info"||p.type==="error"){
          this.events.push([Date.now()/1000,p.type,p.text||""]);
        }
      }
    } else if(msg&&msg.type==="error"){
      this.events.push([Date.now()/1000,"error",msg.description||String(msg)]);
    }
  }

  /** Load `js` into a slot ("capture" | "inject"), replacing only that slot's previous script. */
  async _loadJs(js, slot="capture"){
    if(!this.session) throw new Error("not attached. use /attach or /spawn first.");
    const old=this.scripts[slot];
    if(old){ try{ await old.unload(); }catch(e){} this.scripts[slot]=null; }
    if(slot==="capture"){ this.captures=[]; this._seen=new Set(); this.tags={}; }
    else if(slot==="inject"){ this.misses=[]; this._missSeen=new Set(); }
    const s=await this.session.createScript(js);
    connectMessage(s,this._onMessage);
    await s.load();
    this.scripts[slot]=s;
  }

  async loadHook(target){
    if(!/^[a-z0-9_]+$/i.test(target)) throw new Error("invalid hook name: "+target);
    if(target==="inject_text") throw new Error("inject_text is loaded by /inject (translate_inject), not /hook");
    if(target==="unity"){ await this._loadJs(buildUnityCaptureScript()); return target; }
    const p=path.join(HOOK_DIR,target+".js");
    if(!fs.existsSync(p)) throw new Error("no hook script: "+target+" (available: "+this.availableHooks().join(", ")+")");
    await this._loadJs(fs.readFileSync(p,"utf8"));
    return target;
  }
  async hookExports(names,enc="ansi",argindex=1){
    if(typeof names==="string") names=names.split(",").map(s=>s.trim()).filter(Boolean);
    let js=substitute(_EXPORT_HOOK_TEMPLATE,"__NAMES__",JSON.stringify(names));
    js=substitute(js,"__ENC__",JSON.stringify(enc));
    js=substitute(js,"__ARG__",String(parseInt(argindex,10)));
    await this._loadJs(js);
  }

  /** Inject translations from an in-memory map {strings:[{key,value}]} (or parsed file object). encoding: utf8|utf16. filePath optional (diagnostics only). Returns number of usable entries. */
  async injectData(mapData, encMode="utf8", filePath=null){
    const { js, count }=buildInjectScript(mapData, encMode);
    await this._loadJs(js,"inject");
    this.injected={ file:filePath||null, count, enc:encMode };
    return count;
  }

  /** Inject translations from a translations.json file. Delegates to injectData(). */
  async injectFromMap(filePath, encMode="utf8"){
    const mapData=JSON.parse(fs.readFileSync(filePath,"utf8"));
    return this.injectData(mapData, encMode, filePath);
  }

  /** Show translation paks to an Unreal game (load before /resume). */
  async mountUnreal(paksDirPath, vfiles){
    if(this.session&&!this._spawned) this.events.push([Date.now()/1000,"info","warning: attached to a running game — paks are mounted at startup, use frida_spawn + unreal_mount + frida_resume"]);
    await this._loadJs(buildMountScript(paksDirPath,vfiles),"mount");
  }

  /** Resolves when the target process exits or the session detaches. */
  waitDetached(){
    return new Promise(res=>{
      if(!this.session) return res("not attached");
      const sig=this.session.detached;
      if(sig&&typeof sig.connect==="function") sig.connect(reason=>res(String(reason)));
      else if(typeof this.session.on==="function") this.session.on("detached",reason=>res(String(reason)));
      else res("unsupported");
    });
  }

  /** Unload the injection script (captures keep running). */
  async stopInject(){
    const s=this.scripts.inject;
    if(s){ try{ await s.unload(); }catch(e){} }
    this.scripts.inject=null; this.injected=null;
  }

  /** Hook scripts usable with loadHook (inject_text is excluded: it needs a translation map). */
  availableHooks(){ return fs.readdirSync(HOOK_DIR).filter(f=>f.endsWith(".js")).map(f=>f.slice(0,-3)).filter(n=>!INTERNAL_HOOKS.has(n)).concat("unity").sort(); }

  async modules(){
    if(!this.session) throw new Error("not attached.");
    const names=await this._sendOnce("send(Process.enumerateModules().map(function(m){ return m.name; }));");
    return Array.isArray(names)?names:(names!=null?[names]:[]);
  }
  lastEvents(n=20){ return this.events.slice(-n); }
}

module.exports={FridaCtrl,FRIDA_OK,loadFrida,isFridaOk,buildInjectScript,buildUnityCaptureScript,buildMountScript,flattenMap,connectMessage,describeFridaError,winErrorCodeOf,WIN_ERROR_ACCESS_DENIED,WIN_ERROR_ELEVATION_REQUIRED};
