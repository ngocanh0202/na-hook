// na-hook - Unity UI text hook (IL2CPP and Mono), capture + in-memory translation.
//
// Hooks the managed setters every Unity UI system goes through:
//   UnityEngine.UI.Text.text, TMPro.TMP_Text.text, UnityEngine.TextMesh.text,
//   UnityEngine.UIElements.TextElement.text, UnityEngine.GUIContent.text
// Methods are resolved by name through the runtime's exported embedding API
// (il2cpp_* in GameAssembly.dll, mono_* in mono-2.0-bdwgc.dll / mono.dll), so it
// works on IL2CPP builds too. Nothing is written to disk.
//
// Host-provided globals (see frida-ctrl.js):
//   TRANSLATION_MAP  { original: translated }   ({} in capture mode)
//   NAHOOK_MODE      "capture" | "inject"
//   nahookCompileTemplates / nahookMatchTemplate  (src/core/template-match.js)
(function () {
  var MAP = (typeof TRANSLATION_MAP !== "undefined") ? TRANSLATION_MAP : {};
  var MODE = (typeof NAHOOK_MODE !== "undefined") ? NAHOOK_MODE : "capture";
  var TPLS = (typeof nahookCompileTemplates === "function") ? nahookCompileTemplates(MAP) : [];
  var TARGETS = [
    // [assembly, namespace, class, method]
    ["UnityEngine.UI", "UnityEngine.UI", "Text", "set_text"],
    ["Unity.TextMeshPro", "TMPro", "TMP_Text", "set_text"],
    ["UnityEngine.TextRenderingModule", "UnityEngine", "TextMesh", "set_text"],
    ["UnityEngine", "UnityEngine", "TextMesh", "set_text"],
    ["UnityEngine.UIElementsModule", "UnityEngine.UIElements", "TextElement", "set_text"],
    ["UnityEngine.IMGUIModule", "UnityEngine", "GUIContent", "set_text"],
    ["UnityEngine", "UnityEngine", "GUIContent", "set_text"]
  ];
  // Text that comes from scenes/prefabs is deserialized straight into the
  // component and never goes through set_text. Hook OnEnable and, on leave,
  // read the current text (get_text) and write the translation (set_text).
  //   [assembly, namespace, component, text-owner namespace, text-owner class]
  var ENABLE_TARGETS = [
    ["UnityEngine.UI", "UnityEngine.UI", "Text", "UnityEngine.UI", "Text"],
    ["Unity.TextMeshPro", "TMPro", "TextMeshProUGUI", "TMPro", "TMP_Text"],
    ["Unity.TextMeshPro", "TMPro", "TextMeshPro", "TMPro", "TMP_Text"]
  ];
  // Opt-in Vietnamese font override (inject mode): NAHOOK_FONT = null | {name,tmp}.
  var FONT = (typeof NAHOOK_FONT !== "undefined") ? NAHOOK_FONT : null;
  var VISET = {};
  if (typeof NAHOOK_VI !== "undefined") for (var vi = 0; vi < NAHOOK_VI.length; vi++) VISET[NAHOOK_VI.charAt(vi)] = 1;
  function hasVi(s) { for (var i = 0; i < s.length; i++) if (VISET[s.charAt(i)] === 1) return true; return false; }
  var createFontM = null, setFontM = null, sharedFont = null, fontReady = false, fontDone = {}, tmpDone = false, tmpState = "";
  var busy = false;                 // set while we call set_text ourselves
  var OUTPUTS = {};                 // translated strings: never reported as untranslated
  for (var k0 in MAP) if (Object.prototype.hasOwnProperty.call(MAP, k0)) OUTPUTS[MAP[k0]] = 1;
  var seen = {}, missed = {}, nSeen = 0, nMiss = 0, replaced = 0, MAX = 200000;
  var hooked = {}, rt = null, api = null, attempts = 0;

  function exp(name) { try { return Module.findExportByName(null, name); } catch (e) { return null; } }
  function fn(name, ret, args) { var p = exp(name); return p ? new NativeFunction(p, ret, args) : null; }
  function info(t) { send({ type: "info", text: "[unity] " + t }); }

  function lookup(s) {
    if (Object.prototype.hasOwnProperty.call(MAP, s)) return MAP[s];
    if (TPLS.length) return nahookMatchTemplate(TPLS, s);
    return null;
  }

  function initApi() {
    if (exp("il2cpp_domain_get")) {
      rt = "il2cpp";
      api = {
        domain: fn("il2cpp_domain_get", "pointer", []),
        attach: fn("il2cpp_thread_attach", "pointer", ["pointer"]),
        assemblies: fn("il2cpp_domain_get_assemblies", "pointer", ["pointer", "pointer"]),
        image: fn("il2cpp_assembly_get_image", "pointer", ["pointer"]),
        imageName: fn("il2cpp_image_get_name", "pointer", ["pointer"]),
        cls: fn("il2cpp_class_from_name", "pointer", ["pointer", "pointer", "pointer"]),
        method: fn("il2cpp_class_get_method_from_name", "pointer", ["pointer", "pointer", "int"]),
        paramType: fn("il2cpp_method_get_param", "pointer", ["pointer", "uint32"]),
        typeName: fn("il2cpp_type_get_name", "pointer", ["pointer"]),
        newStr: fn("il2cpp_string_new_utf16", "pointer", ["pointer", "int"]),
        invoke: fn("il2cpp_runtime_invoke", "pointer", ["pointer", "pointer", "pointer", "pointer"]),
        chars: fn("il2cpp_string_chars", "pointer", ["pointer"]),
        length: fn("il2cpp_string_length", "int", ["pointer"]),
        gcNew: fn("il2cpp_gchandle_new", "uint32", ["pointer", "int"]),
        objClass: fn("il2cpp_object_get_class", "pointer", ["pointer"])
      };
      return !!(api.domain && api.assemblies && api.image && api.cls && api.method && api.newStr);
    }
    if (exp("mono_get_root_domain")) {
      rt = "mono";
      api = {
        domain: fn("mono_get_root_domain", "pointer", []),
        attach: fn("mono_thread_attach", "pointer", ["pointer"]),
        imageLoaded: fn("mono_image_loaded", "pointer", ["pointer"]),
        cls: fn("mono_class_from_name", "pointer", ["pointer", "pointer", "pointer"]),
        method: fn("mono_class_get_method_from_name", "pointer", ["pointer", "pointer", "int"]),
        compile: fn("mono_compile_method", "pointer", ["pointer"]),
        newStr: fn("mono_string_new_utf16", "pointer", ["pointer", "pointer", "int"]),
        invoke: fn("mono_runtime_invoke", "pointer", ["pointer", "pointer", "pointer", "pointer"]),
        chars: fn("mono_string_chars", "pointer", ["pointer"]),
        length: fn("mono_string_length", "int", ["pointer"]),
        gcNew: fn("mono_gchandle_new", "uint32", ["pointer", "int"]),
        objClass: fn("mono_object_get_class", "pointer", ["pointer"]),
        sig: fn("mono_method_signature", "pointer", ["pointer"]),
        sigParams: fn("mono_signature_get_params", "pointer", ["pointer", "pointer"]),
        typeName: fn("mono_type_get_name", "pointer", ["pointer"])
      };
      return !!(api.domain && api.imageLoaded && api.cls && api.method && api.compile && api.newStr);
    }
    return false;
  }

  // Managed string <-> JS string (header layout as fallback when the helpers are not exported).
  var CHARS_OFF = Process.pointerSize * 2 + 4, LEN_OFF = Process.pointerSize * 2;
  function readManaged(p) {
    if (p.isNull()) return null;
    var len = api.length ? api.length(p) : p.add(LEN_OFF).readS32();
    if (len <= 0 || len > 100000) return len === 0 ? "" : null;
    var chars = api.chars ? api.chars(p) : p.add(CHARS_OFF);
    return chars.readUtf16String(len);
  }
  // Translated managed strings are pinned with a GC handle and cached; without
  // gchandle support a fresh string is created per call (the caller keeps it alive).
  var STR_CACHE = {};
  function newManaged(s) {
    var c = STR_CACHE[s];
    if (c) return c;
    var buf = Memory.allocUtf16String(s);
    var obj = rt === "il2cpp" ? api.newStr(buf, s.length) : api.newStr(api.domain(), buf, s.length);
    if (api.gcNew && !obj.isNull()) { api.gcNew(obj, 1); STR_CACHE[s] = obj; }
    return obj;
  }

  function imagesIl2cpp() {
    var out = {};
    var sizeP = Memory.alloc(Process.pointerSize);
    var arr = api.assemblies(api.domain(), sizeP);
    var n = Process.pointerSize === 8 ? sizeP.readU64().toNumber() : sizeP.readU32();
    for (var i = 0; i < n; i++) {
      var img = api.image(arr.add(i * Process.pointerSize).readPointer());
      if (img.isNull()) continue;
      var nm = api.imageName ? api.imageName(img).readUtf8String() : "";
      out[nm.replace(/\.dll$/i, "")] = img;
    }
    return out;
  }

  function stringParamOk(m, i) {
    if (rt !== "il2cpp" || !api.paramType || !api.typeName) return true;
    try { var t = api.paramType(m, i || 0); return t.isNull() || api.typeName(t).readUtf8String() === "System.String"; } catch (e) { return true; }
  }

  // Mono font-overload gate: stringParamOk can't introspect mono (it returns true so set_text is unchanged),
  // but CreateDynamicFontFromOSFont has (string,int) and (string[],int); a wrong-type arg is an uncatchable AV.
  // So the font resolution requires POSITIVE confirmation that param i is System.String; any gap fails closed.
  function monoParamIsString(m, i) {
    if (rt !== "mono") return true;
    if (!api.sig || !api.sigParams || !api.typeName) return false;
    try {
      var sg = api.sig(m); if (sg.isNull()) return false;
      var it = Memory.alloc(Process.pointerSize); it.writePointer(ptr(0));
      for (var j = 0; j <= i; j++) { var t = api.sigParams(sg, it); if (t.isNull()) return false; if (j === i) { var n = api.typeName(t); return !n.isNull() && n.readUtf8String() === "System.String"; } }
    } catch (e) {}
    return false;
  }

  function textOk(s) { return s !== null && s.length >= 1 && /[A-Za-z\u00C0-\u024F\u0370-\u04FF\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF\uFF21-\uFF5A]/.test(s); }

  // capture: report s, return null. inject: return translation (or null + miss report).
  function handle(key, s) {
    if (!textOk(s)) return null;
    if (MODE === "capture") {
      if (!seen[s] && nSeen < MAX) { seen[s] = 1; nSeen++; send({ type: "string", fn: key, text: s }); }
      return null;
    }
    if (OUTPUTS[s]) return null;
    var t = lookup(s);
    if (t === null) {
      if (!missed[s] && nMiss < MAX) { missed[s] = 1; nMiss++; send({ type: "miss", fn: key, text: s }); }
      return null;
    }
    OUTPUTS[t] = 1;
    return t === s ? null : t;
  }

  // Lazy, one-shot, main thread (first interceptor hit): build the shared OS font.
  function ensureFont() {
    if (fontReady) return;
    fontReady = true;
    try {
      var sz = Memory.alloc(4); sz.writeS32(16);
      var f = invoke(createFontM, ptr(0), [newManaged(FONT.name), sz]);
      if (f && !f.isNull()) { if (api.gcNew) api.gcNew(f, 1); sharedFont = f; }
    } catch (e) {}
  }
  // After a successful UGUI Text replacement: swap in the shared font once per component.
  function applyFont(comp, t) {
    if (!FONT || !setFontM || !createFontM || !hasVi(t) || fontDone[comp.toString()]) return;
    try {
      ensureFont();
      if (!sharedFont) return;
      busy = true;
      try { invoke(setFontM, comp, [sharedFont]); fontDone[comp.toString()] = 1; } finally { busy = false; }
    } catch (e) { busy = false; }
  }

  // TMP global fallback (B2): one TMP font asset built from sharedFont, appended once to
  // TMP_Settings.fallbackFontAssets (tagged NAHOOK-VI so a script reload doesn't duplicate it).
  // Lazy, one-shot, main thread. Any unresolved symbol / null result -> clean no-op.
  function ensureTmpFallback() {
    if (tmpDone) return;
    tmpDone = true;
    var step = "start";
    try {
      var TAG = "NAHOOK-VI";
      if (!api.objClass || !sharedFont) { tmpState = "unavailable"; return info("TMP fallback unavailable (runtime/font)"); }
      var imgs = rt === "il2cpp" ? imagesIl2cpp() : null;
      var klass = function (asms, ns, n) {
        for (var i = 0; i < asms.length; i++) {
          var im = rt === "il2cpp" ? imgs[asms[i]] : api.imageLoaded(Memory.allocUtf8String(asms[i]));
          if (!im || im.isNull()) continue;
          var c = api.cls(im, Memory.allocUtf8String(ns), Memory.allocUtf8String(n));
          if (!c.isNull()) return c;
        }
        return null;
      };
      var meth = function (c, n, argc) { if (!c) return null; var m = api.method(c, Memory.allocUtf8String(n), argc); return m.isNull() ? null : m; };
      var tmpAsm = ["Unity.TextMeshPro"], coreAsm = ["UnityEngine.CoreModule", "UnityEngine"];
      var objC = klass(coreAsm, "UnityEngine", "Object");
      var createM = meth(klass(tmpAsm, "TMPro", "TMP_FontAsset"), "CreateFontAsset", 1);
      var listM = meth(klass(tmpAsm, "TMPro", "TMP_Settings"), "get_fallbackFontAssets", 0);
      var setNameM = meth(objC, "set_name", 1), getNameM = meth(objC, "get_name", 0);
      if (createM && rt === "il2cpp" && api.paramType && api.typeName) {   // only the CreateFontAsset(Font) overload is safe
        var pt = null; try { var tp = api.paramType(createM, 0); pt = tp.isNull() ? null : api.typeName(tp).readUtf8String(); } catch (e) {}
        if (pt !== "UnityEngine.Font") createM = null;
      }
      if (!createM || !listM || !setNameM || !getNameM) { tmpState = "unavailable"; return info("TMP fallback unavailable (TMP API not found)"); }
      step = "list";
      var list = invoke(listM, ptr(0), null);
      if (!list || list.isNull()) { tmpState = "unavailable"; return info("TMP fallback unavailable (no fallback list)"); }
      var lc = api.objClass(list);
      var addM = lc && !lc.isNull() ? meth(lc, "Add", 1) : null, cntM = lc && !lc.isNull() ? meth(lc, "get_Count", 0) : null, itemM = lc && !lc.isNull() ? meth(lc, "get_Item", 1) : null;
      if (!addM || !cntM || !itemM) { tmpState = "unavailable"; return info("TMP fallback unavailable (List API not found)"); }
      step = "scan";
      var cb = invoke(cntM, list, null);
      if (!cb || cb.isNull()) { tmpState = "unavailable"; return; }
      var n = cb.add(Process.pointerSize * 2).readS32(), idx = Memory.alloc(4);
      if (!(n >= 0 && n <= 4096)) { tmpState = "unavailable"; return info("TMP fallback unavailable (implausible list count)"); }
      for (var i = 0; i < n; i++) {
        idx.writeS32(i);
        var it = invoke(itemM, list, [idx]);
        if (!it || it.isNull()) continue;
        var nm = invoke(getNameM, it, null);
        if (nm && !nm.isNull() && readManaged(nm) === TAG) { tmpState = "present"; return; }
      }
      step = "create";
      var asset = invoke(createM, ptr(0), [sharedFont]);
      if (!asset || asset.isNull()) { tmpState = "unavailable"; return info("TMP fallback unavailable (CreateFontAsset returned null)"); }
      if (api.gcNew) api.gcNew(asset, 1);
      invoke(setNameM, asset, [newManaged(TAG)]);
      var back = invoke(getNameM, asset, null);
      if (!back || back.isNull() || readManaged(back) !== TAG) { tmpState = "unavailable"; return info("TMP fallback unavailable (could not tag asset)"); }
      step = "add";
      invoke(addM, list, [asset]);
      tmpState = "added";
    } catch (e) { tmpState = "unavailable"; info("TMP fallback error at " + step + ": " + e.message); }
  }
  // After a successful TMP replacement with Vietnamese text: install the TMP fallback once.
  function applyTmp(t) {
    if (!FONT || !FONT.tmp || tmpDone || !createFontM || !hasVi(t)) return;
    try {
      ensureFont();
      busy = true;
      try { ensureTmpFallback(); } finally { busy = false; }
    } catch (e) { busy = false; }
  }

  function hookSetter(key, addr) {
    Interceptor.attach(addr, {
      onEnter: function (args) {
        if (busy) return;
        try {
          var t = handle(key, readManaged(args[1]));
          if (t === null) return;
          var obj = newManaged(t);
          if (!obj.isNull()) { args[1] = obj; replaced++; if (key === "UnityEngine.UI.Text::set_text") applyFont(args[0], t); else if (key.indexOf("TMPro.") === 0) applyTmp(t); }
        } catch (e) {}
      }
    });
  }

  // Call a managed method through the runtime (handles calling conventions and
  // exceptions). Returns the result pointer, or null if it threw.
  var EXC = null;
  function invoke(method, obj, argPtrs) {
    if (!EXC) EXC = Memory.alloc(Process.pointerSize);
    EXC.writePointer(ptr(0));
    var params = ptr(0);
    if (argPtrs && argPtrs.length) {
      params = Memory.alloc(Process.pointerSize * argPtrs.length);
      for (var i = 0; i < argPtrs.length; i++) params.add(i * Process.pointerSize).writePointer(argPtrs[i]);
    }
    var r = api.invoke(method, obj, params, EXC);
    return EXC.readPointer().isNull() ? r : null;
  }

  function hookEnable(key, addr, getM, setM) {
    Interceptor.attach(addr, {
      onEnter: function (args) { this.self = args[0]; },
      onLeave: function () {
        if (busy || !this.self || this.self.isNull()) return;
        try {
          var cur = invoke(getM, this.self, null);
          if (!cur || cur.isNull()) return;
          var t = handle(key, readManaged(cur));
          if (t === null) return;
          var obj = newManaged(t);
          if (obj.isNull()) return;
          busy = true;
          var okSet = false;
          try { okSet = invoke(setM, this.self, [obj]) !== null; if (okSet) replaced++; } finally { busy = false; }
          if (okSet && key === "UnityEngine.UI.Text::OnEnable") applyFont(this.self, t); else if (okSet && key.indexOf("TMPro.") === 0) applyTmp(t);
        } catch (e) { busy = false; }
      }
    });
  }

  // Returns { ready, added } — ready = runtime initialised and assemblies listed.
  function trySetup() {
    attempts++;
    var added = [];
    if (!api && !initApi()) { api = null; return { ready: false, added: added }; }
    try {
      var dom = api.domain();
      if (dom.isNull()) return { ready: false, added: added };
      if (api.attach) api.attach(dom);
      var imgs = rt === "il2cpp" ? imagesIl2cpp() : null;
      if (rt === "il2cpp" && !Object.keys(imgs).length) return { ready: false, added: added };
      TARGETS.forEach(function (t) {
        var key = t[1] + "." + t[2] + "::" + t[3];
        if (hooked[key]) return;
        var img = rt === "il2cpp" ? imgs[t[0]] : api.imageLoaded(Memory.allocUtf8String(t[0]));
        if (!img || img.isNull()) return;
        var cls = api.cls(img, Memory.allocUtf8String(t[1]), Memory.allocUtf8String(t[2]));
        if (cls.isNull()) return;
        var m = api.method(cls, Memory.allocUtf8String(t[3]), 1);
        if (m.isNull() || !stringParamOk(m)) return;
        var addr = rt === "il2cpp" ? m.readPointer() : api.compile(m);
        if (!addr || addr.isNull()) return;
        hookSetter(key, addr);
        hooked[key] = true; added.push(key);
      });
      if (api.invoke) ENABLE_TARGETS.forEach(function (t) {
        var key = t[1] + "." + t[2] + "::OnEnable";
        if (hooked[key]) return;
        var img = rt === "il2cpp" ? imgs[t[0]] : api.imageLoaded(Memory.allocUtf8String(t[0]));
        if (!img || img.isNull()) return;
        var comp = api.cls(img, Memory.allocUtf8String(t[1]), Memory.allocUtf8String(t[2]));
        var owner = api.cls(img, Memory.allocUtf8String(t[3]), Memory.allocUtf8String(t[4]));
        if (comp.isNull() || owner.isNull()) return;
        var en = api.method(comp, Memory.allocUtf8String("OnEnable"), 0);
        var getM = api.method(owner, Memory.allocUtf8String("get_text"), 0);
        var setM = api.method(owner, Memory.allocUtf8String("set_text"), 1);
        if (en.isNull() || getM.isNull() || setM.isNull() || !stringParamOk(setM)) return;
        var addr = rt === "il2cpp" ? en.readPointer() : api.compile(en);
        if (!addr || addr.isNull()) return;
        hookEnable(key, addr, getM, setM);
        hooked[key] = true; added.push(key);
      });
      if (FONT && api.invoke && !(createFontM && setFontM)) {
        var imgOf = function (n) { var i = rt === "il2cpp" ? imgs[n] : api.imageLoaded(Memory.allocUtf8String(n)); return i && !i.isNull() ? i : null; };
        if (!createFontM) ["UnityEngine.TextRenderingModule", "UnityEngine"].some(function (a) {
          var i = imgOf(a); if (!i) return false;
          var c = api.cls(i, Memory.allocUtf8String("UnityEngine"), Memory.allocUtf8String("Font"));
          if (c.isNull()) return false;
          var m = api.method(c, Memory.allocUtf8String("CreateDynamicFontFromOSFont"), 2);
          if (m.isNull() || !stringParamOk(m, 0) || !monoParamIsString(m, 0)) return false;   // skip the string[] overload
          createFontM = m; return true;
        });
        if (!setFontM) {   // param is a Font, so no stringParamOk gate here
          var ui = imgOf("UnityEngine.UI");
          var tc = ui ? api.cls(ui, Memory.allocUtf8String("UnityEngine.UI"), Memory.allocUtf8String("Text")) : null;
          var sf = tc && !tc.isNull() ? api.method(tc, Memory.allocUtf8String("set_font"), 1) : null;
          if (sf && !sf.isNull()) setFontM = sf;
        }
      }
      return { ready: rt === "il2cpp" || !api.imageLoaded(Memory.allocUtf8String("UnityEngine.CoreModule")).isNull() || Object.keys(hooked).length > 0, added: added };
    } catch (e) { info("setup error: " + e.message); return { ready: false, added: added }; }
  }

  // Poll: the runtime and UI assemblies load after the process starts (spawn mode),
  // and some (TextMeshPro, UI Toolkit) may load later. Report once, then report additions.
  var reported = false, MAX_ATTEMPTS = 120;
  function loop() {
    var r = trySetup();
    var names = Object.keys(hooked);
    if (!reported && ((r.ready && (names.length || attempts >= 10)) || attempts >= MAX_ATTEMPTS)) {
      reported = true;
      info((rt || "no Unity runtime found") + " " + MODE + " hook. setters: " + (names.join(", ") || "NONE") +
        (MODE === "inject" ? " | " + Object.keys(MAP).length + " entries, " + TPLS.length + " templates" : "") +
        (FONT ? " | font override " + FONT.name + (createFontM && setFontM ? " active" : " unavailable (Font API not found)") + (FONT.tmp ? " | TMP fallback on (lazy)" : " | TMP fallback off") : ""));
    } else if (reported && r.added.length) {
      info("also hooked: " + r.added.join(", "));
    }
    if (attempts === 1 && !r.ready) info("waiting for the Unity runtime / assemblies to load...");
    if (attempts < MAX_ATTEMPTS && names.length < 8) setTimeout(loop, r.ready ? 2000 : 1000);
  }
  loop();
})();
