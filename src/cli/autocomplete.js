"use strict";
// Pure command-completion + hint logic (no I/O, unit-testable).

const COMMANDS = [
  "/scan","/profile","/info","/files","/pe","/strings","/inventory",
  "/attach","/spawn","/resume","/stop","/detach","/modules",
  "/hook","/hook_exports","/list_hooks","/log","/search","/dump","/events",
  "/export","/validate","/inject","/translate","/untranslated",
  "/fonts","/unity_extract","/native","/unreal_extract","/unreal_import","/unreal_build","/unreal_mount",
  "/help","/quit"
];

// Fixed sub-argument hints for a few commands (others take free-form args).
const ARG_HINTS = {
  attach: ["--elevated"],
  spawn: ["--elevated"],
  hook: ["unity","lua","unity_mono","unreal","godot","generic","tag_detect","auto"],
  profile: ["--json"],
  inject: ["utf8","utf16"],
  export: ["--from","--lang","--format"],
  native: ["--exe","--tr"],
  unreal_extract: ["--aes"],
  inventory: ["--refresh"],
};

// Returns full-line completions for the given input line.
function complete(line){
  if(!line || !line.startsWith("/")) return [];
  const tokens=line.split(" ");
  if(tokens.length<=1){
    return COMMANDS.filter(c=>c.startsWith(line));
  }
  const cmd=tokens[0].slice(1);
  const hints=ARG_HINTS[cmd]||[];
  const partial=tokens[tokens.length-1];
  const prefix=line.slice(0,line.length-partial.length);
  return hints.filter(h=>h.startsWith(partial)).map(h=>prefix+h);
}

// Returns a short dim hint string (or "") for live display while typing.
function hintFor(line){
  if(!line || !line.startsWith("/")) return "";
  const tokens=line.split(" ");
  if(tokens.length<=1){
    if(line==="/") return "Tab = complete   /help = all commands";
    const matches=COMMANDS.filter(c=>c.startsWith(line));
    if(matches.length===0) return "no matching command";
    if(matches.length>1) return matches.slice(0,6).join("   ") + (matches.length>6?"  \u2026":"");
    return ""; // single candidate: nothing to hint
  }
  const cmd=tokens[0].slice(1);
  const hints=ARG_HINTS[cmd]||[];
  if(!hints.length) return "";
  const partial=tokens[tokens.length-1];
  const matches=hints.filter(h=>h.startsWith(partial));
  if(matches.length<=1) return "";
  return "args: "+matches.join("   ");
}

// readline completer factory.
function makeCompleter(){
  return function(line){
    const matches=complete(line);
    const tokens=(line||"").split(" ");
    const sub=tokens.length<=1?line:tokens[tokens.length-1];
    return [matches,sub];
  };
}

module.exports={COMMANDS,ARG_HINTS,complete,hintFor,makeCompleter};
