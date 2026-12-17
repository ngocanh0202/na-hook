// FridaGame - Unity (Mono / managed, non-IL2CPP) string hook.
var count=0; var seen={};
function okText(s){ if(!s||s.length<3)return false; if(!/[A-Za-z\u00C0-\u024F\u0370-\u04FF\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF\uFF21-\uFF5A]/.test(s))return false; return true; }
function rep(fn,s){ if(count>=500000)return; if(seen[s])return; seen[s]=1;count++; send({type:'string',fn:fn,text:s}); }
function find(n){ try{ return Module.findExportByName(null,n); }catch(e){ return null; } }
var hooked=[];
(function(){ var p=find("mono_string_new"); if(p){ Interceptor.attach(p,{onEnter:function(a){try{var s=a[1].readUtf8String(); if(okText(s))rep("mono_string_new",s);}catch(e){}}}); hooked.push("mono_string_new"); } })();
(function(){ var p=find("mono_string_new_len"); if(p){ Interceptor.attach(p,{onEnter:function(a){try{var l=a[2].toInt32(); var s=(l>0)?a[1].readUtf8String(l):a[1].readUtf8String(); if(okText(s))rep("mono_string_new_len",s);}catch(e){}}}); hooked.push("mono_string_new_len"); } })();
send({type:'info',text:"Unity/Mono hook. fns: "+(hooked.join(", ")||"none found (IL2CPP build? use AssetRipper for strings)")});
