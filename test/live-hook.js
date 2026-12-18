"use strict";
const assert=require("node:assert/strict");
const fs=require("node:fs"), path=require("node:path"), os=require("node:os");
const {initProject,writeJsonAtomic}=require("../src/core/project");
const {FridaCtrl}=require("../src/runtime/frida-ctrl");
const {startEditor}=require("../src/editor/server");
const {createLiveHook}=require("../src/editor/live-hook");
(async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"live-hook-"));
  let editor;
  try {
    const game=path.join(root,"game"), dir=path.join(root,"project");
    fs.mkdirSync(game); fs.mkdirSync(dir);
    const exe=path.join(game,"story.exe");
    fs.writeFileSync(exe,"");
    const project=initProject(dir,game,{exe:"story.exe"});
    const file=path.join(dir,project.outputs.translations);
    writeJsonAtomic(file,{metadata:{revision:1},strings:[{id:"a",key:"A",value:"old"}]});
    const fc=new FridaCtrl(), font={name:"Arial"};
    Object.assign(fc,{session:{},pid:123,scripts:{capture:{},inject:{}},injected:{file,font,enc:"utf16"}});
    const calls=[];
    const app={project,fc,async injectFile(...args){calls.push(args)}};
    for(const name of ["NIKKE.exe","Reverse_1999.exe",null]){
      const altered={...project,selected_exe:name};
      assert.equal(createLiveHook({...app,project:altered},()=>path.join(game,name||"")),null);
    }
    assert.equal(createLiveHook(app,()=>path.join(game,"other.exe")),null);
    const hook=createLiveHook(app,()=>exe);
    for(const text of ["A","B","A"]) fc._onMessage({type:"send",payload:{type:"string",text}});
    assert.deepEqual(hook.events(0).events.map(e=>e.text),["A","B","A"]);
    assert.equal(fc.captures.length,2);
    assert.equal(hook.events(3).events.length,0);
    editor=await startEditor(project,{liveHook:hook});
    const request=(payload,route="translations",headers={})=>fetch(editor.url+route,{
      method:route==="translations"?"PATCH":"POST",headers:{origin:new URL(editor.url).origin,
      "content-type":"application/json","x-na-hook-token":editor.token,...headers},body:JSON.stringify(payload)});
    for(const headers of [{origin:"https://example.org"},{"x-na-hook-token":"bad"}])
      assert.equal((await request({},"live/events",headers)).status,403);
    assert.equal((await request({after:0},"live/events")).status,200);
    const save=async (revision,expected_value,value)=> (await request({revision,hook:true,entries:[{id:"a",expected_value,value}]})).json();
    await save(1,"bad","first");
    assert.equal(calls.length,0);
    assert.equal((await save(1,"old","first")).reloaded,true);
    assert.equal((await save(2,"first","second")).reloaded,true);
    assert.deepEqual(calls,[[file,"utf16",font],[file,"utf16",font]]);
    const order=[];
    app.injectFile=async()=>{
      order.push("start");
      await new Promise(resolve=>setImmediate(resolve));
      order.push("end");
    };
    await Promise.all([hook.reload(),hook.reload()]);
    assert.deepEqual(order,["start","end","start","end"]);
    app.injectFile=async()=>{throw Error("failure")};
    const failed=await save(3,"second","third");
    assert.equal(failed.applied,1); assert.equal(failed.reloaded,false);
    let unsafe=false;
    app.injectFile=async()=>{unsafe=true};
    const pending=hook.reload();
    fc.pid++;
    await assert.rejects(pending);
    assert.throws(()=>hook.events(0));
    assert.equal((await save(4,"third","fourth")).reloaded,false);
    assert.equal(unsafe,false);
    assert.equal(JSON.parse(fs.readFileSync(file)).strings[0].value,"fourth");
    console.log("Live Hook tests passed");
  } finally {await editor?.close(); fs.rmSync(root,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1});
