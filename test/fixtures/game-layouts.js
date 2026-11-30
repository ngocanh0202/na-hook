"use strict";

const fs = require("node:fs");
const path = require("node:path");

function write(root, relativePath, content) {
  const file = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

function checkImages(gameImage, decoyImage) {
  if (!Buffer.isBuffer(gameImage) || !Buffer.isBuffer(decoyImage)) {
    throw new TypeError("The game and decoy PE images must be buffers");
  }
}

function createUnrealLayout(root, { gameImage, decoyImage }) {
  checkImages(gameImage, decoyImage);
  return {
    root,
    executable: write(root, "Client/Binaries/Win64/Example-Win64-Shipping.exe", gameImage),
    launcher: write(root, "ExampleLauncher.exe", decoyImage),
    uninstaller: write(root, "uninst.exe", decoyImage),
    pak: write(root, "Client/Content/Paks/Example-Windows.pak", "fixture marker"),
  };
}

function createUnityLayout(root, {
  gameImage, decoyImage, backend = "IL2CPP", tolua = true, hybridCLR = true, cef = true,
}) {
  checkImages(gameImage, decoyImage);
  if (!["IL2CPP", "Mono", "unknown"].includes(backend)) {
    throw new RangeError(`Unsupported fixture backend: ${backend}`);
  }

  const data = "Example_Data";
  const executable = write(root, "Example.exe", gameImage);
  const crashHandler = write(root, "UnityCrashHandler64.exe", decoyImage);
  write(root, "UnityPlayer.dll", gameImage);
  if (backend === "IL2CPP") {
    write(root, "GameAssembly.dll", gameImage);
    write(root, `${data}/il2cpp_data/Metadata/global-metadata.dat`, "fixture marker");
  } else if (backend === "Mono") {
    write(root, `${data}/Managed/Assembly-CSharp.dll`, gameImage);
    write(root, "MonoBleedingEdge/EmbedRuntime/mono-2.0-bdwgc.dll", gameImage);
  }

  const assemblies = ["Assembly-CSharp.dll"];
  if (hybridCLR) assemblies.push("HybridCLR.Runtime.dll");
  if (tolua) {
    assemblies.push("ToLuaAttribute.dll");
    write(root, `${data}/StreamingAssets/Windows/luabytes/menu.dat`, "fixture marker");
  }
  const manifest = write(root, `${data}/ScriptingAssemblies.json`, JSON.stringify({ names: assemblies }));
  if (cef) write(root, `${data}/Plugins/zf_cef.dll`, gameImage);
  return { root, executable, crashHandler, manifest };
}

function writeDlcSources(root, version) {
  if (![1, 2].includes(version)) throw new RangeError(`Unsupported fixture version: ${version}`);
  const existing = "Content/Localization/base.json";
  const added = "Content/Localization/dlc.json";
  write(root, existing, JSON.stringify({
    start: "Start game",
    greeting: version === 1 ? "Hello, {0}!" : "Welcome, {0}!",
  }));
  if (version === 2) write(root, added, JSON.stringify({ travel: "Explore the new area" }));
  return { existing, added, changedSources: version === 2 ? [existing, added] : [existing] };
}

module.exports = { createUnrealLayout, createUnityLayout, writeDlcSources };
