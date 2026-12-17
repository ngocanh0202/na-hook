"use strict";
// Native runtime project generator: nahook_launch.exe + nahook_rt.dll (MinHook).
// Play translated games WITHOUT Frida and WITHOUT adding any file to the game folder:
// the launcher starts the game suspended and loads the runtime DLL from the project
// folder (inside the na-hook work dir) into the process. See src/runtime/native/*.cpp.
const fs = require("fs");
const path = require("path");
const { TranslateModule } = require("../core/translate");
const { spawnSync } = require("node:child_process");
const { resolveWithin, withProjectLock, writeJsonAtomic } = require("../core/project");
const { readPeInfo } = require("../core/pe");
const { hashFile } = require("../release/release");

const NATIVE_DIR = path.join(__dirname, "native");
const MINHOOK_DIR = path.join(__dirname, "vendor", "minhook");
const TSV_NAME = "na-hook-translations.tsv";
const MH_C = ["src/buffer.c", "src/hook.c", "src/trampoline.c", "src/hde/hde32.c", "src/hde/hde64.c"];

function copyTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) copyTree(s, d); else fs.copyFileSync(s, d);
  }
}
const crlf = (s) => s.replace(/\r?\n/g, "\r\n");

function buildBat(bits) {
  const arch = bits === 32 ? "x86" : "x64";
  const gcc = bits === 32 ? "i686-w64-mingw32-gcc" : "x86_64-w64-mingw32-gcc";
  const gxx = bits === 32 ? "i686-w64-mingw32-g++" : "x86_64-w64-mingw32-g++";
  const mhc = MH_C.map((f) => "minhook\\" + f.replace(/\//g, "\\")).join(" ");
  const mho = MH_C.map((f) => path.basename(f, ".c") + ".o").join(" ");
  return `@echo off
setlocal
cd /d "%~dp0"
REM Builds nahook_rt.dll + nahook_launch.exe for a ${bits}-bit game (${arch}).
set "VSWHERE=%ProgramFiles(x86)%\\Microsoft Visual Studio\\Installer\\vswhere.exe"
if exist "%VSWHERE%" (
  for /f "usebackq delims=" %%i in (\`"%VSWHERE%" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath\`) do set "VSDIR=%%i"
)
if defined VSDIR (
  call "%VSDIR%\\VC\\Auxiliary\\Build\\vcvarsall.bat" ${arch} >nul || goto mingw
  cl /nologo /LD /O2 /EHsc /utf-8 /MT /Iminhook\\include nahook_rt.cpp ${mhc} /Fe:nahook_rt.dll || goto fail
  cl /nologo /O2 /EHsc /utf-8 /MT /DUNICODE /D_UNICODE nahook_launch.cpp /Fe:nahook_launch.exe || goto fail
  del /q *.obj *.exp *.lib 2>nul
  goto ok
)
:mingw
set "CC=" & set "CXX=" & set "M="
where ${gxx} >nul 2>nul && (set "CC=${gcc}" & set "CXX=${gxx}")
if not defined CXX where g++ >nul 2>nul && (set "CC=gcc" & set "CXX=g++"${bits === 32 ? ' & set "M=-m32"' : ""})
if not defined CXX (echo Neither MSVC nor MinGW-w64 found. Install Visual Studio "Desktop development with C++" or MinGW-w64.& goto fail)
%CC% %M% -O2 -c ${mhc} -Iminhook\\include || goto fail
%CXX% %M% -std=c++11 -O2 -shared -static -Iminhook\\include -o nahook_rt.dll nahook_rt.cpp ${mho} || goto fail
%CXX% %M% -std=c++11 -O2 -municode -static -o nahook_launch.exe nahook_launch.cpp || goto fail
del /q *.o 2>nul
:ok
echo Built nahook_rt.dll + nahook_launch.exe. Start the game with play.bat
exit /b 0
:fail
echo Build FAILED.
exit /b 1
`;
}

function playBat(gameExe) {
  return `@echo off
chcp 65001 >nul
REM Starts the game with na-hook translations (nothing is written to the game folder).
"%~dp0nahook_launch.exe" "${gameExe}" %*
if errorlevel 1 pause
`;
}

/**
 * Generate/refresh the native project.
 * o: { outDir, gameExe, bits, translationFile?, strings? (rows to export instead of reading the file), unreal?: {paksDir, pak}, hooks? }
 * Returns { outDir, files, translations, needsBuild }.
 */
function generate(o) {
  if (!o || !o.outDir || !o.gameExe) throw new Error("outDir and gameExe are required");
  const out = path.resolve(o.outDir);
  fs.mkdirSync(out, { recursive: true });
  const files = [];
  const put = (name, content) => { fs.writeFileSync(path.join(out, name), content, "utf8"); files.push(name); };
  // sources (refreshed every time; built binaries are kept)
  for (const f of ["nahook_rt.cpp", "nahook_launch.cpp", "template_match.inc", "ui_translation_lookup.inc"]) { fs.copyFileSync(path.join(NATIVE_DIR, f), path.join(out, f)); files.push(f); }
  copyTree(MINHOOK_DIR, path.join(out, "minhook")); files.push("minhook/");
  put("build.bat", crlf(buildBat(o.bits)));
  put("play.bat", crlf(playBat(o.gameExe)));
  const cfg = ["# na-hook runtime config (read by nahook_rt.dll)", "log=1", "hooks=" + (o.hooks || "unity,lua,unreal")];
  if (o.unreal && o.unreal.paksDir && o.unreal.pak) cfg.push("unreal_paks_dir=" + o.unreal.paksDir, "unreal_pak=" + path.resolve(o.unreal.pak));
  put("nahook.cfg", crlf(cfg.join("\n") + "\n"));
  let translations = null;
  if (o.translationFile || Array.isArray(o.strings)) {
    const t = new TranslateModule();
    const rows = Array.isArray(o.strings) ? o.strings : t.readFile(o.translationFile).strings.filter(row => !row.source_missing);
    translations = t.exportProxyTSV(rows, path.join(out, TSV_NAME));
    files.push(TSV_NAME);
  }
  put("README.txt", crlf(`na-hook native runtime (${o.bits || "?"}-bit) for ${o.gameExe}

1. build.bat   -> nahook_rt.dll + nahook_launch.exe (Visual Studio C++ or MinGW-w64)
2. play.bat    -> starts the game with translations
Nothing is copied into the game folder: the launcher loads nahook_rt.dll from THIS folder
into the game process. Logs: nahook.log. Strings without translation: untranslated.txt
(import with: na-hook /export translations.json --from untranslated.txt).
Translations update: re-run native_build (or /native) after editing translations.json.
Unity (IL2CPP/Mono) UI text, Lua (lua_tolstring) and Unreal patch paks (virtual mount).
Games with anti-cheat may detect the injected DLL and ban the account.
`));
  const needsBuild = !fs.existsSync(path.join(out, "nahook_rt.dll")) || !fs.existsSync(path.join(out, "nahook_launch.exe"));
  return { outDir: out, files, translations, needsBuild };
}

/** Environment with MSVC (cl.exe) for the given architecture, or null when Visual Studio C++ is missing. */
function msvcEnv(bits) {
  if (spawnSync("cl.exe", ["/?"], { stdio: "ignore", windowsHide: true }).status === 0) return process.env;
  const vswhere = path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Microsoft Visual Studio", "Installer", "vswhere.exe");
  if (!fs.existsSync(vswhere)) return null;
  const found = spawnSync(vswhere, ["-latest", "-products", "*", "-requires", "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath"],
    { encoding: "utf8", windowsHide: true });
  const install = (found.stdout || "").trim().split(/\r?\n/)[0];
  const vcvars = install && path.join(install, "VC", "Auxiliary", "Build", "vcvarsall.bat");
  if (!vcvars || !fs.existsSync(vcvars)) return null;
  const cmd = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "cmd.exe");
  const dump = spawnSync(cmd, ["/d", "/s", "/c", `"call "${vcvars}" ${bits === 32 ? "x86" : "x64"} >nul && set"`],
    { encoding: "utf8", windowsHide: true, windowsVerbatimArguments: true, maxBuffer: 16 * 1024 * 1024 });
  if (dump.error) throw new Error("could not start Windows Command Processor for MSVC: " + dump.error.message);
  if (dump.status !== 0) throw new Error("vcvarsall.bat failed to initialize MSVC: " + (dump.stderr.trim() || "exit code " + dump.status));
  const env = {};
  for (const line of dump.stdout.split(/\r?\n/)) {
    const eq = line.indexOf("=");
    if (eq > 0) env[line.slice(0, eq)] = line.slice(eq + 1);
  }
  return env;
}

function buildProxy(project, recipeFile) {
  if (process.platform !== "win32") throw new Error("adapter compilation requires Windows");
  const recipePath = resolveWithin(project.root, recipeFile);
  const recipe = JSON.parse(fs.readFileSync(recipePath, "utf8"));
  const { source, output, runtime, bits } = recipe;
  const extra = recipe.extra_sources || [], include = recipe.include || [];
  if (![32, 64].includes(bits) || !["managed", "native"].includes(runtime)) throw new Error("recipe requires runtime (managed or native) and bits (32 or 64)");
  if ([source, output, ...extra, ...include].some(value => typeof value !== "string" || path.isAbsolute(value))) throw new Error("recipe source, output, extra_sources and include must be project-relative paths");
  const input = resolveWithin(project.root, source);
  const file = resolveWithin(project.root, output);
  if (path.extname(file).toLowerCase() !== ".dll" || !fs.statSync(input).isFile()) throw new Error("recipe requires an adapter source file and DLL output");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const stage = fs.mkdtempSync(path.join(path.dirname(file), ".adapter-build-"));
  const compiled = path.join(stage, path.basename(file));
  try {
    let compiler, args, env = process.env;
    if (runtime === "managed") {
      if (path.extname(input).toLowerCase() !== ".cs") throw new Error("managed adapter source must be a .cs file");
      const directory = process.arch === "x64" || process.arch === "arm64" ? "Framework64" : "Framework";
      compiler = path.join(process.env.SystemRoot || "C:\\Windows", "Microsoft.NET", directory, "v4.0.30319", "csc.exe");
      if (!fs.existsSync(compiler)) throw new Error("Windows .NET Framework compiler csc.exe was not found");
      args = ["/nologo", "/target:library", `/platform:${bits === 32 ? "x86" : "x64"}`, `/out:${compiled}`, input,
        ...extra.map(item => resolveWithin(project.root, item))];
    } else {
      if (path.extname(input).toLowerCase() !== ".cpp") throw new Error("native adapter source must be a .cpp file");
      compiler = "cl.exe";
      env = msvcEnv(bits);
      if (!env) throw new Error("Visual Studio C++ (Desktop development with C++) is required to build a native adapter; install it or open the matching x86/x64 Developer Command Prompt");
      args = ["/nologo", "/LD", "/O2", "/EHsc", "/utf-8", "/MT", ...include.map(dir => "/I" + resolveWithin(project.root, dir)),
        `/Fe:${compiled}`, input, ...extra.map(item => resolveWithin(project.root, item))];
    }
    const result = spawnSync(compiler, args, { cwd: stage, encoding: "utf8", windowsHide: true, timeout: 300000, env });
    if (result.error?.code === "ENOENT" && runtime === "native") throw new Error("open the matching x86 or x64 MSVC Developer Command Prompt before building the native adapter");
    if (result.status !== 0) throw new Error(`adapter build failed: ${result.error?.message || (result.stdout + result.stderr).trim()}`);
    if (readPeInfo(compiled).bits !== bits) throw new Error(`compiler produced the wrong PE architecture for the ${bits}-bit recipe`);
    const report = resolveWithin(project.root, file + ".build.json");
    const sha256 = hashFile(compiled);
    withProjectLock(project.root, () => {
      fs.renameSync(compiled, file);
      writeJsonAtomic(report, { schema_version: 1, sha256, bits, runtime, recipe: path.relative(project.root, recipePath) });
    });
    return { file, bits, runtime, sha256, report };
  } finally {
    const parent = fs.realpathSync(path.dirname(file));
    if (path.dirname(fs.realpathSync(stage)) === parent && path.basename(stage).startsWith(".adapter-build-")) {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  }
}

module.exports = { generate, buildProxy, msvcEnv, TSV_NAME, NATIVE_DIR, MINHOOK_DIR };
