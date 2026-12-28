"use strict";
// Text as the player sees it: markup and control codes gone, real line breaks, placeholders kept.
// Used for both sides of a subtitle entry, so whatever is dropped is dropped from both.

// Tags that are markup even without a value or a closing tag.
const HTML = new Set(["b", "i", "u", "s", "sub", "sup", "nobr", "noparse", "allcaps", "uppercase", "lowercase", "smallcaps", "div", "span", "p"]);
const BBCODE = new Set(["b", "i", "u", "s"]);

/**
 * Drop open/close tags of one bracket style. `[Stop.]` and `<Quest>` are words the player reads:
 * an unknown name counts as markup only with a value (`x=1`, `x a=1`), a `/`, or a closing tag in the same text.
 */
function stripTags(text, [open, close], known) {
  const tag = new RegExp(`\\${open}(\\/?)([A-Za-z][\\w.-]*)((?:[\\s=][^\\${open}\\${close}]*|\\/)?)\\${close}`, "g");
  const names = { opened: new Set(), closed: new Set() };
  for (const [, slash, name] of text.matchAll(tag)) names[slash ? "closed" : "opened"].add(name.toLowerCase());
  // Unreal closes every style with "</>".
  const anyClose = open === "<" && text.includes("</>");
  const out = text.replace(tag, (all, slash, rawName, rest) => {
    const name = rawName.toLowerCase();
    if (name === "br" && (open === "<" || !rest)) return "\n";
    if (known.has(name)) return "";
    if (slash) return names.opened.has(name) || open === "<" ? "" : all;
    return /^(?:=|\s+[\w-]+=)/.test(rest) || rest.endsWith("/") || names.closed.has(name) || anyClose ? "" : all;
  });
  return open === "<" ? out.replace(/<\/>|<#[0-9a-f]{3,8}>/gi, "") : out;
}

/** RPG Maker: \C[2] \I[5] \. \! ... are effects; \N[1] \V[3] \P[1] \G and %1 print a value. */
function rpgmaker(text) {
  return text.replace(/\\(?:([A-Za-z]+)\[([^\]]*)\]|([GgCcIi])(?![A-Za-z])|([{}.|!><^$])|(\\))/g, (all, code, value, single, effect, slash) => {
    if (code) return /^[nvp]$/i.test(code) ? `{${code.toUpperCase()}${value}}` : "";
    if (single) return /g/i.test(single) ? "{G}" : "";
    return slash ? "\\" : "";
  }).replace(/%(\d+)/g, "{$1}");
}

/** Ren'Py: every {...} is a text tag and [...] prints a value; "[[" and "{{" are the plain characters. */
function renpy(text) {
  return text.replace(/\[\[|\{\{|\{([^{}]*)\}|\[((?:[^[\]]|\[[^\]]*\])+)\]/g, (all, tag, value) => {
    if (value !== undefined) return "{" + value.replace(/![a-z]+$/, "") + "}";
    if (tag !== undefined) return tag === "p" ? "\n" : "";
    return all[0];
  });
}

function cleanText(text, engine) {
  let out = String(text);
  if (engine === "rpgmaker") out = rpgmaker(out);
  if (engine === "renpy") out = renpy(out);
  else out = stripTags(out.replace(/\[img[^\]]*\].*?\[\/img\]/gi, ""), ["[", "]"], BBCODE);
  out = stripTags(out, ["<", ">"], HTML);
  return out.replace(/\\r\\n|\\n|\r\n?/g, "\n").replace(/\\r/g, "").replace(/\\t|\t/g, " ")
    .replace(/[^\S\n]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
}

/** Blocks separated by an empty line: what ScreenTrans anchors scrolling to. */
const paragraphs = text => text.split("\n\n").length;

module.exports = { cleanText, paragraphs };
