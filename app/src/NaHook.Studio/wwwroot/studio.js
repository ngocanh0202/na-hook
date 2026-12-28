// The native <dialog> keeps focus inside and closes with Esc.
window.studio = { showDialog: dialog => { if (!dialog.open) dialog.showModal(); } };
