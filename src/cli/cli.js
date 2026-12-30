"use strict";
const fs=require("fs"), path=require("path"), os=require("os");
const readline=require("readline");
const detect=require("../core/detect");
const pe=require("../core/pe");
const {FridaCtrl,loadFrida,isFridaOk}=require("../runtime/frida-ctrl");
const {ElevatedFridaCtrl}=require("../runtime/elevated-ctrl");
const auto=require("./autocomplete");
const {spawnSync}=require("child_process");
const mcp=require("../mcp/mcp-server");
const {TranslateModule}=require("../core/translate");
const nativeGen=require("../runtime/native-gen");
const { selectRows, capIds, ROLLBACK }=require("../release/release-rows");

/** Print and return the rows a runtime route left out: {count, by_reason, ids}. */
function printLeftOut(held){
  const by_reason={};
  for(const item of held) by_reason[item.reason]=(by_reason[item.reason]||0)+1;
  const list=capIds(held.map(item=>({ id:rowId(item.row), reason:item.reason, ...(item.error?{error:item.error}:{}) })));
  if(held.length){
    console.log(yellow("left out "+held.length+": "+Object.entries(by_reason).map(([reason,n])=>reason+" "+n).join(", "))+dim(" (the game keeps the original text for these)"));
    for(const item of list.ids) console.log("  - "+item.id+": "+item.reason+(item.error?": "+item.error:""));
  }
  return { count:held.length, by_reason, ids:list.ids };
}
const {recommendRoutes}=require("../core/routes");
const fonts=require("../core/fonts");
const unreal=require("../engines/unreal");
const templateMatch=require("../core/template-match");
const {flattenMap}=require("../runtime/frida-ctrl");
const inventory=require("../core/inventory");
const projectFiles=require("../core/project");
const translationGuide=require("../core/translation-guide");
const { ensureAgents }=require("../core/agents-file");
const { buildProfile, readProfile }=require("../core/profile");
const { mergeJsonSource, mergeSourceEntries, mergeSources, batchProjectTranslations, applyProjectTranslations, mergeCaptures, importProjectTranslations, readTranslations, BATCH_FILTERS, rowId }=require("../core/project-translation");
const review=require("../core/review");
const { materializeEditor, startEditor }=require("../editor/server");
const { exportProjectSkill }=require("../core/project-skill");
const { verifyProxy, getVerifiedProxy }=require("../release/release");
const { packageRelease, patchPreflight }=require("../release/package-release");
const { buildPatch }=require("../release/patch-build");
const { createProxyTemplate, writeEvidence }=require("../release/proxy-template");
const rpgmaker=require("../engines/rpgmaker");
const renpy=require("../engines/renpy");
const { hasNkdbHeader, inspectNikkeLocaleCache }=require("../games/nikke/nikke-locale");
const adapters=require("../games");
const { runProjectExtractor }=require("../core/project-extractor");
const agentSetup=require("./agent-setup");
const translationStore=require("../core/translation-store");
const { updateProject }=require("../core/project-update");
const projectRegistry=require("../core/project-registry");
const { rememberProject }=projectRegistry;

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
                               Attach Frida to a running process (--elevated: UAC helper)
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
  /import <file> [--tr tr.json]  Import a translator CSV/PO or a review result .json
  /review_html [out.html] [--only all|unreviewed|...] [--tr tr.json]
                               Standalone review page (entries embedded) for reviewers
  /project_captures [captures|untranslated|untranslated.txt]
                               Add runtime strings to the project translations
  /editor                     Open project editor (optional Hook for verified offline sessions)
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
    a.push("Lua runtime detected. First look for the text in data files (inventory + /strings on .lua/.luac/.json/.txt; JSON -> na-hook extract --source <file>). Only if it is not in readable files -> /spawn <main_exe> (or /attach <process name>), then /hook lua, then /resume. Play the game, then /log and /export translations.json. To play without Frida later: /native (launcher + runtime DLL, nothing added to the game folder).");
  }
  if((p.engines||[]).includes("Unity") && typeof p.il2cpp==="boolean"){
    a.push("Unity "+(p.il2cpp?"IL2CPP":"Mono")+" detected. First extract offline: na-hook extract (project_extract: TextAsset/MonoBehaviour via UnityPy, or --source <StreamingAssets .json>). For text still missing (UI built in code) -> /spawn <main_exe>, /hook unity, /resume (hooks Text/TMP_Text/TextMesh/TextElement/GUIContent setters through the "+(p.il2cpp?"il2cpp":"mono")+" API; capture + in-memory translation, nothing written to the game folder).");
  }
  if((p.engines||[]).includes("Unreal")){
    a.push("Unreal Engine detected. Frida hooks are experimental (shipping builds rarely export FString/FText). Prefer localization files (Content/Paks *.locres via UE4SS/FModel); /hook unreal is a last resort.");
  }
  if((p.engines||[]).includes("Godot")){
    a.push("Godot engine detected. Godot exports no text API, so Frida capture is very limited. Prefer the game's .translation / CSV resources inside the .pck.");
  }
  if((p.engines||[]).includes("Unity") && p.il2cpp==null) a.push("Unity scripting backend is undetermined. Verify the game layout before selecting a runtime.");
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

/** Everything an AI needs in a project folder: skills, AGENTS.md + CLAUDE.md, translation guide. */
function prepareForAgents(project){
  const game=require("../games/nikke/nikke").isNikke(project)?"nikke":undefined;
  const guide=translationGuide.ensureGuide(project,{game});
  const agents=ensureAgents(project,{game});
  return { guide, agents, skills:agentSetup.installSkills({dir:project.root}) };
}

class App{
  constructor(startDir){
    this.project=rememberProject(projectFiles.resolveProject({workdir:process.env.NA_HOOK_WORKDIR,gameDir:startDir}));
    this.gameDir=this.project?.game_root || path.resolve(startDir||process.cwd());
    this.lastScan=null;
    this.inventoryCache=null;
    this.fc=new FridaCtrl();
  }
  _resolve(p){
    if(this.project) return p ? projectFiles.resolveWithin(this.gameDir,p) : this.gameDir;
    return path.isAbsolute(p)?p:path.join(this.gameDir,p);
  }

  // ---- work directory: everything na-hook writes lives OUTSIDE the game folder ----
  // Default ~/.na-hook/games/<game folder name>; override with NA_HOOK_WORKDIR.
  get workDir(){
    if(this.project) return this.project.root;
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
  _work(p){
    if(this.project) return projectFiles.resolveWithin(this.workDir,p);
    return path.isAbsolute(p)?p:path.join(this.workDir,p);
  }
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

  requireProject(){
    if(!this.project){
      // An agent asked to continue a game must see the project that already exists, not ask for the game folder.
      let known=[];
      try{ known=projectRegistry.listProjects().map(projectRegistry.projectFacts); }catch{ /* the list is only a help */ }
      const create="call project_init {game_dir} (CLI: na-hook project init --game <directory>)";
      throw new Error(known.length
        ? "project required. Existing projects:\n"+known.slice(0,20).map(item=>"- "+(item.game||"?")+": "+item.project_dir+(item.error?" ("+item.error+")":"")).join("\n")+
          "\nTo continue one, call project_init {project_dir} with its folder (progress: project_list); do not ask the user for the game folder. Only for a game that is not listed: "+create
        : "project required: "+create);
    }
    return this.project;
  }

  /**
   * Create a project for a game, or reopen an existing one, and bind this session to it.
   * dir: project folder (default NA_HOOK_WORKDIR, else the known project of this game,
   * else ~/.na-hook/projects/<game folder name>).
   */
  projectInit({game,dir,exe}={}){
    let root=dir?path.resolve(dir):process.env.NA_HOOK_WORKDIR?path.resolve(process.env.NA_HOOK_WORKDIR):null;
    if(!root){
      if(!game) throw new Error("game_dir is required to create a project");
      const name=path.basename(path.resolve(game)).replace(/[^\w .-]/g,"_")||"game";
      root=path.join(os.homedir(),".na-hook","projects",name);
      const folder=require("../games/nikke/nikke-folder").findNikke(game)||game;
      const known=projectRegistry.projectsOfGame(folder);
      if(known.length && !known.some(item=>path.relative(item,root)==="")){
        if(known.length>1) throw new Error("this game already has "+known.length+" projects: ask the user which one to continue, then pass its folder as project_dir:\n"+known.map(item=>"- "+item).join("\n"));
        [root]=known;
        game=folder;
      }
    }
    fs.mkdirSync(root,{recursive:true});
    let project=projectFiles.readProject(root), created=false;
    if(project){
      if(game) projectFiles.resolveProject({cwd:root,gameDir:path.resolve(game)});   // throws if bound to another game
      if(exe) project=projectFiles.selectProjectExecutable(project,exe);
    }else{
      if(!game) throw new Error("no project in "+root+": pass game_dir to create one");
      projectFiles.initProject(root,path.resolve(game),{exe:exe||null});
      project=projectFiles.readProject(root);
      created=true;
    }
    this.project=rememberProject(project);
    this.gameDir=project.game_root;
    this.lastScan=null;
    this.inventoryCache=null;
    const persistent=process.env.NA_HOOK_WORKDIR&&path.resolve(process.env.NA_HOOK_WORKDIR)===project.root;
    let agentSkills=null, agentsFile=null;
    try{ const prepared=prepareForAgents(project); agentSkills=prepared.skills.roots; agentsFile=prepared.agents; }catch(e){ agentSkills={error:e.message}; }
    const guide=translationGuide.ensureGuide(project);
    return { created, project_root:project.root, game_root:project.game_root, selected_exe:project.selected_exe||null,
      translations_path:this._work(project.outputs.translations), translation_guide:guide.path, agent_skills:agentSkills, agents_file:agentsFile,
      note:persistent?null:"This session is bound to the project. To reopen it automatically later, set NA_HOOK_WORKDIR="+project.root+" in the MCP config (or start in that folder), or call project_init with project_dir again." };
  }

  /** True when p is the project's translation file (captures then merge with ids + lock). */
  _isProjectTranslations(p){
    if(!this.project) return false;
    const target=path.resolve(this._work(this.project.outputs.translations)), given=path.resolve(p);
    return process.platform==="win32"?target.toLowerCase()===given.toLowerCase():target===given;
  }

  /** Merge capture items ([ts,fn,text]) into a translation file: project-aware. */
  _mergeCaptureItems(file,items,lang=""){
    if(this._isProjectTranslations(file)) return mergeCaptures(this.project,items);
    const r=new TranslateModule().exportJSON(items,file,{mergeFrom:file,language:lang});
    return { added:r.added, skipped:items.length-r.added, total:r.total, translations_path:file };
  }

  /** Runtime strings (captures | untranslated | native untranslated.txt) -> project translations. */
  importCaptures({from="captures"}={}){
    const project=this.requireProject();
    const items=this._captureItems(from);
    const r=mergeCaptures(project,items);
    console.log(JSON.stringify(r));
    return r;
  }

  _captureItems(from){
    if(from==="captures") return this.fc.captures;
    if(from==="untranslated") return this.fc.misses;
    const fp=this._work(from); if(!fs.existsSync(fp)) throw new Error("no file: "+fp);
    if(!/\.txt$/i.test(fp)) throw new Error("source must be captures, untranslated or the native runtime's untranslated.txt");
    const unesc=x=>x.replace(/\\(.)/g,(m,c)=>c==="n"?"\n":c==="t"?"\t":c==="r"?"\r":c);
    return fs.readFileSync(fp,"utf8").split(/\r?\n/).filter(Boolean).map(l=>[0,"native",unesc(l)]);
  }

  /** Import a translator CSV/PO or a review result .json into the translation file. */
  importTranslations({file,translationFile}={}){
    if(!file) throw new Error("usage: import <file.csv|file.po|review.json>");
    const src=path.isAbsolute(file)?file:this._work(file);
    if(!fs.existsSync(src)) throw new Error("no file: "+src);
    const parsed=review.readImportFile(src);
    let r;
    if(this.project){
      if(parsed.meta?.project_id && parsed.meta.project_id!==this.project.project_id) throw new Error("this review file belongs to another project ("+parsed.meta.project_id+")");
      r=importProjectTranslations(this.project,parsed.entries,{file:translationFile});
    }else{
      if(!translationFile) throw new Error("translation_file is required outside a project");
      const target=this._work(translationFile);
      if(this._inGame(target)) throw new Error("refusing to write inside the game folder: "+target);
      r=review.importIntoFile(target,parsed.entries);
    }
    const out={ format:parsed.format, entries:parsed.entries.length, fuzzy_skipped:parsed.fuzzy_skipped, ...r };
    console.log(JSON.stringify(out));
    return out;
  }

  /** Write a standalone review HTML (entries embedded) for reviewers without na-hook. */
  exportReview({out,only="all",query,translationFile,source}={}){
    if(only && !BATCH_FILTERS.includes(only)) throw new Error("only must be one of: "+BATCH_FILTERS.join(", "));
    let data, projectId=null, title="Duyệt bản Việt hóa";
    if(this.project){
      data=readTranslations(this._work(translationFile||this.project.outputs.translations));
      projectId=this.project.project_id;
      title+=" · "+path.basename(this.project.game_root);
    }else{
      if(!translationFile) throw new Error("translation_file is required outside a project");
      const p=this._work(translationFile); if(!fs.existsSync(p)) throw new Error("no file: "+p);
      data=new TranslateModule().readFile(p);
      title+=" · "+path.basename(this.gameDir);
    }
    const built=review.buildReviewHtml(data,{title,projectId,only,query,source});
    if(!built.count) throw new Error("no entries match only="+only+(query?" query="+query:""));
    const target=this._workOut(out||path.join("review","na-hook-review-"+new Date().toISOString().slice(0,10)+".html"));
    fs.writeFileSync(target,built.html,"utf8");
    const r={ html_path:target, entries:built.count, revision:built.revision, filter:only,
      next:"Send the .html file to the reviewer. They open it in a browser, review, press 'Tải file kết quả' and send back the .json; then run translation_import {file}." };
    console.log(JSON.stringify(r));
    return r;
  }

  projectStatus(){
    const project=this.requireProject();
    const profile=readProfile(project);
    const outputs=Object.fromEntries(Object.entries(project.outputs).map(([key,value])=>{
      const file=this._work(value);
      return [key,{path:file,exists:fs.existsSync(file)}];
    }));
    const skills=outputs.skills.exists?fs.readdirSync(outputs.skills.path,{withFileTypes:true})
      .filter(entry=>entry.isDirectory())
      .map(entry=>projectFiles.resolveWithin(project.root,path.join(outputs.skills.path,entry.name,"SKILL.md")))
      .filter(filename=>fs.existsSync(filename)):[];
    return { project_root:project.root, game_root:project.game_root, project_id:project.project_id,
      selected_exe:profile?.selected_exe || project.selected_exe, outputs, game_skills:skills,
      translation_store:translationStore.storeInfo(outputs.translations.path),
      discovery_skill:path.join(__dirname,"..","skills","game-discovery","SKILL.md") };
  }

  async getProfile({dir,exe}={}){
    let target=this.gameDir;
    if(dir){
      const candidate=path.isAbsolute(dir)?dir:path.resolve(this.gameDir,dir);
      if(this.project) projectFiles.resolveProject({cwd:this.project.root,gameDir:candidate});
      target=candidate;
    }
    const profile=buildProfile(target,{project:this.project,exe,advice:buildAdvice});
    if(this.project && exe && profile.main_exe && this.project.selected_exe!==profile.main_exe) {
      this.project=projectFiles.selectProjectExecutable(this.project,profile.main_exe);
    }
    this.gameDir=profile.dir;
    this.lastScan={...profile,root:profile.dir,main_exe:profile.main_exe?path.resolve(profile.dir,profile.main_exe):null};
    return profile;
  }

  peDetails(file){
    if(!file) throw new Error("usage: /pe <file>");
    const filename=this._resolve(file);
    if(!fs.existsSync(filename)||!fs.statSync(filename).isFile()) throw new Error("no file: "+filename);
    return {file:path.relative(this.gameDir,filename),...pe.inspectPe(filename)};
  }

  async projectExtract({source,aesKey,culture,projectExtractor}={}){
    if(projectExtractor!==undefined){
      if(source!==undefined || aesKey!==undefined || culture!==undefined){
        throw new Error("project_extractor cannot be combined with source, aes_key, or culture");
      }
      const project=this.requireProject();
      const output=runProjectExtractor(project,projectExtractor);
      if(projectExtractor==="check") return output;
      const { sources, diagnostics, statistics }=output;
      const detail=statistics===undefined?{}:{statistics};
      const failed=new Set(diagnostics.map(item=>item.source));
      const successful=sources.filter(item=>item.entries.length || !failed.has(item.source));
      const rowCount=sources.reduce((count,item)=>count+item.entries.length,0);
      if(!rowCount) return {status:"empty",complete:false,added:0,diagnostics,...detail};
      const filename=this._workOut(project.outputs.translations);
      const results=mergeSources(project,successful.map(item=>({...item,complete:!failed.has(item.source)})),
        filename,{adapter:"project-extractor"});
      return {
        status:diagnostics.length?"partial":"complete",complete:!diagnostics.length,diagnostics,results,...detail,
        added:results.reduce((count,item)=>count+item.added,0),
        retained:results.reduce((count,item)=>count+item.retained,0),
        needs_review:results.reduce((count,item)=>count+item.needs_review,0),
        revision:results[0].revision,translations_path:filename,editor_path:materializeEditor(project),
      };
    }
    const project=this.requireProject();
    const filename=this._workOut(project.outputs.translations);
    const profile=await this.getProfile();
    const defaultSource="Content/Localization/base.json";
    if(!source && fs.existsSync(this._resolve(defaultSource))) source=defaultSource;
    let result;
    const rpg=rpgmaker.detect(project.game_root);
    const summarize=(results,extra)=>({...extra,files:results.length,
      added:results.reduce((n,r)=>n+r.added,0),retained:results.reduce((n,r)=>n+r.retained,0),
      needs_review:results.reduce((n,r)=>n+r.needs_review,0),revision:results[0]?.revision,translations_path:filename});
    const adapter=source && adapters.find(candidate=>candidate.matchesSource?.(source));
    if(rpg && (!source || source.replace(/\\/g,"/").startsWith(rpg.data+"/"))){
      // RPG Maker MV/MZ: only player-visible fields and event text (never notes or scripts)
      let {sources}=rpgmaker.extract(project.game_root);
      if(source){
        const wanted=path.relative(project.game_root,this._resolve(source)).split(path.sep).join("/");
        sources=sources.filter(item=>item.source===wanted);
        if(!sources.length) throw new Error("not an RPG Maker text data file: "+source);
      }
      result=summarize(mergeSources(project,sources,filename,{adapter:"rpgmaker"}),{engine:"RPG Maker "+rpg.kind,source:source||rpg.data});
    }else if(!source && renpy.detect(project.game_root)){
      // Ren'Py: compiled scripts (.rpyc, loose or in .rpa) read offline by a sandboxed unpickler
      const raw=projectFiles.withProjectLock(project.root,()=>renpy.extract(this._python(),project.game_root,this._workOut(path.join("renpy","extract.json"))));
      const sources=renpy.toSources(raw);
      if(!sources.length) throw new Error("no Ren'Py text found"+(raw.errors.length?": "+raw.errors.slice(0,5).join(" | "):""));
      result=summarize(mergeSources(project,sources,filename,{adapter:"renpy",complete:!raw.errors.length}),
        {engine:"Ren'Py",source:"game",scripts:raw.files,errors:raw.errors.slice(0,50)});
    }else if(source && path.extname(source).toLowerCase()===".json"){
      result=mergeJsonSource(project,this._resolve(source),filename);
    }else if(adapter){
      const input=projectFiles.resolveWithin(project.game_root,this._resolve(source));
      const sourcePath=path.relative(project.game_root,input).split(path.sep).join("/");
      result=mergeSourceEntries(project,sourcePath,adapter.extract(input),filename,{adapter:adapter.id});
    }else if(profile.engines.includes("Unity")){
      const raw=projectFiles.withProjectLock(project.root,()=>this.unityExtract({source:source?this._resolve(source):null,raw:true}));
      const sourcePath=source?path.relative(this.gameDir,this._resolve(source)).split(path.sep).join("/") : ".";
      const rows=[...new Map(raw.strings.map(row=>[JSON.stringify([row.source,row.text]),row])).entries()];
      const diagnostics={files:raw.files,errors:raw.errors,monobehaviours_without_typetree:raw.monobehaviours_without_typetree,type_trees:raw.type_trees};
      if(raw.nikke_locale_cache) diagnostics.nikke_locale_cache=raw.nikke_locale_cache;
      if(!rows.length && raw.nikke_locale_cache?.status==="unsupported_nkdb"){
        return {...diagnostics,status:"unsupported_nkdb",added:0,translations_path:filename};
      }
      result={...mergeSourceEntries(project,sourcePath,rows.map(([locator,row])=>({locator,value:row.text})),filename,
        {complete:!raw.errors.length && !raw.monobehaviours_without_typetree,adapter:"unity"}),...diagnostics};
    }else if(!source && profile.engines.includes("Unreal")){
      let errors;
      const raw=projectFiles.withProjectLock(project.root,()=>{
        ({ errors }=this.unrealExtract({aesKey:aesKey||process.env.NA_HOOK_AES_KEY||null}));
        return this.unrealImport({raw:true,culture:culture||"en"});
      });
      result={...mergeSourceEntries(project,"Content/Paks",raw.map(row=>({locator:row.source_fn,value:row.key})),filename,{complete:!errors.length,adapter:"unreal"}),errors};
    }else throw new Error("unsupported extraction source: choose a JSON file inside the game or a supported Unity or Unreal source");
    return {...result,editor_path:materializeEditor(project)};
  }

  /** Rebuild <project>/release/patch (translated game files for the installer). */
  async patchBuild({font,requireApproved=false}={}){
    const project=this.requireProject();
    return buildPatch(project,{font,requireApproved});
  }

  async projectRefresh({sources=[]}={}){
    const project=this.requireProject();
    const profile=await this.getProfile();
    return inventory.refreshProjectInventory(project,profile.fingerprint,{sources});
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
    if(this.project){
      const profile=await this.getProfile({dir:options.dir});
      return inventory.projectInventory(this.project,profile.fingerprint,options);
    }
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
    const pkgRootHint=path.join(__dirname,"..","..");
    // Never install silently: only on an interactive terminal, after a yes.
    if(process.env.NA_HOOK_NO_AUTOINSTALL||!process.stdin.isTTY||!process.stdout.isTTY){
      console.log(yellow("frida chưa được cài — các lệnh /attach, /spawn, /hook, /inject sẽ không chạy.")+dim('  Cài: cd "'+pkgRootHint+'" && npm install frida'));
      return false;
    }
    const answer=await new Promise(res=>{ const rl=readline.createInterface({input:process.stdin,output:process.stdout}); rl.question(yellow("frida chưa được cài. Cài ngay bằng npm (vài chục MB)? [y/N] "),a=>{ rl.close(); res(a); }); });
    if(!/^(y|yes|c|có|co)$/i.test(String(answer).trim())){ console.log(dim("bỏ qua — các lệnh phân tích tĩnh vẫn dùng được.")); return false; }
    console.log(yellow("đang cài frida..."));
    const pkgRoot=path.join(__dirname,"..","..");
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
    const options=typeof arg==="string"?profileOptions(splitArgs(arg)):arg;
    const profile=await this.getProfile(options);
    if(options?.json) console.log(JSON.stringify(profile,null,2));
    else{
      console.log(bold("GAME PROFILE — ")+profile.dir);
      if(this.project) console.log("  project  : "+this.project.root);
      console.log(detect.formatReport(this.lastScan));
      if(profile.imports) console.log("  imports  : "+profile.imports.total+" symbols ("+profile.imports.status+")");
      if(profile.data_files.length) console.log("  data     : "+profile.data_files.slice(0,10).map(data=>data.file).join(", "));
      for(const line of profile.advice) console.log(green("  • ")+line);
      for(const route of profile.routes){
        console.log("  "+cyan(route.engine)+"  route="+route.route+dim("  (frida: "+route.frida+")"));
        for(const step of route.steps) console.log(dim("    - "+step));
      }
    }
    return profile;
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
    const details=this.peDetails(pathArg(arg));
    console.log(bold(path.basename(details.file)));
    console.log("  bits      : "+({32:"x86 (32-bit)",64:"x64 (64-bit)"}[details.header.bits]||"?"));
    console.log("  subsystem : "+(details.header.subsystem||"?"));
    console.log("  size      : "+human(details.header.size||0));
    console.log("  imports   : "+details.imports.status+(details.imports.error?" ("+details.imports.error+")":""));
    for(const module of details.imports.modules.slice(0,40)){
      console.log("    "+module.name+": "+module.symbols.slice(0,40).map(symbol=>symbol.name||"#"+symbol.ordinal).join(", "));
    }
    console.log("  exports   : "+details.exports.status+(details.exports.error?" ("+details.exports.error+")":""));
    return details;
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
    return new ElevatedFridaCtrl({ workDir:this.workDir, gameRoot:this.gameDir, pkg:require("../../package.json").version });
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
  async cmd_editor(){
    const project=this.requireProject();
    await this.liveEditor?.close();
    const liveHook=require("../editor/live-hook").createLiveHook(this);
    this.liveEditor=await startEditor(project,{liveHook});
    console.log(this.liveEditor.url);
    if(!liveHook) console.log(dim("Chỉ OCR · chưa xác minh được phiên Hook offline."));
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
    if(!parts.length) throw new Error("usage: /inject <translations.json> [utf8|utf16] [--font <name>] [--no-tmp]");
    let font=null, tmp=true; const rest=[];
    for(let i=0;i<parts.length;i++){
      if(parts[i]==="--font"&&parts[i+1]) font=parts[++i];
      else if(parts[i]==="--no-tmp") tmp=false;
      else rest.push(parts[i]);
    }
    return this.injectFile(rest[0], /^(utf8|utf16)$/i.test(rest[1]||"")?rest[1].toLowerCase():"utf8", font?{name:font,tmp}:null);
  }

  async injectFile(file, encMode="utf8", font=null){
    const p=this._work(file);
    if(!fs.existsSync(p)||!fs.statSync(p).isFile()) throw new Error("no file: "+p);
    const t=new TranslateModule();
    const data=t.readFile(p);
    const v=t.validate(data);
    const selection=this._runtimeRows(data.strings,"injecting");
    const usable=await this.fc.injectData({...data,strings:selection.ship},encMode,p,font);
    console.log(green("injected "+usable+" translated entries")+dim(" ("+v.stats.untranslated+" untranslated, "+v.warnings.length+" warnings) from "+path.basename(p)));
    const left_out=printLeftOut(selection.held);
    console.log(dim("capture hook keeps running; new untranslated strings: /untranslated"));
    console.log(dim("rollback: "+ROLLBACK.inject));
    for(const [ts,kind,text] of this.fc.lastEvents(6)) console.log("  ["+kind+"] "+text);
    return { injected:usable, left_out };
  }

  /** Rows a runtime route (inject / native) may use: same rule as patch_build, non-strict tags as before. */
  _runtimeRows(strings,action){
    try{ return selectRows(strings,{strictTags:false}); }
    catch(err){ throw new Error("validation error(s) in the file — fix them before "+action+" (see /validate): "+err.message); }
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
      } else items=t.readFile(fp).strings.filter(row=>!row.source_missing);
    }
    if(format==="json"){
      if(!Array.isArray(items[0]||[])) throw new Error("JSON export takes captures/untranslated; to copy a translation file just copy it");
      const r=this._mergeCaptureItems(outPath,items,lang);
      console.log(green("wrote "+outPath)+"  total "+r.total+" (added "+r.added+" new from "+from+")"+(this._isProjectTranslations(outPath)?dim(" — project translations"):""));
      return r;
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
  translationBatch({ file, offset=0, limit=50, only="untranslated", query, source, locator, id, cursor }){
    if(this.project){
      const result=batchProjectTranslations(this.project,{file,offset,limit,only,query,source,locator,id,cursor,machineDrafts:only==="machine_drafts"});
      console.log(JSON.stringify(result));
      return result;
    }
    const p=this._work(file);
    if(!fs.existsSync(p)) throw new Error("no file: "+p);
    const t=new TranslateModule();
    const r=t.batch(t.readFile(p),{offset,limit,only,query});
    console.log(JSON.stringify(r,null,1));
    if(r.matched>offset+r.items.length) console.log("more: call again with offset="+(offset+r.items.length));
    return r;
  }

  /** Read the project's translation guide, or replace it when content is given (expected_hash from the last read). */
  translationGuide({ content, expected_hash }={}){
    const project=this.requireProject();
    if(content===undefined){ const r=translationGuide.readGuide(project); console.log(JSON.stringify(r)); return r; }
    try{
      const r=translationGuide.writeGuide(project,{content,expected_hash});
      console.log(JSON.stringify(r));
      return r;
    }catch(e){
      if(e.code==="GUIDE_CONFLICT") console.log("Current guide (hash "+e.current.hash+"):\n"+e.current.content);
      throw e;
    }
  }

  /** Write translations / glossary into the file. opts: {file, entries:[{key|index,value}], glossary:[{term,translation,note}]} */
  translationApply({ file, entries=[], glossary=null, revision }){
    if(this.project){
      const result=applyProjectTranslations(this.project,{file,entries,glossary,revision});
      console.log(JSON.stringify(result));
      return result;
    }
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
    return fonts.findPython();
  }
  /** Extract TextAsset / MonoBehaviour text with UnityPy and merge it into translations.json. */
  unityExtract({ source=null, file="translations.json", raw=false }={}){
    const { spawnSync }=require("child_process");
    const src=source?this._resolve(source):this.gameDir;
    if(path.extname(src).toLowerCase()===".lsc" && fs.existsSync(src) && fs.statSync(src).isFile() && hasNkdbHeader(src)){
      throw new Error("unsupported NKDB locale format in Unity extraction: "+path.basename(src)+
        ". See the NIKKE offline reader in the game-text-extraction skill.");
    }
    const localeCache=source?null:inspectNikkeLocaleCache(this.gameDir);
    const py=this._python();
    if(!py) throw new Error("Python 3 not found (set NA_HOOK_PYTHON). Then: pip install UnityPy TypeTreeGeneratorAPI");
    const outJson=this._workOut(path.join("unity","extract.json"));
    const r=spawnSync(py[0],py.slice(1).concat([path.join(__dirname,"..","py","unity_extract.py"),src,outJson]),{encoding:"utf8",maxBuffer:256*1024*1024});
    if(r.status===3) throw new Error("UnityPy is not installed for "+py.join(" ")+": run  "+py.join(" ")+" -m pip install UnityPy TypeTreeGeneratorAPI");
    if(r.status!==0) throw new Error("unity_extract failed: "+(r.stderr||r.stdout||"").trim().slice(0,800));
    const res=JSON.parse(fs.readFileSync(outJson,"utf8"));
    if(localeCache) res.nikke_locale_cache=localeCache;
    if(raw) return res;
    const tr=this._workOut(file);
    const st=this._mergeCaptureItems(tr,res.strings.map(x=>[0,x.source,x.text]));
    console.log("unity assets: "+res.files+" files, "+res.strings.length+" strings"+(res.monobehaviours_without_typetree?", "+res.monobehaviours_without_typetree+" MonoBehaviours skipped (no type tree: IL2CPP build)":"")+(res.errors.length?", "+res.errors.length+" unreadable":""));
    console.log("merged into "+tr+": "+st.added+" new (total "+st.total+")");
    if(localeCache?.status==="unsupported_nkdb"){
      console.log("NIKKE locale cache: "+localeCache.nkdb_files+" unsupported NKDB files in "+localeCache.directory);
    }
    return { files:res.files, strings:res.strings.length, added:st.added, noTypetree:res.monobehaviours_without_typetree,
      ...(localeCache?{nikke_locale_cache:localeCache}:{}) };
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
      this._mergeCaptureItems(tr,this.fc.misses);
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
    let selection=null;
    if(fs.existsSync(tr)) selection=this._runtimeRows(new TranslateModule().readFile(tr).strings,"building the native runtime");
    const r=nativeGen.generate({ outDir, gameExe, bits, translationFile:selection?tr:null, strings:selection?selection.ship:undefined, unreal:ue });
    if(selection) r.left_out=printLeftOut(selection.held);
    r.rollback=ROLLBACK.native;
    console.log(green("native runtime project ("+bits+"-bit) -> ")+r.outDir);
    console.log("  game      : "+gameExe);
    console.log("  translations: "+(r.translations==null?yellow("none yet (export translations.json, then run again)"):r.translations+" pairs"));
    if(ue) console.log("  unreal    : virtual mount of "+path.basename(pak)+" into "+pd);
    console.log(bold("next: ")+(r.needsBuild?"run build.bat once, then play.bat":"play.bat (already built; translations refreshed)"));
    console.log(dim("rollback: "+r.rollback));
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
    if(r.paks.some(p=>p.ok)) fs.writeFileSync(path.join(this.workDir,"unreal","extract.json"),JSON.stringify({ paks:r.paks, version, paks_dir:unreal.paksDir(this.gameDir) },null,2));
    const okN=r.paks.filter(p=>p.ok).length;
    console.log("paks: "+okN+"/"+r.paks.length+" read (pak version "+(version||"?")+") -> "+r.root);
    for(const p of r.paks.filter(p=>!p.ok)) console.log("  FAILED "+path.basename(p.pak)+": "+p.error);
    const c=unreal.cultures(r.root);
    console.log(".locres files: "+r.locres.length+"  cultures: "+(Object.entries(c).map(([k,v])=>k+"("+v+")").join(", ")||"none"));
    if(!r.locres.length) throw new Error("no .locres found"+(r.paks.some(p=>/aes|encrypt|key/i.test(p.error||""))?" — the paks look encrypted: pass the game's AES key (aes_key)":" — text may be hard-coded or in IoStore-only containers"));
    return { cultures:c, version, errors:r.paks.filter(p=>!p.ok).map(p=>path.basename(p.pak)+": "+p.error) };
  }
  unrealImport({ culture="en", file="translations.json", raw=false }={}){
    const root=path.join(this.workDir,"unreal","extract");
    if(raw){
      // remember the source culture for `patch build`
      const metaFile=path.join(this.workDir,"unreal","extract.json");
      try{ const meta=JSON.parse(fs.readFileSync(metaFile,"utf8")); meta.culture=culture; fs.writeFileSync(metaFile,JSON.stringify(meta,null,2)); }catch(e){}
    }
    const out=this._workOut(file);
    const t=new TranslateModule();
    const data=!raw&&fs.existsSync(out)?t.readFile(out):{ metadata:{ tool:"na-hook", created:new Date().toISOString(), language:"", format_version:"1.0", source:"unreal:"+culture }, strings:[] };
    const r=unreal.importToMap(root,culture,data,{retainIdentity:raw});
    if(!r.files) throw new Error("no '"+culture+"' .locres in "+root+" (cultures: "+Object.keys(unreal.cultures(root)).join(", ")+")");
    if(raw) return data.strings;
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
    const root=this._resolve(pathArg(String(arg||"").replace(/--refresh/g,"")));
    if(!fs.existsSync(root)||!fs.statSync(root).isDirectory()) throw new Error("not a directory: "+root);
    const list=fonts.checkFonts(root);
    if(!list.length) console.log(yellow("no .ttf/.otf/.ttc files under ")+root+yellow(" — fonts are packed in engine assets."));
    for(const f of list){
      if(f.error) console.log("  "+red("? ")+f.file+dim("  ("+f.error+")"));
      else console.log("  "+(f.ok?green("✓ "):red("✗ "))+f.file+"  "+f.covered+"/"+f.total+" Vietnamese letters"+(f.ok?"":dim("  missing e.g. ")+f.missing_sample));
    }
    const packed=fonts.checkPackedFonts(root,{refresh:splitArgs(arg||"").includes("--refresh")});
    for(const f of packed){
      const lbl="packed:"+f.source;
      if(!f.verifiable) console.log("  "+yellow("? ")+lbl+dim("  cannot verify offline"+(f.note?" ("+f.note+")":"")));
      else console.log("  "+(f.ok?green("✓ "):red("✗ "))+lbl+"  "+f.covered+"/"+f.total+" Vietnamese letters"+(f.ok?"":dim("  missing e.g. ")+f.missing_sample));
    }
    for(const n of packed.notes||[]) console.log(dim("  note: "+n));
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
    const H={editor:()=>this.cmd_editor(),scan:a=>this.cmd_scan(a),profile:a=>this.cmd_profile(a),info:()=>this.cmd_info(),files:a=>this.cmd_files(a),inventory:a=>this.cmd_inventory(a),pe:a=>this.cmd_pe(a),strings:a=>this.cmd_strings(a),attach:a=>this.cmd_attach(a),spawn:a=>this.cmd_spawn(a),resume:()=>this.cmd_resume(),stop:()=>this.cmd_stop(),detach:()=>this.cmd_detach(),modules:()=>this.cmd_modules(),hook:a=>this.cmd_hook(a),hook_exports:a=>this.cmd_hook_exports(a),list_hooks:()=>this.cmd_list_hooks(),translate:a=>this.cmd_translate(a),inject:a=>this.cmd_inject(a),export:a=>this.cmd_export(a),validate:a=>this.cmd_validate(a),untranslated:a=>this.cmd_untranslated(a),unreal_extract:a=>{ const t=splitArgs(a); const i=t.indexOf("--aes"); return this.unrealExtract({ aesKey:i>=0?t[i+1]:null }); },
      unreal_import:a=>{ const t=splitArgs(a); return this.unrealImport({ culture:t[0]||"en", file:t[1]||"translations.json" }); },
      unreal_build:a=>{ const t=splitArgs(a); return this.unrealBuild({ culture:t[0]||"en", file:t[1]||"translations.json" }); },
      unreal_mount:a=>this.unrealMount({ pak:pathArg(a)||null }),fonts:a=>this.cmd_fonts(a),unity_extract:a=>this.unityExtract({ source:pathArg(a)||null }),native:a=>{ const t=splitArgs(a); const ie=t.indexOf("--exe"), it=t.indexOf("--tr"); return this.nativeBuild({ exe:ie>=0?t[ie+1]:null, file:it>=0?t[it+1]:"translations.json" }); },log:a=>this.cmd_log(a),import:a=>{ const t=splitArgs(a); const i=t.indexOf("--tr"); return this.importTranslations({ file:t.filter((x,k)=>x!=="--tr"&&k!==i+1)[0], translationFile:i>=0?t[i+1]:(this.project?undefined:"translations.json") }); },
      review_html:a=>{ const t=splitArgs(a); const o=t.indexOf("--only"), r=t.indexOf("--tr"); const skip=new Set([o,o+1,r,r+1].filter(k=>k>=0)); return this.exportReview({ out:t.filter((x,k)=>!skip.has(k))[0], only:o>=0?t[o+1]:"all", translationFile:r>=0?t[r+1]:(this.project?undefined:"translations.json") }); },
      project_captures:a=>this.importCaptures({ from:pathArg(a)||"captures" }),search:a=>this.cmd_search(a),dump:a=>this.cmd_dump(a),events:a=>this.cmd_events(a),help:()=>this.cmd_help()};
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
    await this.liveEditor?.close();
    await this.fc.stop();
    console.log(dim("bye."));
  }
}

function commandOptions(argv,{switches=[],values=[]}={}){
  const options={ positional:[] };
  for(let index=0;index<argv.length;index++){
    const arg=argv[index];
    if(arg==="--"){ options.positional.push(...argv.slice(index+1)); break; }
    const key=arg.slice(2);
    if(arg.startsWith("--")&&switches.includes(key)) options[key]=true;
    else if(arg.startsWith("--")&&values.includes(key)){
      if(index+1>=argv.length || argv[index+1].startsWith("--")) throw new Error("missing value for "+arg);
      const value=argv[++index];
      options[key]=["source","image"].includes(key)?[...(options[key]||[]),value]:value;
    } else options.positional.push(arg);
  }
  return options;
}

function profileOptions(argv){
  const { positional, json=false, exe=null }=commandOptions(argv,{switches:["json"],values:["exe"]});
  if(positional.length>1) throw new Error("usage: na-hook profile [dir] [--exe <file>] [--json]");
  return {dir:positional[0]||null,profile:true,json,exe};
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
    return profileOptions(argv.slice(1));
  }
  if(first.startsWith("-")) return {help:true};
  const looksPath=path.isAbsolute(first)||/^[A-Za-z]:[\\/]/.test(first)||first.includes("/")||first.includes("\\");
  if(looksPath) return {dir:first};
  try{ if(fs.existsSync(first)&&fs.statSync(first).isDirectory()) return {dir:first}; }catch(e){}
  return {help:true,bad:first};
}

// ---- agent setup: MCP config + skills (see src/cli/agent-setup.js) --------

function flagValues(args,name){
  const out=[];
  for(let i=0;i<args.length;i++) if(args[i]===name&&args[i+1]&&!args[i+1].startsWith("--")) out.push(args[++i]);
  return out;
}
const quoteArg=s=>/\s/.test(s)?'"'+s+'"':s;
function projectDirArg(args){
  const i=args.indexOf("--project");
  if(i<0) return null;
  return path.resolve(args[i+1]&&!args[i+1].startsWith("--")?args[i+1]:process.cwd());
}

/** na-hook mcp-config [--agent <id|a,b|all>] [--project [dir]] [--list] [--json] [--print] [--dry-run] [--no-cli] [--cmd <command...>] */
async function cmdMcpConfig(argv,{quietSkillsHint=false}={}){
  const raw=argv||[];
  const cmdAt=raw.indexOf("--cmd");
  const args=cmdAt>=0?raw.slice(0,cmdAt):raw;
  const has=f=>args.includes(f);
  const json=has("--json"), dryRun=has("--dry-run");
  let agent=flagValues(args,"--agent").join(",")||null;
  const projectDir=projectDirArg(args);
  let cmdParts=cmdAt>=0?raw.slice(cmdAt+1):null;
  cmdParts=agentSetup.normalizeMcpCommand(cmdParts&&cmdParts.length?cmdParts:agentSetup.defaultMcpCommand());
  const table=agentSetup.agentTable();
  const known=table.map(a=>a.id);
  const detected=agentSetup.detectMcpClients();
  if(has("--list")){
    const list={detected:detected.map(c=>({id:c.id,name:c.name,config:c.configPath})),known,calling_agent:agentSetup.callingAgent(),command:cmdParts};
    if(json) console.log(JSON.stringify(list,null,2));
    else{
      console.log(bold("AI agent trên máy này:"));
      detected.forEach(c=>console.log("  "+cyan(c.id.padEnd(15))+c.name+"  "+dim(c.configPath)));
      if(!detected.length) console.log(dim("  (không phát hiện agent nào)"));
      console.log(dim("Hỗ trợ: "+known.join(", ")));
    }
    return 0;
  }
  if(has("--print")){
    const type=(agent&&table.find(a=>a.id===agent)?.type)||"mcpServers";
    console.log(type==="toml"?agentSetup.tomlSection(cmdParts):agentSetup.mergeMcpConfig("",{type,configPath:""},cmdParts).text);
    return 0;
  }
  if(!agent){
    const caller=agentSetup.callingAgent();
    if(caller){ agent=caller; if(!json) console.log(dim("Đang chạy trong "+caller+" -> cấu hình cho "+caller+" (dùng --agent để chọn khác).")); }
    else if(projectDir) agent="all";
  }
  if(!agent){
    if(!detected.length){
      console.log(yellow("Không phát hiện AI agent nào. Chọn rõ: na-hook mcp-config --agent <"+known.join("|")+">  hoặc thêm thủ công:"));
      console.log(agentSetup.mergeMcpConfig("",{type:"mcpServers",configPath:""},cmdParts).text);
      return 0;
    }
    if(!process.stdin.isTTY){
      const hint={error:"no --agent given and no terminal to ask",detected:detected.map(c=>c.id),
        usage:"na-hook mcp-config --agent <"+detected.map(c=>c.id).join("|")+"|all>"};
      console.log(json?JSON.stringify(hint,null,2):red("Cần chọn agent: ")+hint.usage+dim("\n(đã phát hiện: "+hint.detected.join(", ")+")"));
      return 2;
    }
    console.log(bold("\nPhát hiện các AI agent sau:"));
    detected.forEach((c,i)=>console.log(`  ${i+1}. ${c.name}  ${dim("("+c.configPath+")")}`));
    console.log(`  ${detected.length+1}. Tất cả`);
    console.log(`  ${detected.length+2}. ${dim("Bỏ qua (config thủ công)")}`);
    const rl=readline.createInterface({input:process.stdin,output:process.stdout});
    const answer=await new Promise(res=>rl.question(cyan("\nChọn agent để config (1-"+(detected.length+2)+"): "),res));
    rl.close();
    const n=parseInt(answer,10);
    if(n===detected.length+1) agent="all";
    else if(detected[n-1]) agent=detected[n-1].id;
    else{ console.log(dim("Đã bỏ qua.")); return 0; }
  }
  let clients;
  try{ clients=agentSetup.selectClients(agent,{projectDir}); }
  catch(e){ console.log(json?JSON.stringify({error:e.message}):red(e.message)); return 1; }
  if(!clients.length){ console.log(json?JSON.stringify({error:"no agent detected"}):yellow("Không có agent nào để cấu hình.")); return 1; }
  const results=clients.map(c=>agentSetup.configureClient(c,cmdParts,{scope:projectDir?"project":"user",dryRun,useCli:!has("--no-cli")}));
  if(json) console.log(JSON.stringify({command:cmdParts,scope:projectDir?"project":"user",results},null,2));
  else{
    for(const r of results){
      if(r.ok) console.log(green("\u2713 "+(r.how==="dry-run"?"(dry-run) sẽ ghi":r.existed?"Đã cập nhật":"Đã thêm")+" na-hook -> "+r.name+": ")+r.path
        +dim(r.how!=="file"&&r.how!=="dry-run"?"  (qua "+r.how+")":r.backup?"  (backup: .na-hook.bak)":""));
      else{ console.log(yellow("\u2717 "+r.name+": "+r.error)); if(r.snippet){ console.log(dim("Thêm thủ công:")); console.log(r.snippet); } }
    }
    console.log(dim("lệnh MCP: ")+cmdParts.map(quoteArg).join(" "));
    if(results.some(r=>r.ok)) console.log(dim("Khởi động lại agent (hoặc mở phiên mới) để nạp MCP server."));
    if(!quietSkillsHint) console.log(dim("Cài skill cho agent: ")+"na-hook skills install "+(projectDir?quoteArg(projectDir):"--global"));
  }
  return results.every(r=>r.ok)?0:1;
}

/** na-hook skills install [dir] [--global] [--target claude,agents] [--json] | skills list */
async function skillsCommand(argv){
  const sub=argv[0];
  const opts=commandOptions(argv.slice(1),{switches:["global","json","dry-run"],values:["target"]});
  if(sub==="list"){
    const skills=agentSetup.bundledSkills();
    console.log(opts.json?JSON.stringify({skills,source:agentSetup.SKILLS_DIR},null,2):skills.map(s=>"  "+s).join("\n")+dim("\n(nguồn: "+agentSetup.SKILLS_DIR+")"));
    return 0;
  }
  if(sub!=="install"||opts.positional.length>1) throw new Error("usage: na-hook skills install [dir] [--global] [--target claude,agents] | na-hook skills list");
  const targets=String(opts.target||"").split(",").map(t=>t.trim()).filter(Boolean);
  const r=agentSetup.installSkills({dir:opts.positional[0]||null,global:opts.global===true,targets:targets.length?targets:undefined,dryRun:opts["dry-run"]===true});
  if(opts.json) console.log(JSON.stringify(r,null,2));
  else printSkills(r);
  return 0;
}
function printSkills(r){
  console.log(green("\u2713 Đã cài "+r.skills.length+" skill na-hook: ")+r.skills.join(", "));
  r.roots.forEach(root=>console.log("  "+root));
  console.log(dim("Agent đọc skill khi mở phiên mới (Claude Code: .claude/skills; Codex/opencode/Gemini CLI: .agents/skills)."));
}

/** na-hook setup [--agent ...] [--project [dir]] : MCP config + skills in one step. */
async function setupCommand(argv){
  const code=await cmdMcpConfig(argv,{quietSkillsHint:true});
  if(code===2) return code;   // no agent chosen yet: nothing installed
  const projectDir=projectDirArg(argv);
  const r=agentSetup.installSkills(projectDir?{dir:projectDir}:{global:true});
  if(argv.includes("--json")) console.log(JSON.stringify({skills:r},null,2));
  else printSkills(r);
  return code;
}

function printPrepared({guide,agents,skills}){
  console.log("Translation guide: "+guide.path);
  console.log("AI instructions: "+agents.path+" ("+agents.status+")"+(agents.status==="kept"?" - your own file, na-hook did not change it":"")+", "+agents.claude.path+" ("+agents.claude.status+")");
  console.log("Agent skills: "+skills.roots.join(", "));
}

async function projectCommand(argv){
  const sub=argv[1];
  const options=commandOptions(argv.slice(2),{switches:["json","no-skills"],values:["game","exe","source"]});
  if(sub==="init"){
    if(!options.game) throw new Error("usage: na-hook project init --game <directory> [--exe <relative exe>] [--no-skills]");
    const saved=projectFiles.initProject(process.cwd(),options.game,{exe:options.exe});
    rememberProject(saved);
    console.log("Project: "+saved.root);
    console.log("Game: "+saved.game_root);
    if(options["no-skills"]) console.log("Translation guide: "+translationGuide.ensureGuide(saved).path);
    else printPrepared(prepareForAgents(saved));
    return 0;
  }
  if(sub==="agents"){
    printPrepared(prepareForAgents(new App().requireProject()));
    return 0;
  }
  const app=new App();
  if(sub==="status"){
    const status=app.projectStatus();
    if(options.json) console.log(JSON.stringify(status,null,2));
    else console.log("Project: "+status.project_root+"\nGame: "+status.game_root+"\nDiscovery skill: "+status.discovery_skill);
    return 0;
  }
  if(sub==="refresh"){
    console.log(JSON.stringify(await app.projectRefresh({sources:options.source}),null,2));
    return 0;
  }
  throw new Error("usage: na-hook project <init|status|refresh|agents>");
}

async function inventoryCommand(argv){
  const opts=commandOptions(argv,{switches:["refresh","json"],values:["offset","limit","ext","kind","sort","name-contains"]});
  const app=new App(opts.positional[0]);
  const result=await app.gameInventory({ offset:opts.offset,limit:opts.limit,extension:opts.ext,
    refresh:opts.refresh,kind:opts.kind,sort:opts.sort,name_contains:opts["name-contains"] });
  console.log(JSON.stringify(result,null,2));
  return 0;
}

async function extractCommand(argv){
  const opts=commandOptions(argv,{switches:["project-extractor","check"],values:["source","aes-key","culture"]});
  if(opts.source?.length>1 || opts.positional.length || (opts.check&&!opts["project-extractor"])){
    throw new Error("usage: na-hook extract [--source <relative-path>] [--aes-key <0x...>] [--culture en] | --project-extractor [--check]");
  }
  console.log(JSON.stringify(await new App().projectExtract({
    source:opts.source?.[0],aesKey:opts["aes-key"],culture:opts.culture,
    projectExtractor:opts["project-extractor"]?(opts.check?"check":"run"):undefined,
  }),null,2));
  return 0;
}

async function translateCommand(argv){
  const opts=commandOptions(argv.slice(1),{values:["out","only","query","tr","source"]});
  const app=new App();
  if(argv[0]==="import"){
    if(opts.positional.length!==1) throw new Error("usage: na-hook translate import <file.csv|file.po|review.json> [--tr translations.json]");
    const r=app.importTranslations({file:path.resolve(opts.positional[0]),translationFile:opts.tr});
    return r.rejected.length||r.conflicts.length?1:0;
  }
  if(opts.positional.length) throw new Error("usage: na-hook translate review [--out review.html] [--only all|unreviewed|changes_requested|untranslated|flagged] [--query text] [--tr translations.json]");
  app.exportReview({out:opts.out,only:opts.only||"all",query:opts.query,translationFile:opts.tr,source:opts.source?.[0]});
  return 0;
}

async function patchCommand(argv){
  const opts=commandOptions(argv.slice(1),{switches:["require-approved"],values:["font"]});
  if(argv[0]==="preflight"){
    const check=commandOptions(argv.slice(1),{values:["evidence","proxy"]});
    if(check.positional.length) throw new Error("usage: na-hook patch preflight [--evidence <project JSON file>] [--proxy <DLL>]");
    const project=new App().requireProject();
    const observed=check.evidence ? JSON.parse(fs.readFileSync(projectFiles.resolveWithin(project.root,check.evidence),"utf8")) : undefined;
    console.log(JSON.stringify(patchPreflight(project,{observed,proxy:check.proxy}),null,2));
    return 0;
  }
  if(argv[0]!=="build" || opts.positional.length) throw new Error("usage: na-hook patch build [--font <project font file>] [--require-approved]");
  console.log(JSON.stringify(await new App().patchBuild({font:opts.font,requireApproved:opts["require-approved"]===true}),null,2));
  return 0;
}

function confirmIncompleteInstaller(count){
  return new Promise(resolve=>{
    const prompt=readline.createInterface({input:process.stdin,output:process.stdout});
    prompt.once("close",()=>resolve(false));
    prompt.question(count+" rows are untranslated. Continue packaging? [y/N] ",answer=>{
      resolve(/^y(?:es)?$/i.test(answer.trim()));
      prompt.close();
    });
  });
}

function subsCommand(argv){
  const usage="na-hook subs export [--project <dir>] [--out <file.json>] [--approved-only] [--title <game name>] [--game-version <version>]";
  const opts=commandOptions(argv,{switches:["approved-only","help"],values:["project","out","title","game-version"]});
  if(opts.help){ console.log(usage); return 0; }
  if(opts.positional.length!==1 || opts.positional[0]!=="export") throw new Error("usage: "+usage);
  const project=opts.project?rememberProject(projectFiles.readProject(path.resolve(opts.project))):new App().requireProject();
  if(!project) throw new Error("no na-hook project at "+opts.project);
  console.log(JSON.stringify(require("../release/subs-export").exportSubs(project,{
    out:opts.out&&path.resolve(opts.out),approvedOnly:!!opts["approved-only"],title:opts.title,gameVersion:opts["game-version"],
  }),null,2));
  return 0;
}

async function siteCommand(argv){
  const usage="na-hook site build [--adopt] [--image <place>=<project file>]... | site images | site publish [--repo <name>] [--version <x.y.z>] [--installer <file> | --no-installer] [--use-existing] [--confirm <code>] | site unpublish [--confirm <code>]   (all: [--project <dir>])";
  const allowed={build:{switches:["adopt"],values:["image"]},images:{},publish:{switches:["no-installer","use-existing"],values:["repo","version","installer","confirm"]},unpublish:{values:["confirm"]}};
  const action=argv[0];
  if(argv.includes("--help")){ console.log(usage); return 0; }
  if(!Object.prototype.hasOwnProperty.call(allowed,action)) throw new Error("usage: "+usage);
  const {switches=[],values=[]}=allowed[action];
  const opts=commandOptions(argv.slice(1),{switches,values:[...values,"project"]});
  if(opts.positional.length) throw new Error("usage: "+usage);
  const project=opts.project?rememberProject(projectFiles.readProject(path.resolve(opts.project))):new App().requireProject();
  if(!project) throw new Error("no na-hook project at "+opts.project);
  const print=value=>console.log(JSON.stringify(value,null,2));
  if(action==="images"){ print(require("../site/images").findImages(project)); return 0; }
  if(action==="build"){
    const images=Object.fromEntries((opts.image||[]).map(item=>{ const at=item.indexOf("="); if(at<1) throw new Error("--image needs <place>=<project file>"); return [item.slice(0,at),item.slice(at+1)]; }));
    print(require("../site/build").buildSite(project,{adopt:!!opts.adopt,images}));
    return 0;
  }
  const site=require("../site/publish");
  const options={repo:opts.repo,version:opts.version,installer:opts.installer,noInstaller:!!opts["no-installer"],useExisting:!!opts["use-existing"]};
  if(opts.confirm){
    print(action==="publish"?await site.publish(project,{...options,confirm:opts.confirm,onStep:name=>console.error("… "+name)}):await site.unpublish(project,{confirm:opts.confirm}));
    return 0;
  }
  const plan=action==="publish"?await site.planPublish(project,options):await site.planUnpublish(project);
  console.log(plan.preview);
  if(action==="publish") console.log("Xem trang trên máy: "+plan.index);
  if(!plan.nothing_to_do) console.log("Đồng ý thì chạy lại đúng lệnh này và thêm: --confirm "+plan.code);
  return 0;
}

async function releaseCommand(argv){
  const project=new App().requireProject();
  const action=argv[0];
  const sub=argv[1];
  const opts=commandOptions(argv.slice(action==="package"?1:2),{switches:["require-approved"],values:["recipe","file","proxy","icon","dll","observed","game"]});
  let result;
  if(opts.positional.length) throw new Error("unexpected argument: "+opts.positional[0]);
  if(action==="proxy" && sub==="template") result=createProxyTemplate(project,{dll:opts.dll});
  else if(action==="proxy" && sub==="evidence" && opts.file) result=writeEvidence(project,opts.file,opts.observed);
  else if(action==="proxy" && sub==="build" && opts.recipe) result=await nativeGen.buildProxy(project,opts.recipe);
  else if(action==="proxy" && sub==="verify" && opts.file) result=verifyProxy(project,opts.file);
  else if(action==="skill" && sub==="export"){
    const profile=await new App().getProfile();
    result=exportProjectSkill(project,profile,getVerifiedProxy(project,opts.proxy));
  }else if(action==="package"){
    // A NIKKE project has one kind of installer: no --game needed.
    if(!opts.game && !opts.proxy && require("../games/nikke/nikke").isNikke(project)) opts.game="nikke";
    if(opts.game){
      if(opts.proxy || opts.icon) throw new Error("--game builds a standalone game installer");
      const built=await require("../release/game-installer").buildInstaller(project,opts.game,!!opts["require-approved"]);
      console.log(JSON.stringify(built,null,2));
      return 0;
    }
    let testTranslations;
    if(process.stdin.isTTY){
      const data=readTranslations(projectFiles.resolveWithin(project.root,project.outputs.translations));
      const pending=data.strings.filter(row=>!row.value&&!row.source_missing).length;
      if(pending){
        if(!await confirmIncompleteInstaller(pending)){
          console.log("Packaging canceled.");
          return 0;
        }
        testTranslations=data;
      }
    }
    result=packageRelease(project,opts.proxy,{icon:opts.icon,requireApproved:opts["require-approved"]===true,testTranslations});
  }
  else throw new Error("use proxy template [--dll version], proxy build --recipe, proxy evidence --file <dll> --observed <text>, proxy verify --file, skill export, or package [--proxy <dll>] [--icon <ico>]");
  console.log(JSON.stringify(result,null,2));
  return 0;
}

async function mtSetupCommand(argv){
  const usage="na-hook mt setup [--status] [--yes] [--model NAME]   # install Ollama + Hy-MT for offline machine translation";
  if(argv[0]!=="setup") throw new Error(usage);
  const opts=commandOptions(argv.slice(1),{switches:["yes","status","job","help"],values:["model"]});
  if(opts.help){ console.log(usage); return 0; }
  if(opts.positional.length) throw new Error(usage);
  const setup=require("../translation/mt-setup");
  const model=opts.model||setup.DEFAULT_MODEL;
  if(opts.job){
    if(!opts.yes) throw new Error("--job runs the install: it needs --yes, given only after the user agreed.");
    return mtSetupJob(setup,model);
  }
  const plan=await setup.planSetup({model});
  if(opts.status){ console.log(JSON.stringify({plan,job:setup.readStatus()},null,2)); return 0; }
  console.log(JSON.stringify(plan,null,2));
  if(plan.state==="ready") return 0;
  if(plan.state==="manual"){ console.error(plan.manual); return 1; }
  if(!setup.consentAllowed()) throw new Error("Installing is turned off (NA_HOOK_NO_AUTOINSTALL is set). "+plan.manual);
  if(!opts.yes){
    if(!process.stdin.isTTY||!process.stdout.isTTY) throw new Error("Run again with --yes after the user agrees to these steps.");
    const answer=await new Promise(res=>{ const rl=readline.createInterface({input:process.stdin,output:process.stdout}); rl.question(yellow("Cài các bước trên (Ollama + model "+plan.download+")? [y/N] "),a=>{ rl.close(); res(a); }); });
    if(!/^(y|yes|c|có|co)$/i.test(String(answer).trim())){ console.log(dim("bỏ qua, không cài gì.")); return 1; }
  }
  const result=await setup.runSetup(plan,{log:line=>{ if(line) console.error(dim(line)); }});
  console.log(JSON.stringify(result,null,2));
  return result.ok?0:1;
}

// Background job started by MCP mt_setup: status in ~/.na-hook/mt-setup.json, output in mt-setup.log.
async function mtSetupJob(setup,model){
  const paths=setup.statusPaths();
  fs.mkdirSync(paths.dir,{recursive:true});
  fs.writeFileSync(paths.log,"");
  const started=new Date().toISOString();
  let status={state:"running",pid:process.pid,model,step:"plan",started};
  const save=extra=>{ status={...status,...extra}; setup.writeStatus(undefined,status); };
  const log=line=>{
    if(!line) return;
    fs.appendFileSync(paths.log,line+"\n");
    const step=/^step (\w+):/.exec(line);
    if(step) save({step:step[1]});
    else if(line==="check") save({step:"check"});
  };
  save({});
  // Heartbeat: readStatus treats a "running" job that stops touching its status as stopped.
  const beat=setInterval(()=>{ try{ const now=new Date(); fs.utimesSync(paths.json,now,now); }catch{} },60000);
  try{
    const plan=await setup.planSetup({model});
    if(plan.state==="manual") throw new Error(plan.manual);
    if(plan.state==="setup" && !setup.consentAllowed()) throw new Error("Installing is turned off (NA_HOOK_NO_AUTOINSTALL is set). "+plan.manual);
    const result=plan.state==="ready" ? {ok:true,check:await require("../translation/machine-translation").check()} : await setup.runSetup(plan,{log});
    save({state:result.ok?"done":"failed",finished:new Date().toISOString(),check:result.check||null,
      ...(result.ok?{}:{failed_step:result.step,error:result.error,manual:result.manual})});
    return result.ok?0:1;
  }catch(err){
    log(String(err.message||err));
    save({state:"failed",finished:new Date().toISOString(),error:String(err.message||err)});
    return 1;
  }finally{ clearInterval(beat); }
}

async function uiCommand(argv){
  const usage="na-hook ui   # translation projects: progress, open folder, edit";
  const opts=commandOptions(argv,{switches:["help"]});
  if(opts.help){ console.log(usage); return 0; }
  if(opts.positional.length) throw new Error("usage: "+usage);
  if(!process.stdin.isTTY||!process.stdout.isTTY){ console.error("na-hook ui cần chạy trực tiếp trong terminal."); return 1; }
  const {ProjectUi}=require("./tui");
  const ui=new ProjectUi({edit:root=>{
    const project=projectFiles.readProject(root);
    if(!project) throw new Error("không thấy project trong "+root);
    return startEditor(project);
  }});
  await ui.run();
  // Browser tabs keep editor connections open; leaving the UI stops the editors.
  if(ui.editors.size) process.exit(0);
  return 0;
}

function main(argv){
  if(argv[0]==="ui") return uiCommand(argv.slice(1));
  // Backend of the desktop app (app/): JSON lines on stdin/stdout, not meant for people.
  if(argv[0]==="app-server") return require("../app/server").runAppServer().then(()=>process.exit(0));
  if(argv[0]==="mt") return mtSetupCommand(argv.slice(1));
  if(argv[0]==="translate" && ["ai","machine"].includes(argv[1])){
    const mode=argv[1];
    const opts=commandOptions(argv.slice(2),{switches:["save","help","drafts","all","check"],values:["project","limit","offset","source","query"]});
    const usage="na-hook translate ai|machine [--project DIR] [--limit 1..500] [--offset N] [--source PATH] [--query TEXT] [--all (machine only)] [--save (machine only)] [--drafts (ai only)]\n       na-hook translate machine --check   # test the local Hy-MT server, write nothing";
    if(opts.help){ console.log(usage); return 0; }
    if(opts.check){
      if(mode!=="machine" || opts.positional.length || opts.save || opts.all || opts.drafts) throw new Error(usage);
      return require("../translation/machine-translation").check().then(result=>{
        console.log(JSON.stringify(result,null,2));
        return result.ok?0:1;
      });
    }
    if(opts.positional.length || opts.source?.length>1 || (mode==="ai" ? (opts.save || opts.all) : opts.drafts)) throw new Error(usage);
    const project=opts.project?rememberProject(projectFiles.readProject(path.resolve(opts.project))):new App().requireProject();
    const filters={limit:Number(opts.limit??(opts.all?500:50)),offset:Number(opts.offset??0),source:opts.source?.[0],query:opts.query};
    if(mode==="ai"){
      console.log(JSON.stringify({mode, ...batchProjectTranslations(project,{...filters,machineDrafts:opts.drafts})}));
      return 0;
    }
    const {machine,hasFailures}=require("../translation/machine-translation");
    return machine(project,{...filters,save:opts.save,all:opts.all}).then(result=>{
      console.log(JSON.stringify(result));
      return hasFailures(result)?1:0;
    });
  }
  if(argv[0]==="nikke") return require("../games/nikke/nikke").run(argv.slice(1));
  if(argv[0]==="proxy-import"){
    const opts=commandOptions(argv.slice(1),{switches:["swap","apply","help"],values:["format"]});
    const usage="na-hook proxy-import <project> [file] [--format nahook_tsv|nahook_untranslated|xunity|tsv|csv|json] [--swap] [--apply]";
    if(opts.help){ console.log(usage); return 0; }
    if(!opts.positional.length || opts.positional.length>2) throw new Error(usage);
    const project=projectFiles.readProject(path.resolve(opts.positional[0]));
    const result=require("../translation/proxy-import").proxyImport(project,{file:opts.positional[1],format:opts.format,swap:Boolean(opts.swap),apply:Boolean(opts.apply)});
    console.log(JSON.stringify(result,null,2));
    return 0;
  }
  if(argv[0]==="--version"||argv[0]==="-v"||argv[0]==="version"){ console.log(require("../../package.json").version); return 0; }
  if(argv[0]==="mcp"){ mcp.runMcpServer(); return 0; }
  if(argv[0]==="mcp-config"){ return cmdMcpConfig(argv.slice(1)); }
  if(argv[0]==="skills") return skillsCommand(argv.slice(1));
  if(argv[0]==="setup") return setupCommand(argv.slice(1));
  if(argv[0]==="translate" && argv[1]==="store"){
    const project=new App().requireProject();
    const filename=projectFiles.resolveWithin(project.root,project.outputs.translations);
    const options=commandOptions(argv.slice(3),{values:["out"]});
    if(options.positional.length) throw new Error("unexpected translation store option");
    let result;
    if(argv[2]==="migrate" && !options.out) result=translationStore.migrateStore(project,filename,readTranslations);
    else if(argv[2]==="export" && options.out){
      const out=projectFiles.resolveWithin(project.root,options.out);
      if(fs.existsSync(out)) throw new Error("export path already exists");
      projectFiles.writeJsonAtomic(out,readTranslations(filename));
      result={file:out};
    }else throw new Error("usage: na-hook translate store migrate | export --out <project file>");
    console.log(JSON.stringify(result,null,2));
    return 0;
  }
  if(argv[0]==="project" && argv[1]==="update"){
    const options=commandOptions(argv.slice(2),{switches:["apply"],values:["locale"]});
    if(options.positional.length) throw new Error("usage: na-hook project update [--locale en] [--apply]");
    console.log(JSON.stringify(updateProject(new App().requireProject(),options),null,2));
    return 0;
  }
  if(argv[0]==="project" && argv[1]==="list" && argv.length===2){ console.log(JSON.stringify({projects:projectRegistry.describeProjects()},null,2)); return 0; }
  if(argv[0]==="project" && argv[1]==="import-from"){
    const opts=commandOptions(argv.slice(2),{switches:["apply","help"],values:["project"]});
    const usage="na-hook project import-from <old project folder> [--project DIR] [--apply]";
    if(opts.help){ console.log(usage); return 0; }
    if(opts.positional.length!==1) throw new Error(usage);
    const project=opts.project?rememberProject(projectFiles.readProject(path.resolve(opts.project))):new App().requireProject();
    console.log(JSON.stringify(require("../core/project-import").importFromProject(project,path.resolve(opts.positional[0]),{apply:Boolean(opts.apply)}),null,2));
    return 0;
  }
  if(argv[0]==="project") return projectCommand(argv);
  if(argv[0]==="inventory") return inventoryCommand(argv.slice(1));
  if(argv[0]==="extract") return extractCommand(argv.slice(1));
  if(["proxy","skill","package"].includes(argv[0])) return releaseCommand(argv);
  if(argv[0]==="patch") return patchCommand(argv.slice(1));
  if(argv[0]==="subs") return subsCommand(argv.slice(1));
  if(argv[0]==="site") return siteCommand(argv.slice(1));
  if(argv[0]==="share"||argv[0]==="remote"){
    const remote=require("./remote-commands"), usage=argv[0]==="share"?remote.SHARE_USAGE:remote.REMOTE_USAGE;
    if(argv.includes("--help")){ console.log(usage); return 0; }
    const refused=error=>{ if(!(error instanceof require("../remote/errors").RemoteError)) throw error; console.error(error.message); return 1; };
    if(argv[0]==="remote") return remote.remoteCommand(argv[1],commandOptions(argv.slice(2),{values:["name"]})).catch(refused);
    const opts=commandOptions(argv.slice(1),{switches:["cloudflare","new-code"],values:["project","address"]});
    const project=opts.project?rememberProject(projectFiles.readProject(path.resolve(opts.project))):new App().requireProject();
    if(!project) throw new Error("no na-hook project at "+opts.project);
    return remote.shareCommand(opts,project).catch(refused);
  }
  if(argv[0]==="translate" && argv[1]==="edit"){
    const usage="Dùng: na-hook translate edit --project <thư mục project>";
    let project=null;
    try{
      const opts=commandOptions(argv.slice(2),{values:["project"]});
      // A bare path would otherwise be ignored and the current folder's project opened instead.
      if(opts.positional.length){ console.error("Đường dẫn phải đi sau --project. "+usage); return 1; }
      // --project names the project outright: it wins over NA_HOOK_WORKDIR and the current folder.
      project=opts.project ? rememberProject(projectFiles.readProject(path.resolve(opts.project))) : new App().project;
    }catch(e){
      // A project that exists but cannot be opened (game folder moved, bad manifest, location conflict) says why.
      console.error("Không mở được project: "+e.message+". "+usage);
      return 1;
    }
    if(!project){
      console.error("Không tìm thấy project na-hook. Dùng: na-hook translate edit --project <thư mục project>  (tạo mới: na-hook project init --game <thư mục game>)");
      return 1;
    }
    return startEditor(project).then(editor=>{ console.log(editor.url); console.log("Ctrl+C để dừng trình sửa."); return 0; });
  }
  if(argv[0]==="translate" && ["import","review"].includes(argv[1])) return translateCommand(argv.slice(1));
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
    console.log("  na-hook --version               # installed version (update: npm i -g na-hook@latest)");
    console.log("  na-hook mcp                     # run MCP server (stdio) for AI agents");
    console.log("  na-hook setup [--agent <id|all>] [--project [dir]]  # MCP config + skills for your AI agent(s) in one step");
    console.log("  na-hook mcp-config [--agent <id|a,b|all>] [--project [dir]] [--list] [--print] [--dry-run] [--json] [--cmd <cmd...>]");
    console.log("      agents: claude-code, claude-desktop, codex, vscode, cursor, opencode, gemini, windsurf");
    console.log("  na-hook project agents          # create or refresh AGENTS.md, CLAUDE.md and the skills in this project");
    console.log("  na-hook skills install [dir] [--global] [--target claude,agents] | skills list  # copy the agent skills");
    console.log('  na-hook profile [dir] [--exe <file>] [--json] # one-shot game profile');
    console.log("  na-hook ui                      # project list in the terminal: progress, open folder, edit");
    console.log('  na-hook project list  # every known project with its progress (JSON)');
    console.log('  na-hook project init --game <dir>  # initialize from a separate project directory');
    console.log('  na-hook project status [--json] | na-hook inventory | na-hook extract');
    console.log('  na-hook nikke --help  # NIKKE PC commands; na-hook nikke package [project] builds the installer EXE');
    console.log('  na-hook proxy-import <project> [file] [--swap] [--apply]  # continue from an installed proxy Việt hóa');
    console.log('  na-hook project import-from <old project> [--project DIR] [--apply]  # upgrade: move translations from an older project');
    console.log('  na-hook translate ai|machine --help  # AI work batch or offline Hy-MT machine drafts');
    console.log('  na-hook mt setup [--status] [--yes]  # install Ollama + Hy-MT for offline machine translation');
    console.log('  na-hook translate edit [--project <dir>] | translate review [--only unreviewed] | translate import <file>');
    console.log('  na-hook patch build [--require-approved] | na-hook skill export | na-hook package [--proxy <dll> | --game offline|reverse1999|nikke] [--require-approved]');
    console.log('  na-hook subs export [--project <dir>] [--approved-only]  # subtitle file for ScreenTrans (game files untouched)');
    console.log('  na-hook site build | site images | site publish | site unpublish  # website with progress and download, on GitHub Pages');
    console.log('  na-hook share [--cloudflare] | na-hook remote add <code>  # translate a project from another computer; it stays on this one');
    if(bad) console.log(yellow("note: '"+bad+"' is not a directory; use: na-hook run <dir>"));
    return 0;
  }
  if(profile){
    const app=new App(dir);
    return app.cmd_profile({json,exe}).then(()=>0);
  }
  const app=new App(dir);
  app.run().catch(e=>{ console.error(red(e.stack||e.message)); process.exitCode=1; });
  return 0;
}

const {detectMcpClients,mergeMcpConfig,normalizeMcpCommand}=agentSetup;
module.exports={main,App,splitArgs,detectMcpClients,mergeMcpConfig,normalizeMcpCommand};
