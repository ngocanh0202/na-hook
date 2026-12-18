"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { initProject } = require("../src/core/project");
const { batchProjectTranslations, mergeSourceEntries, readTranslations, applyProjectTranslations } = require("../src/core/project-translation");
const { migrateStore } = require("../src/core/translation-store");
const { machine, protect, restore } = require("../src/translation/machine-translation");

(async () => {
for (const multipart of [false,true]) {
  const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(),"na-hymt-"));
  try {
    const game = path.join(root,"game"), dir = path.join(root,"project");
    fs.mkdirSync(game);
    fs.mkdirSync(dir);
    const project = initProject(dir, game);
    const file = path.join(dir,project.outputs.translations);
    const key = "1) <b>Hello</b> {0} %1$s [[name]] ID_test\n2) Open Shogun";
    const strings = [key,"POST","Hello Привет","[[technical]]","Already","Broken","Failed","Same","Race"];
    mergeSourceEntries(project,"ui",strings.map((value,i)=>({value,locator:String(i)})),file);
    applyProjectTranslations(project, {entries:[{key:"Already",value:"Đã dịch"}],
      glossary:[{term:"Shogun",translation:"Tướng quân"}]});
    if (multipart) migrateStore(project,file,readTranslations,16000000);
    const protectedKey = "⟦1⟧ ⟦2⟧Hello⟦3⟧ ⟦4⟧ ⟦5⟧ ⟦6⟧ ⟦7⟧⟦8⟧⟦9⟧ Open Shogun";
    assert.equal(protect(key).text, protectedKey);
    assert.equal(restore("⟦1⟧ ⟦2⟧Xin chào⟦3⟧ ⟦4⟧ ⟦5⟧ ⟦6⟧ ⟦7⟧⟦8⟧⟦9⟧ Mở", protect(key).tokens),
      "1) <b>Xin chào</b> {0} %1$s [[name]] ID_test\n2) Mở");
    assert.equal(restore("⟦1⟧ ⟦1⟧", protect("1) x").tokens), null);
    const fake = requests => {
      assert.deepEqual(requests.map(r=>r.text),[protectedKey,"Broken","Failed","Same","Race"]);
      assert.deepEqual(requests[0].terms,[{term:"Shogun",translation:"Tướng quân"}]);
      return requests.map(({text}) => text==="Failed" ? {error:"model failed"} :
        {value:({[protectedKey]:"⟦1⟧ ⟦2⟧Xin chào⟦3⟧ ⟦4⟧ ⟦5⟧ ⟦6⟧ ⟦7⟧⟦8⟧⟦9⟧ Mở Tướng quân",Broken:"Lỗi ⟦9⟧",Race:"Đua"})[text] || text});
    };
    const before = fs.readFileSync(file);
    const preview = await machine(project,{},fake);
    assert.equal(preview.saved,0);
    assert.equal(preview.errors.length,2);
    assert.equal(preview.skipped.unchanged,1);
    assert.equal(preview.drafts[0].value,"1) <b>Xin chào</b> {0} %1$s [[name]] ID_test\n2) Mở Tướng quân");
    assert.deepEqual(fs.readFileSync(file),before);
    const report = await machine(project,{save:true},texts=>{
      applyProjectTranslations(project,{entries:[{key:"Race",value:"Người dịch"}]});
      return fake(texts);
    });
    assert.equal(report.saved,1);
    assert.equal(report.write.conflicts.length,1);
    const saved = readTranslations(file).strings;
    assert.equal(saved[0].machine_provider,"hy-mt");
    assert.ok(!saved[0].review);
    const drafts = () => batchProjectTranslations(project,{machineDrafts:true}).items;
    assert.deepEqual(drafts().map(x=>x.key),[key]);
    const response = require("node:child_process").execFileSync(process.execPath,
      [path.resolve(__dirname,"../bin/na-hook.js"),"mcp"], {
        env:{...process.env, NA_HOOK_DIR:game, NA_HOOK_WORKDIR:dir}, encoding:"utf8",
        input:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",
          params:{name:"translation_batch",arguments:{only:"machine_drafts"}}})+"\n",
      });
    const result = JSON.parse(response).result;
    assert.equal(result.isError,false,result.content[0].text);
    assert.deepEqual(JSON.parse(result.content[0].text).items.map(x=>x.key),[key]);
    applyProjectTranslations(project,{entries:[{key,value:saved[0].value.replace("Xin chào","Chào")}]});
    assert.equal(drafts().length,0);
    assert.equal(saved[8].value,"Người dịch");
    assert.equal(saved[4].value,"Đã dịch");
    assert.equal(saved[0].value,preview.drafts[0].value);
    const entries = Array.from({length: 507}, (_,i) => ({value: i<2 ? "POST" : "Start", locator:String(i)}));
    mergeSourceEntries(project,"bulk",entries,file);
    let calls = [];
    const bulk = opts => machine(project,{source:"bulk", ...opts}, reqs=>{ calls.push(reqs.length); return reqs.map(()=>({value:"Bắt đầu"})); });
    assert.equal((await bulk({limit:3})).scanned,3);
    const dry = await bulk({all:true});
    assert.equal(dry.scanned,507);
    assert.equal(dry.saved,0);
    assert.equal(dry.translated,505);
    assert.equal(dry.drafts.length,10);
    assert.ok(calls.every(n=>n===1), "identical rows in a page are translated once: "+calls);
    const full = await bulk({all:true,save:true,limit:100});
    assert.equal(full.saved,505);
    assert.equal(full.skipped.technical_or_uppercase,2);
    assert.equal(full.scanned,507);
    assert.equal(full.next_offset,null);
    assert.equal((await bulk({all:true,save:true,limit:1})).scanned,2);
    await assert.rejects(bulk({all:"false"}),/boolean/);
    // Review fix: Vietnamese may reorder placeholders.
    mergeSourceEntries(project,"order",[{value:"{1}'s sword {0}",locator:"0"}],file);
    const reordered = await machine(project,{source:"order"},reqs=>reqs.map(()=>({value:"⟦2⟧ kiếm của ⟦1⟧"})));
    assert.deepEqual(reordered.errors,[]);
    assert.equal(reordered.drafts[0].value,"{0} kiếm của {1}");
    // Review fix: MCP all-mode stops on a time budget and hands back next_offset.
    const budget = await machine(project,{source:"bulk",all:true,limit:1},reqs=>reqs.map(()=>({value:"Bắt đầu"})),{budgetMs:0});
    assert.equal(budget.batches,1);
    assert.equal(budget.stopped_for_time,true);
    assert.notEqual(budget.next_offset,null);
    assert.equal(require("../src/translation/machine-translation").hasFailures(budget),false);
    mergeSourceEntries(project,"wrong",[{value:"Wrong length",locator:"0"}],file);
    await assert.rejects(machine(project,{source:"wrong"},()=>[]),/Invalid Hy-MT response/);
    // Old Argos drafts still reach the agent.
    applyProjectTranslations(project,{entries:[{key:"Wrong length",value:"Sai độ dài"}]});
    const raw = JSON.parse(fs.readFileSync(file,"utf8"));
    if (!multipart) {
      const row = raw.strings.find(r=>r.key==="Wrong length");
      row.machine_provider = "argos-en-vi";
      fs.writeFileSync(file,JSON.stringify(raw));
      assert.deepEqual(batchProjectTranslations(project,{machineDrafts:true,query:"Wrong length"}).items.map(x=>x.machine_provider),
        ["argos-en-vi"], "argos-en-vi drafts still listed");
    }
    // Nothing to translate: no server is contacted.
    const prevUrl = process.env.NA_HOOK_MT_URL;
    process.env.NA_HOOK_MT_URL = "http://127.0.0.1:1/v1";
    try { assert.equal((await machine(project,{query:"no-match-xyz"})).scanned,0); }
    finally { if (prevUrl === undefined) delete process.env.NA_HOOK_MT_URL; else process.env.NA_HOOK_MT_URL = prevUrl; }
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
}
console.log("Hy-MT preview, protected markers, glossary terms, multipart and conflicts passed");
})().catch(err => { console.error(err); process.exitCode=1; });
