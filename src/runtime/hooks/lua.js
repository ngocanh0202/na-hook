// FridaGame - Lua C-API string hook (auto-discovers lua_* exports).
var minLen = 3;
var maxCaptures = 500000;
var includePush = false;
var count = 0;
var seen = {};
function okText(s){
  if(!s || s.length < minLen) return false;
  if(!/[A-Za-z\u00C0-\u024F\u0370-\u04FF\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF\uFF21-\uFF5A]/.test(s)) return false;
  // single tokens: keep words like "Options"; drop paths, snake_case, dotted ids, camelCase
  if(s.indexOf(" ") < 0 && /[\\/._]|[a-z][A-Z]|^[a-z0-9]+$/.test(s)) return false;
  return true;
}
function rep(fn, s){ if(count>=maxCaptures)return; if(seen[s])return; seen[s]=1;count++; send({type:'string',fn:fn,text:s}); }
function find(n){ try{ return Module.findExportByName(null,n); }catch(e){ return null; } }
function h(fnName, mode){
  var p=find(fnName); if(!p) return false;
  if(mode==="read_len"){
    // const char *lua_tolstring(lua_State*, int, size_t *len): arg 2 is an OUT pointer.
    Interceptor.attach(p,{ onEnter:function(a){ this.lenPtr=a[2]; },
      onLeave:function(r){ try{ if(r.isNull()) return; var lp=this.lenPtr; var l=(lp&&!lp.isNull())?lp.readUSize():0; var s=(l>0)?r.readUtf8String(l):r.readUtf8String(); if(okText(s)) rep(fnName,s); }catch(e){} } });
  } else if(mode==="read"){
    Interceptor.attach(p,{ onLeave:function(r){ try{ var s=r.readUtf8String(); if(okText(s)) rep(fnName,s); }catch(e){} } });
  } else if(mode==="push_len"){
    Interceptor.attach(p,{ onEnter:function(a){ try{ var l=a[2].toInt32(); var s=(l>0)?a[1].readUtf8String(l):a[1].readUtf8String(); if(okText(s)) rep(fnName,s); }catch(e){} } });
  } else if(mode==="push"){
    Interceptor.attach(p,{ onEnter:function(a){ try{ var s=a[1].readUtf8String(); if(okText(s)) rep(fnName,s); }catch(e){} } });
  }
  return true;
}
var hooked=[];
if(h("lua_tolstring","read_len")) hooked.push("lua_tolstring");
if(h("lua_tostring","read")) hooked.push("lua_tostring");
if(includePush){ if(h("lua_pushlstring","push_len"))hooked.push("lua_pushlstring"); if(h("lua_pushstring","push"))hooked.push("lua_pushstring"); }
send({type:'info',text:"Lua hook active. fns: "+(hooked.join(", ")||"NONE - no lua exports found in this process")});
