"use strict";

const pageSize = 30;
const token = document.querySelector('meta[name="na-hook-token"]').content;
const list = document.querySelector("#entries");
const filter = document.querySelector("#filter");
const previous = document.querySelector("#previous");
const next = document.querySelector("#next");
const page = document.querySelector("#page");
const notice = document.querySelector("#notice");
const summary = document.querySelector("#summary");
const dirty = new Set();
let batch = null;
let selectedFilter = "all";

async function fetchJson(route, options) {
  const result = await fetch(route, options);
  const data = await result.json();
  if (!result.ok) throw new Error(data.error || result.statusText);
  return data;
}

function entryView(item) {
  const entry = document.createElement("article");
  entry.className = "entry";
  const source = document.createElement("div");
  const original = document.createElement("p");
  original.className = "original";
  original.textContent = item.key;
  source.append(original);
  if (item.tags?.length) {
    const tags = document.createElement("p");
    tags.className = "tags";
    tags.textContent = item.tags.join(" · ");
    source.append(tags);
  }
  const input = document.createElement("textarea");
  input.setAttribute("aria-label", "Bản dịch cho mục " + (item.index + 1));
  input.value = item.value;
  let saved = item.value;
  const actions = document.createElement("div");
  const save = document.createElement("button");
  save.className = "save";
  save.type = "button";
  save.textContent = "Lưu";
  save.disabled = true;
  const feedback = document.createElement("p");
  feedback.className = "row-status";
  feedback.setAttribute("aria-live", "polite");
  if (item.status === "needs_review") feedback.textContent = "Cần xem lại";
  input.addEventListener("input", () => {
    save.disabled = input.value === saved;
    if (save.disabled) dirty.delete(input);
    else dirty.add(input);
  });
  save.addEventListener("click", async () => {
    save.disabled = true;
    input.readOnly = true;
    feedback.className = "row-status";
    try {
      const edit = { value: input.value, expected_value: saved, expected_source_text_hash: item.source_text_hash };
      if (item.id) edit.id = item.id;
      else edit.key = item.key;
      const result = await fetchJson("/translations", {
        method: "PATCH", headers: { "Content-Type": "application/json", "X-Na-Hook-Token": token },
        body: JSON.stringify({ revision: batch.revision, entries: [edit] }),
      });
      if (result.conflicts?.length) throw new Error("Mục đã thay đổi. Tải lại dữ liệu trước khi lưu.");
      if (result.rejected?.length) throw new Error(result.rejected[0].errors.join(" · "));
      if (!result.applied) throw new Error("Mục dịch không còn tồn tại.");
      saved = input.value;
      dirty.delete(input);
      feedback.textContent = result.warnings?.length ? result.warnings.join(" · ") : "Đã lưu";
    } catch (error) {
      feedback.className = "row-status error";
      feedback.textContent = error.message;
    } finally {
      input.readOnly = false;
      save.disabled = input.value === saved;
    }
  });
  actions.append(save, feedback);
  entry.append(source, input, actions);
  return entry;
}

async function load(offset, desiredFilter = selectedFilter) {
  if (dirty.size && !window.confirm("Bỏ các thay đổi chưa lưu và tải trang mới?")) {
    filter.value = selectedFilter;
    return;
  }
  notice.textContent = "";
  try {
    const params = new URLSearchParams({ offset, limit: pageSize, only: desiredFilter });
    const data = await fetchJson("/translations?" + params);
    batch = data;
    dirty.clear();
    selectedFilter = desiredFilter;
    list.replaceChildren(...data.items.map(entryView));
    summary.textContent = data.total + " mục · " + data.untranslated + " chưa dịch";
    page.textContent = data.items.length ? (data.offset + 1) + "–" + (data.offset + data.items.length) + " / " + data.matched : "Không có mục phù hợp";
    previous.disabled = data.offset === 0;
    next.disabled = data.next_offset >= data.matched;
  } catch (error) {
    filter.value = selectedFilter;
    notice.className = "error";
    notice.textContent = error.message;
  }
}

filter.addEventListener("change", () => load(0, filter.value));
previous.addEventListener("click", () => load(Math.max(0, (batch?.offset || 0) - pageSize)));
next.addEventListener("click", () => load(batch?.next_offset || pageSize));
document.querySelector("#refresh").addEventListener("click", () => load(batch?.offset || 0));
load(0);
