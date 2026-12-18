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
      return { ...(this.hook ? { hook: true } : {}), revision, entries: [{ ...ref, expected_value: item.value, ...edit }] };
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
  const sources = document.querySelector("#live-sources[data-hook]");
  if (sources) {
    const button = document.createElement("button");
    const status = document.createElement("span");
    sources.append(button, status);
    let generation = 0, timer, after = 0;
    function stop(message = "") {
      generation++;
      clearTimeout(timer);
      live.hook = false;
      button.textContent = "Bật Hook";
      status.textContent = message;
    }
    async function poll(id) {
      try {
        const response = await fetch("/live/events", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Na-Hook-Token": document.querySelector('meta[name="na-hook-token"]').content },
          body: JSON.stringify({ after }),
        });
        if (!response.ok) throw Error();
        const data = await response.json();
        if (id !== generation) return;
        for (const event of data.events) {
          live.push(event.text);
          after = event.id;
        }
        timer = setTimeout(() => poll(id), 750);
      } catch {
        if (id === generation) stop(" Đã mất phiên Hook.");
      }
    }
    button.onclick = () => {
      if (live.hook) return stop();
      if (!window.confirm("Xác nhận đây là game offline và bạn muốn nạp lại bản dịch sau mỗi lần lưu?")) return;
      live.hook = true;
      button.textContent = "Tắt Hook";
      status.textContent = " Đang theo dõi · Tự nạp lại khi lưu";
      poll(++generation);
    };
    panel.addEventListener("live-stop", () => stop());
    window.addEventListener("pagehide", () => stop());
    stop();
  }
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
