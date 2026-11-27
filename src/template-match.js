// na-hook - template matching for dynamic strings.
// A key with placeholders ("Score: %d", "{0} joined", "Gold: {amount}") becomes a
// pattern, so runtime text such as "Score: 120" is translated with the value
// copied into the translated template ("Điểm: 120").
// Written in plain ES5: this file is also prepended verbatim to the Frida
// inject script (frida-ctrl.js buildInjectScript), and loaded by Node tests.

var NAHOOK_TPL_TOKEN = /%(?:([0-9]+)\$)?[-+0#]*[0-9]*(?:\.[0-9]+)?(?:hh|h|ll|l|L|z|j|t)?([diuoxXeEfFgGcsp])|%%|\{([0-9]+|[A-Za-z_][A-Za-z0-9_]*)(?::[^}]*)?\}/g;

function nahookEscapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

// Parse a key into literal text and placeholder slots.
// Returns { re, prefix, slots:[{kind:"printf"|"brace", pos, id}] } or null if the key has no placeholder.
function nahookCompileKey(key) {
  var re = new RegExp(NAHOOK_TPL_TOKEN.source, "g");
  var m, last = 0, src = "^", slots = [], prefix = null, printfIndex = 0;
  while ((m = re.exec(key)) !== null) {
    var lit = key.slice(last, m.index);
    if (prefix === null && m[0] !== "%%") prefix = key.slice(0, m.index).replace(/%%/g, "%");
    src += nahookEscapeRe(lit.replace(/%%/g, "%"));
    last = m.index + m[0].length;
    if (m[0] === "%%") { src += "%"; continue; }
    if (m[3] !== undefined) {                         // {0} / {name}
      slots.push({ kind: "brace", id: m[3] });
      src += "([\\s\\S]+?)";
    } else {                                          // printf
      var conv = m[2];
      slots.push({ kind: "printf", id: m[1] ? parseInt(m[1], 10) : ++printfIndex });
      if ("diu".indexOf(conv) >= 0) src += "([-+]?[0-9]+)";
      else if ("xX".indexOf(conv) >= 0) src += "([0-9A-Fa-f]+)";
      else if ("eEfFgG".indexOf(conv) >= 0) src += "([-+]?[0-9]*\\.?[0-9]+(?:[eE][-+]?[0-9]+)?)";
      else if (conv === "c") src += "([\\s\\S])";
      else src += "([\\s\\S]+?)";
    }
  }
  if (!slots.length) return null;
  src += nahookEscapeRe(key.slice(last).replace(/%%/g, "%")) + "$";
  return { re: new RegExp(src), prefix: prefix || "", slots: slots };
}

// Fill the translated template `value` with values captured for `slots`.
function nahookFill(value, slots, caps) {
  var byBrace = {}, byPrintf = {};
  for (var i = 0; i < slots.length; i++) {
    if (slots[i].kind === "brace") { if (!(slots[i].id in byBrace)) byBrace[slots[i].id] = caps[i]; }
    else byPrintf[slots[i].id] = caps[i];
  }
  var re = new RegExp(NAHOOK_TPL_TOKEN.source, "g"), n = 0, ok = true;
  var out = value.replace(re, function (tok, pos, conv, brace) {
    if (tok === "%%") return "%";
    if (brace !== undefined) { if (brace in byBrace) return byBrace[brace]; ok = false; return tok; }
    var id = pos ? parseInt(pos, 10) : ++n;
    if (id in byPrintf) return byPrintf[id];
    ok = false; return tok;
  });
  return ok ? out : null;
}

// Build matchers from a flat { key: value } map (only keys with placeholders).
function nahookCompileTemplates(map) {
  var list = [];
  for (var k in map) {
    if (!Object.prototype.hasOwnProperty.call(map, k)) continue;
    var c = nahookCompileKey(k);
    if (c) { c.key = k; c.value = map[k]; list.push(c); }
  }
  // Longer literal prefixes first: more specific templates win.
  list.sort(function (a, b) { return b.prefix.length - a.prefix.length || b.key.length - a.key.length; });
  return list;
}

// Translate `s` with the first matching template; returns string or null.
function nahookMatchTemplate(list, s) {
  for (var i = 0; i < list.length; i++) {
    var t = list[i];
    if (t.prefix && s.lastIndexOf(t.prefix, 0) !== 0) continue;
    var m = t.re.exec(s);
    if (!m) continue;
    var r = nahookFill(t.value, t.slots, m.slice(1));
    if (r !== null) return r;
  }
  return null;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { compileKey: nahookCompileKey, compileTemplates: nahookCompileTemplates, matchTemplate: nahookMatchTemplate, fill: nahookFill };
}
