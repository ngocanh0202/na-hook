"use strict";
// na-hook translation editor. Two backends, one UI:
//   live    : served by `na-hook translate edit` / MCP translation_editor (GET/PATCH /translations)
//   offline : a standalone review file (translation_review_export) with the entries embedded;
//             edits stay in this browser and are downloaded as a review result .json.
(function () {
  const pageSize = 30;
  const $ = selector => document.querySelector(selector);
  const list = $("#entries"), filter = $("#filter"), search = $("#search");
  const previous = $("#previous"), next = $("#next"), page = $("#page"), notice = $("#notice"), summary = $("#summary");
  const embedded = document.getElementById("na-hook-data");
  const backend = embedded ? offlineBackend(JSON.parse(embedded.textContent)) : liveBackend();
  const live = embedded ? null : window.naLive;
  let liveMode = false;
  const dirty = new Set();
  let batch = null;
  let selectedFilter = "all";
  let query = "";

  // ---- live backend: the local editor server -------------------------------------------
  function liveBackend() {
    const token = document.querySelector('meta[name="na-hook-token"]').content;
    for (const option of filter.querySelectorAll("option[data-offline]")) option.remove();
    async function fetchJson(route, options) {
      const result = await fetch(route, options);
      const data = await result.json();
      if (!result.ok) throw new Error(data.error || result.statusText);
      return data;
    }
    return {
      load({ offset, only, q, playing }) {
        const params = new URLSearchParams({ offset, limit: pageSize, only });
        if (q) params.set("q", q);
        return fetchJson((playing ? "/live/search?" : "/translations?") + params);
      },
      async save(item, edit) {
        const payload = live.patch(item, edit, batch.revision);
        const result = await fetchJson("/translations", {
          method: "PATCH", headers: { "Content-Type": "application/json", "X-Na-Hook-Token": token },
          body: JSON.stringify(payload),
        });
        live.check(result);
        batch.revision = result.revision;
        return result;
      },
    };
  }

  // ---- offline backend: entries embedded in this file ----------------------------------
  function offlineBackend(data) {
    document.title = data.title || document.title;
    $("#offline").hidden = false;
    const storeKey = "na-hook-review:" + (data.project_id || "file") + ":" + data.revision + ":" + data.exported_at;
    const read = key => { try { return localStorage.getItem(key); } catch (e) { return null; } };
    const write = (key, value) => { try { localStorage.setItem(key, value); } catch (e) { /* private mode: keep in memory */ } };
    let edits = {};
    try { edits = JSON.parse(read(storeKey) || "{}") || {}; } catch (e) { edits = {}; }
    const reviewer = $("#reviewer");
    reviewer.value = read("na-hook-reviewer") || "";
    reviewer.addEventListener("change", () => write("na-hook-reviewer", reviewer.value.trim()));
    const identity = item => item.id || "key:" + item.key;
    const items = data.items.map(item => ({ ...item, original_value: item.value, original_review: item.review || null }));
    for (const item of items) {
      const saved = edits[identity(item)];
      if (saved && "value" in saved) item.value = saved.value;
      if (saved && "review" in saved) item.review = saved.review;
    }
    const tagRe = new RegExp(data.tag_re, "g");
    const counts = text => (String(text).match(tagRe) || []).reduce((m, t) => (m[t] = (m[t] || 0) + 1, m), {});
    function tagError(key, value) {
      if (!value) return null;
      const a = counts(key), b = counts(value);
      for (const tag of new Set([...Object.keys(a), ...Object.keys(b)])) {
        if ((a[tag] || 0) !== (b[tag] || 0)) return "Thẻ " + tag + " xuất hiện " + (a[tag] || 0) + " lần ở nguyên văn nhưng " + (b[tag] || 0) + " lần ở bản dịch";
      }
      return null;
    }
    const state = item => item.review?.state || null;
    function matches(item, only) {
      switch (only) {
        case "untranslated": return !item.value && !item.source_missing;
        case "unreviewed": return Boolean(item.value) && !item.source_missing && !state(item);
        case "changes_requested": case "approved": return state(item) === only;
        case "needs_review": return item.status === "needs_review";
        case "flagged": return item.issues.length > 0 || item.status === "needs_review" || item.source_missing;
        case "edited": return Boolean(edits[identity(item)]);
        default: return true;
      }
    }
    function resultEntries() {
      return items.filter(item => edits[identity(item)]).map(item => {
        const saved = edits[identity(item)];
        const entry = { id: item.id, key: item.key, expected_value: item.original_value };
        if ("value" in saved) entry.value = saved.value;
        if ("review" in saved) entry.review = saved.review;
        return entry;
      });
    }
    const download = $("#download");
    const updateDownload = () => {
      const n = Object.keys(edits).length;
      download.textContent = "Tải file kết quả (" + n + " mục)";
      download.disabled = n === 0;
    };
    updateDownload();
    download.addEventListener("click", () => {
      const result = { format: "na-hook-review", version: 1, project_id: data.project_id, revision: data.revision,
        exported_at: data.exported_at, reviewed_at: new Date().toISOString(), reviewer: reviewer.value.trim() || null, entries: resultEntries() };
      const blob = new Blob([JSON.stringify(result, null, 2)], { type: "application/json" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = "na-hook-review-" + new Date().toISOString().slice(0, 10) + ".json";
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    });
    return {
      async load({ offset, only, q }) {
        const needle = (q || "").toLowerCase();
        const found = items.filter(item => matches(item, only) &&
          (!needle || item.key.toLowerCase().includes(needle) || item.value.toLowerCase().includes(needle)));
        const review = { approved: 0, pending: 0, changes_requested: 0 };
        for (const item of items) {
          if (!item.value || item.source_missing) continue;
          const s = state(item);
          if (s === "approved") review.approved++; else if (s === "changes_requested") review.changes_requested++; else review.pending++;
        }
        const slice = found.slice(offset, offset + pageSize);
        return { items: slice, total: items.length, untranslated: items.filter(item => !item.value).length, matched: found.length,
          offset, next_offset: offset + slice.length < found.length ? offset + slice.length : null, review, revision: data.revision };
      },
      async save(item, edit) {
        const value = edit.value !== undefined ? edit.value : item.value;
        const problem = edit.value !== undefined ? tagError(item.key, value) : null;
        if (problem) throw new Error(problem);
        if (edit.review?.state === "approved" && !value) throw new Error("Chưa có bản dịch để duyệt.");
        const changed = value !== item.value;
        item.value = value;
        if (edit.review !== undefined) item.review = edit.review;
        else if (changed) item.review = null;
        const entry = {};
        if (item.value !== item.original_value) entry.value = item.value;
        if (JSON.stringify(item.review || null) !== JSON.stringify(item.original_review)) entry.review = item.review || null;
        if (Object.keys(entry).length) edits[identity(item)] = entry;
        else delete edits[identity(item)];
        write(storeKey, JSON.stringify(edits));
        updateDownload();
        return { applied: 1, warnings: [] };
      },
    };
  }

  // ---- rendering ------------------------------------------------------------------------
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function sourceLabel(item) {
    if (item.source_ref) return item.source_ref.path + (item.source_ref.locator ? " · " + item.source_ref.locator : "");
    if (item.origin === "runtime") return "bắt lúc chạy game" + (item.source_fn ? " · " + item.source_fn : "");
    return item.source_fn || "";
  }

  function badge(item) {
    if (item.source_missing) return ["missing", "Nguồn không còn trong game"];
    if (item.status === "needs_review") return ["missing", "Nguồn đã đổi, cần dịch lại"];
    if (item.review?.state === "approved") return ["approved", "Đã duyệt" + (item.review.by ? " · " + item.review.by : "")];
    if (item.review?.state === "changes_requested") return ["changes_requested", "Cần sửa" + (item.review.by ? " · " + item.review.by : "")];
    if (!item.value) return ["", "Chưa dịch"];
    return ["", "Chờ duyệt"];
  }

  function entryView(item) {
    const entry = el("article", "entry");
    const source = el("div");
    source.append(el("p", "original", item.key));
    if (liveMode && item.id) source.append(el("p", "meta", item.id));
    const where = sourceLabel(item);
    if (where) source.append(el("p", "meta", where));
    if (item.tags?.length) source.append(el("p", "meta", "Giữ nguyên: " + item.tags.join("  ")));
    if (item.glossary?.length) source.append(el("p", "gloss", "Thuật ngữ: " + item.glossary.map(g => g.term + " → " + (g.translation || "?")).join(" · ")));
    if (item.hint) source.append(el("p", "hint", item.hint));
    if (item.previous_translation) source.append(el("p", "meta", "Bản dịch cũ: " + item.previous_translation));
    if (item.context && (item.context.prev || item.context.next)) {
      const details = el("details");
      details.append(el("summary", null, "Ngữ cảnh"));
      if (item.context.prev) details.append(el("p", null, "Trước: " + item.context.prev));
      if (item.context.next) details.append(el("p", null, "Sau: " + item.context.next));
      source.append(details);
    }

    const target = el("div");
    const input = el("textarea", "value");
    input.setAttribute("aria-label", "Bản dịch");
    input.defaultValue = item.value;
    input.value = item.value;
    input.disabled = Boolean(item.source_missing);
    const issues = el("ul", "issues");
    for (const message of item.issues || []) issues.append(el("li", null, message));
    target.append(input, issues);

    const actions = el("div", "actions");
    const [kind, label] = badge(item);
    const status = el("span", "badge " + kind, label);
    const save = el("button", "primary", "Lưu");
    const approve = el("button", null, "Duyệt");
    const reject = el("button", "danger", "Cần sửa");
    for (const button of [save, approve, reject]) button.type = "button";
    const note = el("textarea", "note");
    note.placeholder = "Ghi chú cho người dịch (bắt buộc khi bấm Cần sửa)";
    note.setAttribute("aria-label", "Ghi chú duyệt");
    note.maxLength = 2000;
    note.value = item.review?.note || "";
    const feedback = el("p", "row-status");
    feedback.setAttribute("aria-live", "polite");
    actions.append(status, save, approve, reject, note, feedback);
    entry.append(source, target, actions);

    const refreshButtons = () => {
      const editing = input.value !== item.value;
      save.disabled = !editing || item.source_missing;
      approve.disabled = item.source_missing || !input.value;
      reject.disabled = Boolean(item.source_missing);
      if (editing) dirty.add(item); else dirty.delete(item);
    };
    refreshButtons();
    input.addEventListener("input", refreshButtons);

    async function submit(review) {
      const edit = {};
      if (input.value !== item.value) edit.value = input.value;
      if (review !== undefined) edit.review = review;
      for (const control of [input, note, save, approve, reject]) control.disabled = true;
      feedback.className = "row-status";
      feedback.textContent = "Đang lưu…";
      try {
        const result = await backend.save(item, edit);
        if (edit.value !== undefined) {
          item.value = edit.value;
          if (review === undefined) item.review = null;
        }
        if (review !== undefined) item.review = review;
        dirty.delete(item);
        refreshSummary();
        const fresh = entryView(item);
        entry.replaceWith(fresh);
        fresh.querySelector(".row-status").textContent = result.warnings?.length ? result.warnings.join(" · ") : "Đã lưu";
        if (result.reloaded !== undefined) fresh.querySelector(".row-status").textContent += result.reloaded
          ? " · Đã nạp lại vào game." : " · Đã lưu trong project nhưng không nạp được vào game.";
        if (live && $("#live-game").textContent === "NIKKE") fresh.querySelector(".row-status").textContent += " · Thoát NIKKE và launcher rồi áp dụng lại bảng dịch.";
      } catch (error) {
        input.disabled = false;
        note.disabled = false;
        refreshButtons();
        feedback.className = "row-status error";
        feedback.textContent = error.message;
      }
    }
    save.addEventListener("click", () => submit(undefined));
    approve.addEventListener("click", () => submit({ state: "approved", ...(note.value.trim() ? { note: note.value.trim() } : {}) }));
    reject.addEventListener("click", () => {
      if (!note.value.trim()) {
        feedback.className = "row-status error";
        feedback.textContent = "Ghi rõ cần sửa gì vào ô ghi chú.";
        note.focus();
        return;
      }
      submit({ state: "changes_requested", note: note.value.trim() });
    });
    return entry;
  }

  function showSummary(data) {
    const review = data.review || {};
    summary.textContent = data.total + " mục · " + data.untranslated + " chưa dịch · " + (review.pending || 0) + " chờ duyệt · " +
      (review.approved || 0) + " đã duyệt · " + (review.changes_requested || 0) + " cần sửa";
  }

  /** Counts only: the visible page stays as it is (a saved row may no longer match the filter). */
  function refreshSummary() {
    backend.load({ offset: batch?.offset || 0, only: selectedFilter, q: query }).then(showSummary, () => {});
  }

  async function load(offset, desiredFilter = selectedFilter, desiredQuery = query, playing = liveMode, compare = false) {
    notice.textContent = "";
    notice.className = "";
    try {
      const read = () => backend.load({ offset, only: desiredFilter, q: desiredQuery, playing });
      const data = live ? await live.latest(read) : await read();
      if (!data || (playing && !$("#live").open)) return;
      if (!compare && dirty.size && !window.confirm("Bỏ các thay đổi chưa lưu và tải trang mới?")) {
        if (!liveMode) {
          filter.value = selectedFilter;
          search.value = query;
        }
        return;
      }
      if (compare && dirty.size) {
        const drafts = $("#drafts");
        for (const row of list.children) {
          const field = row.querySelector(".value");
          if (field.value !== field.defaultValue) {
            const key = row.querySelector(".original").textContent;
            drafts.append(el("p", null, "Bản nháp · " + key + "\n" + field.value));
          }
        }
        const clear = el("button", null, "Xóa bản nháp đã đối chiếu");
        clear.onclick = () => drafts.replaceChildren();
        drafts.append(clear);
      }
      liveMode = playing;
      if (live) {
        filter.disabled = search.disabled = playing;
        if (playing) notice.textContent = data.matched ? "Đang chơi · " + data.matched + " kết quả cho “" + desiredQuery + "”" : "Không khớp câu nào. Hãy sửa lời thoại rồi tìm lại.";
      }
      batch = data;
      dirty.clear();
      selectedFilter = desiredFilter;
      query = desiredQuery;
      list.replaceChildren(...data.items.map(entryView));
      showSummary(data);
      page.textContent = data.items.length ? (data.offset + 1) + "–" + (data.offset + data.items.length) + " / " + data.matched : "Không có mục phù hợp";
      previous.disabled = data.offset === 0;
      next.disabled = data.next_offset == null || data.next_offset >= data.matched;
    } catch (error) {
      filter.value = selectedFilter;
      search.value = query;
      notice.className = "error";
      notice.textContent = error.message;
    }
  }

  let searchTimer = null;
  filter.addEventListener("change", () => load(0, filter.value));
  search.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => load(0, selectedFilter, search.value.trim()), 300);
  });
  previous.addEventListener("click", () => load(Math.max(0, (batch?.offset || 0) - pageSize)));
  next.addEventListener("click", () => load(batch?.next_offset || pageSize));
  $("#refresh").addEventListener("click", () => load(batch?.offset || 0, selectedFilter, query, liveMode, Boolean(live)));
  if (live) {
    $("#live-search").addEventListener("submit", event => {
      event.preventDefault();
      clearTimeout(searchTimer);
      load(0, "all", $("#live-query").value.trim(), true);
    });
    const reset = () => {
      if (liveMode) load(0, filter.value, search.value.trim(), false, true);
    };
    $("#live-reset").addEventListener("click", () => load(0, filter.value, search.value.trim(), false));
    $("#live").addEventListener("live-stop", reset);
  }
  window.addEventListener("beforeunload", event => { if (dirty.size) { event.preventDefault(); event.returnValue = ""; } });
  load(0);
})();
