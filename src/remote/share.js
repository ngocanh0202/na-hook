"use strict";
// Share one project: the server, the way in (Wi-Fi, Cloudflare or an address of the user's own tunnel), and the code to hand out.

const net = require("node:net");
const os = require("node:os");
const { randomInt } = require("node:crypto");
const { encodeCode, originOf } = require("./code");
const { RemoteError } = require("./errors");
const { startShare } = require("./server");
const store = require("./store");

const MODES = ["wifi", "cloudflare", "address"];
const VIRTUAL = /vethernet|virtual|vmware|vbox|docker|wsl|hyper-v|loopback|^br-|^veth/i;

/** IPv4 addresses of this computer that others may reach; adapters of virtual machines come last. */
function lanAddresses(interfaces = os.networkInterfaces()) {
  const found = [];
  for (const [name, list] of Object.entries(interfaces)) {
    for (const item of list || []) {
      if ((item.family === "IPv4" || item.family === 4) && !item.internal && !item.address.startsWith("169.254.")) found.push({ address: item.address, last: VIRTUAL.test(name) });
    }
  }
  return found.sort((a, b) => a.last - b.last).map(item => item.address);
}

const canListen = port => new Promise(resolve => {
  const probe = net.createServer().once("error", () => resolve(false));
  probe.listen({ port, host: "0.0.0.0", exclusive: true }, () => probe.close(() => resolve(true)));
});

/** The project's own port, chosen once so that a firewall rule or a tunnel keeps working. Below the ports Windows hands out by itself. */
async function portOf(project) {
  const kept = store.shareOf(project).port;
  if (kept) return kept;
  for (let left = 30; left > 0; left--) {
    const port = 42000 + randomInt(7000);
    if (await canListen(port)) return store.updateShare(project, { port }).port;
  }
  throw new RemoteError("SHARE_PORT");
}

/** A new secret: whoever has the old code is cut off. A port that another program took is given up as well. */
async function renewCode(project) {
  const { port } = store.renewSecret(project);
  if (port && !await canListen(port)) store.updateShare(project, { port: 0 });
}

/** -> { mode, port, code, ended: Promise, close() }. ended settles when the tunnel stops by itself. */
async function shareProject(project, { mode, address, onClients, tunnel = {}, interfaces } = {}) {
  if (!MODES.includes(mode)) throw new Error("mode must be one of: " + MODES.join(", "));
  const outside = mode === "address" ? originOf(address) : null;
  if (mode === "address" && !outside) throw new RemoteError("SHARE_ADDRESS");
  const lan = mode === "wifi" ? lanAddresses(interfaces) : [];
  if (mode === "wifi" && !lan.length) throw new RemoteError("SHARE_NO_NETWORK");
  const kept = { ...store.shareOf(project), port: await portOf(project) };
  const server = await startShare(project, { secret: kept.secret, port: kept.port, host: mode === "wifi" ? "0.0.0.0" : "127.0.0.1", onClients });
  let way = null;
  try {
    store.updateShare(project, { mode, ...(outside ? { address: outside } : {}) });
    if (mode === "cloudflare") way = await require("./tunnel").startTunnel(server.port, tunnel);
  } catch (error) { await server.close(); throw error; }
  const addresses = way ? [way.address] : outside ? [outside] : lan.map(ip => "http://" + ip + ":" + server.port);
  return {
    mode, port: server.port, code: encodeCode({ id: kept.id, secret: kept.secret, addresses }),
    ended: way ? way.ended : new Promise(() => {}),
    close: async () => { await Promise.all([server.close(), way?.close()]); },
  };
}

module.exports = { MODES, lanAddresses, portOf, renewCode, shareProject };
