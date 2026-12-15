// Kanlı Okey – yerel ağ sunucusu (bağımlılık yok, Node.js 14+)
// Kullanım:  node server.js [port]      (varsayılan 3000)
const http = require("http"), fs = require("fs"), path = require("path"), os = require("os"), crypto = require("crypto");
const PORT = +process.argv[2] || +process.env.PORT || 3000;
// Render gibi bulut servislerinde dışarıdan görünen adres (ör. https://kanli-okey.onrender.com)
const PUBLIC_URL = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || "").replace(/\/+$/, "");
const HTML = process.env.OKEY_HTML || path.join(__dirname, "Kanli_Okey.html");
const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAXP = 4, MAXMSG = 2 * 1024 * 1024; // online masada tüm oyun durumu tek mesajla gider
const rooms = new Map(), clients = new Set();
let nextId = 1;

const server = http.createServer((req, res) => {
  const u = req.url.split("?")[0];
  if (u === "/health") { res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }); return res.end(JSON.stringify({ ok: true, kanli: 1, rooms: rooms.size, clients: clients.size, urls: PUBLIC_URL ? [PUBLIC_URL] : lanIps().map(ip => "http://" + ip + ":" + PORT) })); }
  if (u === "/" || u === "/index.html" || u === "/Kanli_Okey.html") {
    fs.readFile(HTML, (e, d) => {
      if (e) { res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" }); return res.end("Kanli_Okey.html bulunamadı: " + HTML); }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }); res.end(d);
    });
    return;
  }
  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }); res.end("Bulunamadı");
});

server.on("upgrade", (req, sock) => {
  const key = req.headers["sec-websocket-key"];
  if (String(req.headers.upgrade || "").toLowerCase() !== "websocket" || !key) { sock.destroy(); return; }
  sock.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " +
    crypto.createHash("sha1").update(key + GUID).digest("base64") + "\r\n\r\n");
  const c = { sock, buf: Buffer.alloc(0), frag: [], id: "p" + nextId++, name: "Oyuncu", room: null, alive: true };
  clients.add(c);
  sock.on("data", d => { c.buf = Buffer.concat([c.buf, d]); try { parse(c); } catch (e) { sock.destroy(); } });
  sock.on("close", () => drop(c));
  sock.on("error", () => sock.destroy());
  send(c, { t: "welcome", id: c.id });
});

function frame(op, payload) {
  const n = payload.length; let h;
  if (n < 126) h = Buffer.from([0x80 | op, n]);
  else if (n < 65536) { h = Buffer.alloc(4); h[0] = 0x80 | op; h[1] = 126; h.writeUInt16BE(n, 2); }
  else { h = Buffer.alloc(10); h[0] = 0x80 | op; h[1] = 127; h.writeUInt32BE(0, 2); h.writeUInt32BE(n, 6); }
  return Buffer.concat([h, payload]);
}
function send(c, o) { if (c.sock.destroyed) return; try { c.sock.write(frame(1, Buffer.from(JSON.stringify(o)))); } catch (e) {} }

function parse(c) {
  for (;;) {
    const b = c.buf; if (b.length < 2) return;
    const fin = !!(b[0] & 0x80), op = b[0] & 15, masked = !!(b[1] & 0x80);
    let len = b[1] & 127, off = 2;
    if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
    else if (len === 127) { if (b.length < 10) return; if (b.readUInt32BE(2)) { c.sock.destroy(); return; } len = b.readUInt32BE(6); off = 10; }
    if (len > MAXMSG) { c.sock.destroy(); return; }
    if (!masked) { c.sock.destroy(); return; }
    if (b.length < off + 4 + len) return;
    const mask = b.slice(off, off + 4), data = Buffer.from(b.slice(off + 4, off + 4 + len));
    for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
    c.buf = b.slice(off + 4 + len);
    if (op === 8) { try { c.sock.write(frame(8, Buffer.alloc(0))); } catch (e) {} c.sock.end(); return; }
    if (op === 9) { try { c.sock.write(frame(10, data)); } catch (e) {} continue; }
    if (op === 10) { c.alive = true; continue; }
    if (op === 1 || op === 0) {
      c.frag.push(data);
      if (c.frag.reduce((a, x) => a + x.length, 0) > MAXMSG) { c.sock.destroy(); return; }
      if (fin) { const txt = Buffer.concat(c.frag).toString("utf8"); c.frag = []; let m; try { m = JSON.parse(txt); } catch (e) { continue; } if (m && typeof m === "object") handle(c, m); }
    }
  }
}

function lanIps() { const o = []; Object.values(os.networkInterfaces()).forEach(a => (a || []).forEach(i => { if (i.family === "IPv4" && !i.internal) o.push(i.address); })); return o; }
const L = "ABCDEFGHJKLMNPRSTUVYZ";
function newCode() { for (let k = 0; k < 200; k++) { let s = ""; for (let i = 0; i < 4; i++) s += L[Math.random() * L.length | 0]; if (!rooms.has(s)) return s; } return null; }
function pub(r) { return { t: "room", code: r.code, host: r.host, players: r.players.map(p => ({ id: p.id, name: p.name, av: p.av || "" })), max: MAXP }; }
function bcast(r, o, except) { r.players.forEach(p => { if (p !== except) send(p, o); }); }
function leave(c) {
  const r = c.room; if (!r) return; c.room = null;
  r.players = r.players.filter(p => p !== c);
  if (!r.players.length) { rooms.delete(r.code); return; }
  if (r.host === c.id) r.host = r.players[0].id;
  bcast(r, pub(r));
}
function drop(c) { clients.delete(c); leave(c); }

function handle(c, m) {
  switch (m.t) {
    case "hello": c.name = String(m.name || "Oyuncu").replace(/[\u0000-\u001f<>]/g, "").slice(0, 20) || "Oyuncu"; c.av = String(m.av || "").replace(/[\u0000-\u001f<>"'&]/g, "").slice(0, 8); send(c, { t: "hi", id: c.id, name: c.name }); if (c.room) bcast(c.room, pub(c.room)); break;
    case "create": {
      leave(c); const code = newCode(); if (!code) return send(c, { t: "err", x: "Oda açılamadı, sonra tekrar dene." });
      const r = { code, host: c.id, players: [c] }; rooms.set(code, r); c.room = r; send(c, pub(r)); break;
    }
    case "join": {
      const code = String(m.code || "").toUpperCase().trim(), r = rooms.get(code);
      if (!r) return send(c, { t: "err", x: "Böyle bir oda yok." });
      if (r.players.includes(c)) return send(c, pub(r));
      if (r.players.length >= MAXP) return send(c, { t: "err", x: "Oda dolu." });
      leave(c); r.players.push(c); c.room = r; bcast(r, pub(r)); break;
    }
    case "leave": leave(c); send(c, { t: "left" }); break;
    case "chat": if (c.room) bcast(c.room, { t: "chat", from: c.name, id: c.id, x: String(m.x || "").slice(0, 200) }); break;
    case "msg": // oyun mesajları: "to" varsa sadece o oyuncuya, yoksa odadaki herkese
      if (!c.room) break;
      if (m.to) { const p = c.room.players.find(x => x.id === m.to); if (p) send(p, { t: "msg", from: c.id, data: m.data }); }
      else bcast(c.room, { t: "msg", from: c.id, data: m.data }, c);
      break;
    case "ping": send(c, { t: "pong" }); break;
  }
}

setInterval(() => clients.forEach(c => { if (!c.alive) return c.sock.destroy(); c.alive = false; try { c.sock.write(frame(9, Buffer.alloc(0))); } catch (e) {} }), 25000);

server.listen(PORT, "0.0.0.0", () => {
  if (PUBLIC_URL) { console.log("\nKanlı Okey sunucusu çalışıyor: " + PUBLIC_URL + "\nUygulamada bağlanmak için: " + PUBLIC_URL.replace(/^http/, "ws") + "\n"); return; }
  console.log("\nKanlı Okey sunucusu çalışıyor. Aynı wifi'deki cihazlarda tarayıcıdan şu adreslerden birini aç:\n");
  const ips = [];
  Object.values(os.networkInterfaces()).forEach(a => (a || []).forEach(i => { if (i.family === "IPv4" && !i.internal) ips.push(i.address); }));
  (ips.length ? ips : ["localhost"]).forEach(ip => console.log("   http://" + ip + ":" + PORT));
  console.log("\nDurdurmak için Ctrl+C.\n");
});
