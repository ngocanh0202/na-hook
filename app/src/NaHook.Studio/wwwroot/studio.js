// The native <dialog> keeps focus inside and closes with Esc.
window.studio = {
  showDialog: dialog => { if (!dialog.open) dialog.showModal(); },
  // Shortcuts of the "Bản dịch" page; null turns them off.
  keys: page => { studio.page = page; },
};

document.addEventListener("keydown", event => {
  if (!studio.page || event.isComposing) return;
  const ctrl = event.ctrlKey && !event.altKey && !event.shiftKey, alt = event.altKey && !event.ctrlKey && !event.shiftKey;
  if (ctrl && event.key.toLowerCase() === "f") {
    const search = document.getElementById("rows-search");
    if (search) { event.preventDefault(); search.focus(); search.select(); }
    return;
  }
  const action = ctrl && event.key.toLowerCase() === "s" ? "save" : ctrl && event.key === "Enter" ? "approve"
    : alt && event.key === "ArrowDown" ? "next" : alt && event.key === "ArrowUp" ? "previous" : null;
  if (!action) return;
  event.preventDefault();
  if (!event.repeat) studio.page.invokeMethodAsync("OnKey", action);
});
