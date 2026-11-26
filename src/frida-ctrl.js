"use strict";
const path=require("path"), fs=require("fs");

let frida=null, FRIDA_OK=false;
function loadFrida(){ try{ frida=require("frida"); FRIDA_OK=true; }catch(e){ frida=null; FRIDA_OK=false; } return FRIDA_OK; }
loadFrida();
function isFridaOk(){ return FRIDA_OK; }

const HOOK_DIR=path.join(__dirname,"hooks");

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
  constructor(){
    this.session=null; this.script=null; this.pid=null; this.target_name=null;
    this._spawned=false; this.captures=[]; this.events=[]; this._seen=new Set(); this.maxc=200000;
  }
  _require(){ if(!FRIDA_OK) throw new Error("frida not installed. Run: npm i -g na-hook  (or: npm i frida)"); }

  async attach(name){
    this._require();
    const target=/^\d+$/.test(String(name))?parseInt(name,10):name;
    this.session=await frida.attach(target);
    this.target_name=name; this._spawned=false;
    try{ this.pid=await this._sendOnce("send(Process.id)"); }catch(e){}
    return this.pid;
  }
  async spawn(exe,args=[]){
    this._require();
    this.pid=await frida.spawn([exe].concat(args));
    this.session=await frida.attach(this.pid);
    this.target_name=path.basename(exe); this._spawned=true;
    return this.pid;
  }
  async resume(){ if(this._spawned&&this.pid!=null) await frida.resume(this.pid); }
  async stop(){ try{ if(this._spawned&&this.pid!=null) await frida.kill(this.pid); }catch(e){} this.detach(); }
  detach(){
    try{ if(this.script) this.script.unload(); }catch(e){}
    try{ if(this.session) this.session.detach(); }catch(e){}
    this.session=null; this.script=null; this._spawned=false;
  }

  async _sendOnce(src){
    const s=this.session.createScript(src); let out=null;
    await new Promise((res,rej)=>{
      s.on("message",(m)=>{ if(m&&m.type==="send"){ out=m.payload; try{s.unload();}catch(e){} res(); } });
      s.on("error",rej);
      s.load().then(res).catch(rej);
    });
    return out;
  }

  _onMessage(msg){
    if(msg&&msg.type==="send"){
      const p=msg.payload;
      if(p&&typeof p==="object"){
        if(p.type==="string"){
          const t=p.text||"";
          if(this._seen.has(t)) return;
          if(this.captures.length>=this.maxc) return;
          this._seen.add(t); this.captures.push([Date.now()/1000,p.fn||"",t]);
        } else if(p.type==="info"||p.type==="error"){
          this.events.push([Date.now()/1000,p.type,p.text||""]);
        }
      }
    } else if(msg&&msg.type==="error"){
      this.events.push([Date.now()/1000,"error",msg.description||String(msg)]);
    }
  }

  async _loadJs(js){
    if(!this.session) throw new Error("not attached. use /attach or /spawn first.");
    if(this.script){ try{ this.script.unload(); }catch(e){} }
    this.captures=[]; this._seen=new Set(); this.events=[];
    this.script=this.session.createScript(js);
    this.script.on("message",this._onMessage);
    await this.script.load();
  }

  async loadHook(target){
    const p=path.join(HOOK_DIR,target+".js");
    if(!fs.existsSync(p)) throw new Error("no hook script: "+target+" (available: "+this.availableHooks().join(", ")+")");
    await this._loadJs(fs.readFileSync(p,"utf8"));
    return target;
  }
  async hookExports(names,enc="ansi",argindex=1){
    if(typeof names==="string") names=names.split(",").map(s=>s.trim()).filter(Boolean);
    const js=_EXPORT_HOOK_TEMPLATE.replace("__NAMES__",JSON.stringify(names)).replace("__ENC__",JSON.stringify(enc)).replace("__ARG__",String(parseInt(argindex,10)));
    await this._loadJs(js);
  }

  /** Inject translations at runtime using inject_text.js hook. */
  async injectFromMap(filePath, encMode="utf8"){
    this._require();
    const mapData = JSON.parse(fs.readFileSync(filePath,"utf8"));
    const template = fs.readFileSync(path.join(HOOK_DIR,"inject_text.js"),"utf8");
    const mapJson = JSON.stringify(mapData);
    const script = template
      .replace("var TRANSLATION_MAP = {};", "var TRANSLATION_MAP = "+mapJson+";")
      .replace('var ENC_MODE = "utf8";', 'var ENC_MODE = '+JSON.stringify(encMode)+';')
      .replace("// populated from host via placeholder replacement", "built-in from injectFromMap");
    await this._loadJs(script);
  }

  availableHooks(){ return fs.readdirSync(HOOK_DIR).filter(f=>f.endsWith(".js")).map(f=>f.slice(0,-3)).sort(); }

  async modules(){
    if(!this.session) throw new Error("not attached.");
    const s=this.session.createScript("send(Process.enumerateModules().map(m=>m.name));");
    const names=[];
    await new Promise((res,rej)=>{
      s.on("message",(m)=>{ if(m&&m.type==="send"){ const p=m.payload; if(Array.isArray(p)) names.push(...p); else names.push(p); } });
      s.on("error",rej);
      s.load().then(()=>{ try{s.unload();}catch(e){} res(); }).catch(rej);
    });
    return names;
  }
  lastEvents(n=20){ return this.events.slice(-n); }
}

module.exports={FridaCtrl,FRIDA_OK,loadFrida,isFridaOk};
