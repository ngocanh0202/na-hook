"use strict";
const assert = require("node:assert/strict");
const { capture, region } = require("../src/editor/ocr");
(async () => {
  assert.deepEqual(region([90,90],[10,20],100,100,200,300),[20,60,160,210]);
  for (const mode of ["deny","monitor","resize","missing","stop","normal"]) {
    let stopped=false, terminated=false, reads=0, tick, resolve;
    const stream={getTracks:()=>[track],getVideoTracks:()=>[track]};
    const track={getSettings:()=>({displaySurface:mode==="monitor"?"monitor":"window"}),stop(){stopped=true}};
    const messages=[],errors=[];
    const session=capture({
      share:async()=>{if(mode==="deny") throw Error(); return stream},
      preview:async()=>{}, frame:()=>{if(mode==="resize") throw Error();return {pixels:[1,2],image:{}}},
      worker:async()=>{if(mode==="missing") throw Error();return {
        terminate(){terminated=true},recognize(){reads++;return new Promise(r=>resolve=r)}
      }},
      schedule:f=>{tick=f},push:t=>messages.push(t),fail:()=>errors.push(true)
    });
    await session.open();
    if(!errors.length) await session.start();
    if(["stop","normal"].includes(mode)){
      const pending=tick();await tick();
      if(mode==="stop") session.stop();
      resolve({data:{text:"Xin chào"}});await pending;await tick();
      assert.equal(reads,1);
      assert.deepEqual(messages,mode==="stop"?[]:["Xin chào"]);
      session.stop();
      assert.ok(terminated);
    }else {
      if(mode==="resize")await tick();
      assert.equal(errors.length,1,mode);
    }
    assert.equal(stopped,mode!=="deny");
  }
  console.log("Live OCR lifecycle OK");
})();
