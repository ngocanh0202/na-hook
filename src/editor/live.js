"use strict";
function createLive() {
  let request = 0;
  const history = [];
  return {
    history,
    capture(text) {
      const value = text.trim();
      if (!value || value === history[0]) return false;
      history.unshift(value);
      if (history.length > 50) history.pop();
      return true;
    },
    async latest(load) {
      const id = ++request;
      try {
        const data = await load();
        if (id === request) return data;
      } catch (error) {
        if (id === request) throw error;
      }
    },
    patch(item, edit, revision) {
      const ref = item.id ? { id: item.id } : { key: item.key };
      return { revision, entries: [{ ...ref, expected_value: item.value, ...edit }] };
    },
    check(result) {
      if (result.conflicts?.length) throw new Error("Mục đã thay đổi ở nơi khác. Bấm “Tải lại” để đối chiếu với bản nháp.");
      if (result.rejected?.length) throw new Error(result.rejected[0].errors.join(" · "));
      if (!result.applied) throw new Error("Mục dịch không còn tồn tại.");
    },
  };
}

if (typeof module !== "undefined") module.exports = { createLive };
else {
  const live = window.naLive = createLive();
  const panel = document.querySelector("#live");
  const history = document.querySelector("#live-history");
  const input = document.querySelector("#live-query");
  const form = document.querySelector("#live-search");
  panel.hidden = false;
  live.push = text => {
    if (!panel.open || !live.capture(text)) return;
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = live.history[0];
    button.addEventListener("click", () => {
      input.value = button.textContent;
      form.requestSubmit();
    });
    history.prepend(button);
    if (history.childElementCount > 50) history.lastElementChild.remove();
    document.querySelector("#live-count").textContent = live.history.length + " / 50";
  };
  panel.addEventListener("toggle", () => {
    if (!panel.open) panel.dispatchEvent(new Event("live-stop"));
  });
}
