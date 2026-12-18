"use strict";
const assert = require("node:assert/strict");
const { createLive } = require("../src/editor/live");
async function run() {
  const state = createLive();
  ["A","A","B","A"].forEach(s => state.capture(s));
  assert.deepEqual(state.history, ["A","B","A"]);
  for(let i=0;i<60;i++) state.capture(String(i));
  assert.equal(state.history.length,50);
  assert.equal(state.history.at(-1),"10");
  let resolve;
  const first=state.latest(()=>new Promise(done=>{resolve=done;}));
  assert.equal(await state.latest(async()=>"new"),"new");
  resolve("old");
  assert.equal(await first,undefined);
  const row={id:"first",key:"Hello {0}",value:"Xin chào {0}"};
  const edit={value:"Chào"};
  state.capture("New sentence");
  const payload=state.patch(row,edit,4);
  assert.deepEqual(payload,{revision:4, entries:[{id:"first",expected_value:row.value,value:"Chào"}]});
  assert.throws(()=>state.check({rejected:[{errors:["placeholder"]}]}),/placeholder/);
  assert.throws(()=>state.check({conflicts:[{}]}),/thay đổi/);
  assert.equal(edit.value,"Chào");
  assert.equal(row.value,"Xin chào {0}");
  console.log("live editor history, stale requests and save guards passed");
}
run();
