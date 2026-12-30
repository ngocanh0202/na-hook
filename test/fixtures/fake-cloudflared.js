"use strict";
// Stands in for cloudflared: FAKE_TUNNEL = ok | fail | silent | drop.
const mode = process.env.FAKE_TUNNEL;
const url = process.argv[process.argv.indexOf("--url") + 1];
console.error("INF Requesting new quick Tunnel on trycloudflare.com... " + url);
if (mode === "fail") { console.error('ERR Post "https://api.trycloudflare.com/tunnel": no such host'); process.exit(1); }
if (mode !== "silent") {
  console.error("INF |  https://two-words-here.trycloudflare.com  |");
  setTimeout(() => console.error("INF Registered tunnel connection connIndex=0"), 50);
}
if (mode === "drop") setTimeout(() => process.exit(1), 300);
setInterval(() => {}, 1000);
