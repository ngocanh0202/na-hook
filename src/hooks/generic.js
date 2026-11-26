// FridaGame - generic export discovery (lists text-related exports; does not hook).
var re=/string|text|message|msg|print|printf|format|caption|title|localiz/i;
var cands={};
try{
  Process.enumerateModules().forEach(function(m){
    try{ m.enumerateExports().forEach(function(e){ if(re.test(e.name)){ cands[e.name]=m.name; } }); }catch(err){}
  });
}catch(e){}
var names=Object.keys(cands);
send({type:'info',text:"candidate exports ("+names.length+"): "+names.slice(0,400).join(", ")});
