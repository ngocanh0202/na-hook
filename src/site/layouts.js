"use strict";
// Which group of the website each text belongs to, per kind of game. website.groups.json in the project replaces it.
const fs = require("node:fs");
const path = require("node:path");
const { resolveWithin } = require("../core/project");
const { gameEngine } = require("../app/projects");

const GROUPS = "website.groups.json";
const MAX_FILES = 40;
const base = file => file.split("/").pop().replace(/\.[^.]*$/, "");

const DATABASE = {
  Actors: ["nhan-vat", "Nhân vật"], Classes: ["nhan-vat", "Lớp nhân vật"], Skills: ["nhan-vat", "Kỹ năng"], States: ["nhan-vat", "Trạng thái"], Enemies: ["nhan-vat", "Kẻ địch"],
  Items: ["vat-pham", "Vật phẩm"], Weapons: ["vat-pham", "Vũ khí"], Armors: ["vat-pham", "Giáp"],
  System: ["menu", "Menu và thông báo"], CommonEvents: ["ban-do", "Sự kiện chung"], Troops: ["ban-do", "Lời thoại trong trận"],
};

function rpgmaker(rows) {
  const names = new Map();
  for (const row of rows) if (row.source_ref?.locator === "/displayName") names.set(row.source_ref.path, row.value || row.key);
  return {
    sections: [
      { id: "ban-do", title: "Bản đồ và cốt truyện", desc: "Lời thoại ở từng nơi trong game", label: "khu vực đã dịch" },
      { id: "menu", title: "Giao diện", desc: "Nút, menu và thông báo", label: "phần giao diện đã dịch" },
      { id: "nhan-vat", title: "Nhân vật và kỹ năng", desc: "Tên, mô tả, trạng thái", label: "phần nhân vật và kỹ năng đã dịch" },
      { id: "vat-pham", title: "Vật phẩm", desc: "Tên và công dụng", label: "phần vật phẩm đã dịch" },
    ],
    place(file) {
      const name = base(file), map = /^Map0*(\d+)$/.exec(name);
      if (map) return { section: "ban-do", name: names.get(file) || "Bản đồ " + map[1] };
      const known = Object.prototype.hasOwnProperty.call(DATABASE, name) && DATABASE[name];
      return known ? { section: known[0], name: known[1] } : null;
    },
  };
}

const renpy = {
  sections: [
    { id: "loi-thoai", title: "Cốt truyện", desc: "Lời thoại theo từng phần kịch bản", label: "phần kịch bản đã dịch" },
    { id: "giao-dien", title: "Giao diện", desc: "Nút, menu và thông báo", label: "phần giao diện đã dịch" },
  ],
  place: (file, locator) => /^ui@/.test(locator) ? { section: "giao-dien", name: "Nút và menu" } : { section: "loi-thoai", name: base(file).replace(/_/g, " ") || "Kịch bản" },
};

function byFile(rows) {
  const label = (file, locator) => file ? base(file) : locator.split(":")[0] || "Chữ trong game";
  const sizes = new Map();
  for (const row of rows) { const name = label(row.source_ref?.path || "", row.source_ref?.locator || ""); sizes.set(name, (sizes.get(name) || 0) + 1); }
  const kept = sizes.size <= MAX_FILES ? null : new Set([...sizes].sort((a, b) => b[1] - a[1]).slice(0, MAX_FILES - 1).map(([name]) => name));
  const small = "Các phần nhỏ khác";
  return {
    sections: [{ id: "van-ban", title: "Chữ trong game", desc: "Theo từng file của game", label: "phần đã dịch", sort: (a, b) => (a.name === small) - (b.name === small) || b.n - a.n }],
    place(file, locator) { const name = label(file, locator); return { section: "van-ban", name: !kept || kept.has(name) ? name : small }; },
  };
}

const glob = text => new RegExp("^" + text.split("*").map(part => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$", "s");

function custom(file) {
  const fail = why => { throw new Error(GROUPS + ": " + why); };
  let data;
  try { data = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")); } catch (error) { fail(error.message); }
  if (!Array.isArray(data?.sections) || !data.sections.length) fail("needs a sections array");
  const rules = [], ids = new Set();
  for (const section of data.sections) {
    if (!/^[a-z0-9-]{1,40}$/.test(section?.id || "") || section.id === "khac" || ids.has(section.id)) fail("each section needs its own id of a-z, 0-9 and '-' (not khac): " + section?.id);
    ids.add(section.id);
    if (typeof section.title !== "string" || !Array.isArray(section.items)) fail("section " + section.id + " needs a title and items");
    for (const item of section.items) {
      if (typeof item?.name !== "string" || !Array.isArray(item.match) || !item.match.length) fail("each item in " + section.id + " needs a name and match");
      for (const rule of item.match) {
        if (typeof rule?.source !== "string" && typeof rule?.locator !== "string") fail("each match of " + item.name + " needs source or locator");
        rules.push({ where: { section: section.id, name: item.name, desc: item.desc || "" }, source: rule.source && glob(rule.source), locator: rule.locator && glob(rule.locator) });
      }
    }
  }
  return {
    sections: data.sections.map(({ id, title, desc, style, label, items }) => ({ id, title, desc, style: style === "grid" ? "grid" : "rows", label, names: items.map(item => [item.name, item.desc || ""]) })),
    place: (source, locator) => rules.find(rule => (!rule.source || rule.source.test(source)) && (!rule.locator || rule.locator.test(locator)))?.where || null,
  };
}

function layoutFor(project, rows) {
  const file = resolveWithin(project.root, GROUPS);
  if (fs.existsSync(file)) return custom(file);
  const engine = gameEngine(project.game_root);
  if (engine === "nikke") return require("../games/nikke/nikke-site").layout();
  return engine === "rpgmaker" ? rpgmaker(rows) : engine === "renpy" ? renpy : byFile(rows);
}

module.exports = { layoutFor, GROUPS };
