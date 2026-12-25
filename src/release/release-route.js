"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { resolveWithin } = require("../core/project");
const { gameFingerprint, getVerifiedProxy } = require("./release");
const rpgmaker = require("../engines/rpgmaker");
const renpy = require("../engines/renpy");
const unreal = require("../engines/unreal");
const unity = require("../engines/unity");

function routeGuidance(project, { proxy, files = [] } = {}) {
  const config = resolveWithin(project.root, "release-policy.json");
  const policy = fs.existsSync(config) ? JSON.parse(fs.readFileSync(config, "utf8")) : {};
  const online = policy.online === true;
  const blockers = [];
  const builder = rpgmaker.detect(project.game_root) ? "rpgmaker"
    : renpy.detect(project.game_root) ? "renpy"
    : unreal.paksDir(project.game_root) ? "unreal"
    : unity.detect(project.game_root) ? "unity" : null;
  let fingerprint;
  try { fingerprint = gameFingerprint(project); }
  catch (error) { blockers.push(error.message); }

  let verified;
  if (proxy) {
    try { verified = getVerifiedProxy(project, proxy); }
    catch (error) { blockers.push(error.message); }
    if (online && (policy.proxy_allowed !== true || typeof policy.evidence !== "string" || !policy.evidence.trim())) {
      blockers.push("online DLL proxy requires documented permission for this game");
      verified = null;
    }
  }
  let route = null;
  if (online) {
    if (typeof policy.official_path === "string" && policy.official_path.trim()) route = "official-localization";
    else if (verified) route = "dll-proxy";
    else blockers.push("check the game's official localization or modding policy before deployment");
  } else if (files.length || builder && !(builder === "unity" && verified)) {   // Unity: a verified DLL proxy is a route of its own
    route = "file-patch";
  } else if (verified) {
    route = "dll-proxy";
  } else {
    blockers.push("no compatible file builder or staged patch; extracted text may require a verified runtime route");
  }
  return {
    route, builder, online, fingerprint, blockers, official_path: policy.official_path || null,
    policy_evidence: policy.evidence || null,
    proxy: verified ? { destination: verified.destination, sha256: verified.sha256, evidence: verified.evidence } : null,
  };
}

module.exports = { routeGuidance };
