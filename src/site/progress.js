"use strict";
// How much of the game is translated, in the groups players know (chapters, menus, maps).

/** Rows of only numbers, punctuation, tags or variables need no translation. */
const hasText = key => /\p{L}/u.test(key.replace(/<[^>]+>|\{[^}]*\}/g, ""));

/**
 * layout: { sections, place(path, locator) -> { section, name, desc } or null }. Groups without text are left out.
 * Section: unit names one item of a grid ("Chương"); stat: false keeps it out of the numbers under the cover.
 */
function summarize(rows, layout) {
  const total = { n: 0, d: 0 };
  const groups = new Map(layout.sections.map(section => [section.id, new Map((section.names || []).map(([name, desc]) => [name, { name, desc, n: 0, d: 0 }]))]));
  let unmatched = 0;
  for (const row of rows) {
    if (row.source_missing || !hasText(row.key)) continue;
    let where = layout.place(row.source_ref?.path || "", row.source_ref?.locator || "");
    if (!where) {
      unmatched++;
      where = { section: "khac", name: "Phần khác", desc: "" };
      if (!groups.has("khac")) groups.set("khac", new Map());
    }
    const items = groups.get(where.section);
    if (!items.has(where.name)) items.set(where.name, { name: where.name, desc: where.desc || "", n: 0, d: 0 });
    const item = items.get(where.name);
    item.n++; total.n++;
    if (row.value) { item.d++; total.d++; }
  }
  const known = new Map(layout.sections.map(section => [section.id, section]));
  const sections = [...groups].map(([id, map]) => {
    const { title = "Phần khác", desc = "", style = "rows", label, sort, unit, stat } = known.get(id) || {};
    const items = [...map.values()].filter(item => item.n);
    if (sort) items.sort(sort);
    return { id, title, desc, style, label: label || title.toLowerCase() + " đã dịch", ...(unit ? { unit } : {}), ...(stat === false ? { stat } : {}), items };
  }).filter(section => section.items.length);
  return { total, sections, unmatched };
}

module.exports = { summarize, hasText };
