// Kanlı Okey – yerel ağ sunucusu (bağımlılık yok, Node.js 14+)
// Kullanım:  node server.js [port]      (varsayılan 3000)
const http = require("http"), fs = require("fs"), path = require("path"), os = require("os"), crypto = require("crypto"), vm = require("vm");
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
function pub(r) { return { t: "room", code: r.code, host: r.host, game: !!(r.game && !r.game.dead), players: r.players.map(p => ({ id: p.id, name: p.name, av: p.av || "" })), max: MAXP }; }
function bcast(r, o, except) { r.players.forEach(p => { if (p !== except) send(p, o); }); }
function leave(c, quit) {
  const r = c.room; if (!r) return; c.room = null;
  r.players = r.players.filter(p => p !== c);
  // oyundaki koltuğu: çıktıysa kalıcı bot, bağlantısı koptuysa geri dönene kadar bot oynar
  if (r.game && !r.game.dead) {
    const s = gameSeat(r, c.id);
    if (s >= 0) { if (quit) r.game.toks[s] = null; gameCall(r, `onlSrvGone(${s},${!!quit})`); if (!r.game.toks.some(t => t)) endGame(r); }
  }
  if (!r.players.length) {
    if (r.game && !r.game.dead) { clearTimeout(r.kill); r.kill = setTimeout(() => { if (!r.players.length) { endGame(r); rooms.delete(r.code); } }, 5 * 60e3); return; }
    rooms.delete(r.code); return;
  }
  if (r.host === c.id) r.host = r.players[0].id;
  bcast(r, pub(r));
}
function drop(c) { clients.delete(c); leave(c, false); }

// ===== ONLINE OYUN MOTORU =====
// Kanli_Okey.html içindeki kural motoru her oyun için ayrı, ekransız bir ortamda çalışır.
// Oyunu sunucu yönetir: dağıtır, botları oynatır, sırayı oyunculara gönderir, gelen hamleleri kontrol eder.
let ENGINE = null;
function engineScript() {
  const st = fs.statSync(HTML);
  if (!ENGINE || ENGINE.mtime !== st.mtimeMs) {
    const h = fs.readFileSync(HTML, "utf8"), a = h.indexOf("<script>") + 8, b = h.lastIndexOf("</script>");
    ENGINE = { mtime: st.mtimeMs, script: new vm.Script(h.slice(a, b), { filename: "Kanli_Okey.html" }) };
  }
  return ENGINE.script;
}
function fakeEl() {
  const t = { innerHTML: "", textContent: "", innerText: "", value: "", id: "", className: "", dataset: {}, children: [], childNodes: [], parentNode: null,
    style: new Proxy({}, { get: (o, k) => (k === "setProperty" || k === "removeProperty") ? () => {} : (o[k] || ""), set: () => true }),
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    appendChild: x => x, insertBefore: x => x, removeChild: x => x, insertAdjacentHTML() {}, insertAdjacentElement() {}, remove() {},
    querySelector: () => fakeEl(), querySelectorAll: () => [], addEventListener() {}, removeEventListener() {}, setAttribute() {}, getAttribute: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0 }), focus() {}, blur() {}, click() {}, scrollIntoView() {},
    setPointerCapture() {}, releasePointerCapture() {}, closest: () => null, contains: () => false, cloneNode: () => fakeEl(),
    offsetWidth: 0, offsetHeight: 0, clientWidth: 0, clientHeight: 0, scrollTop: 0, scrollHeight: 0 };
  return new Proxy(t, { get: (o, k) => k in o ? o[k] : (["firstChild", "lastChild", "nextSibling", "previousSibling", "parentElement"].includes(k) ? fakeEl() : undefined), set: (o, k, v) => { o[k] = v; return true; } });
}
function newGame(r, seats, toks, mode, bet) {
  const g = { dead: false, toks };
  const T = (fn, ms) => setTimeout(() => { if (g.dead) return; try { fn(); } catch (e) { console.error("oyun hatası:", e && e.stack || e); } }, ms);
  const sb = {
    console, setTimeout: T, clearTimeout, setInterval: () => 0, clearInterval: () => {},
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, navigator: {}, location: { protocol: "file:", host: "", origin: "" },
    fetch: () => Promise.reject(new Error("yok")), matchMedia: () => ({ matches: true, addEventListener() {}, addListener() {} }),
    innerWidth: 1440, innerHeight: 720, addEventListener() {}, removeEventListener() {}, requestAnimationFrame: () => 0, getComputedStyle: () => ({}),
    document: { getElementById: id => ["hm", "fn", "ov", "lv", "rp", "prof", "sc", "det", "tu", "tst"].includes(id) ? null : fakeEl(), createElement: () => fakeEl(), querySelector: () => fakeEl(), querySelectorAll: () => [], body: fakeEl(), documentElement: fakeEl(), addEventListener() {}, hidden: false, execCommand() {} },
    Image: function () {},
    __out: (id, json) => { for (const c of clients) if (c.id === id) { if (!c.sock.destroyed) try { c.sock.write(frame(1, Buffer.from('{"t":"msg","from":"srv","data":' + json + "}"))); } catch (e) {} break; } }
  };
  sb.window = sb; sb.self = sb;
  vm.createContext(sb);
  engineScript().runInContext(sb, { timeout: 5000 });
  vm.runInContext(`render=function(){onlQ()};toast=function(){};snd=function(){};finishAnim=function(){onlSrvAfterEnd()};showEnd=function(){};closeOv=function(){};closeRep=function(){rep=null};closeDet=function(){};ezClear=function(){};showHome=function(){};structuredClone=function(x){return gDec(gEnc(x))};onlTo=function(id,data){__out(id,JSON.stringify(data))};`, sb);
  g.ctx = sb;
  sb.__seats = JSON.stringify(seats);
  vm.runInContext(`onlSrvStart(JSON.parse(__seats),${JSON.stringify(mode)},${+bet || 0})`, sb, { timeout: 5000 });
  return g;
}
function gameCall(r, code) { if (!r.game || r.game.dead) return; try { return vm.runInContext(code, r.game.ctx, { timeout: 3000 }); } catch (e) { console.error("oyun hatası:", e && e.stack || e); } }
function gameSeat(r, id) { const s = gameCall(r, `ONLG?ONLG.seats.findIndex(p=>p.id===${JSON.stringify(id)}&&!p.bot):-1`); return typeof s === "number" ? s : -1; }
function endGame(r) { if (!r.game) return; r.game.dead = true; r.game = null; if (r.players.length) bcast(r, pub(r)); }
function startGame(c, m) {
  const r = c.room; if (!r || r.host !== c.id || (r.game && !r.game.dead)) return;
  const mode = m.mode === "team" ? "team" : "solo", bet = [0, 100, 500, 1000].includes(+m.bet) ? +m.bet : 0;
  const ls = [c].concat(r.players.filter(x => x !== c)).slice(0, 4), hs = [];
  (mode === "team" ? [0, 2, 1, 3] : [0, 1, 2, 3]).forEach((seat, i) => { hs[seat] = ls[i]; }); // eşli: odaya 2. giren oda sahibinin eşi
  const bots = ["Hasan", "Ayşe", "Mehmet"], BAV = { Hasan: "🦊", "Ayşe": "👑", Mehmet: "🐯" }; let bi = 0;
  const seats = [0, 1, 2, 3].map(i => { const p = hs[i]; if (p) return { id: p.id, name: p.name, av: p.av || "🙂", bot: false }; const bn = bots[bi++]; return { id: null, name: bn + " 🤖", bn, av: BAV[bn], bot: true }; });
  const toks = [0, 1, 2, 3].map(i => hs[i] ? (hs[i].tok || "x" + hs[i].id) : null);
  try { r.game = newGame(r, seats, toks, mode, bet); } catch (e) { console.error("oyun başlatılamadı:", e && e.stack || e); r.game = null; return send(c, { t: "err", x: "Oyun başlatılamadı." }); }
  seats.forEach(s => { const p = s.id && r.players.find(x => x.id === s.id); if (p) send(p, { t: "msg", from: "srv", data: { k: "go", seats, mode, bet } }); });
  bcast(r, pub(r));
}


function handle(c, m) {
  switch (m.t) {
    case "hello": c.name = String(m.name || "Oyuncu").replace(/[\u0000-\u001f<>]/g, "").slice(0, 20) || "Oyuncu"; c.av = String(m.av || "").replace(/[\u0000-\u001f<>"'&]/g, "").slice(0, 8); c.tok = String(m.tok || "").replace(/[^a-z0-9]/gi, "").slice(0, 40); send(c, { t: "hi", id: c.id, name: c.name }); if (c.room) bcast(c.room, pub(c.room)); break;
    case "create": {
      leave(c, true); const code = newCode(); if (!code) return send(c, { t: "err", x: "Oda açılamadı, sonra tekrar dene." });
      const r = { code, host: c.id, players: [c] }; rooms.set(code, r); c.room = r; send(c, pub(r)); break;
    }
    case "join": {
      const code = String(m.code || "").toUpperCase().trim(), r = rooms.get(code);
      if (!r) return send(c, { t: "err", x: "Böyle bir oda yok." });
      if (r.players.includes(c)) return send(c, pub(r));
      // aynı oyuncunun kopmuş eski bağlantısı odada kaldıysa çıkar
      if (c.tok) r.players.filter(x => x !== c && x.tok === c.tok).forEach(x => { x.room = null; r.players = r.players.filter(y => y !== x); try { x.sock.destroy(); } catch (e) {} });
      if (r.players.length >= MAXP) return send(c, { t: "err", x: "Oda dolu." });
      leave(c, true); clearTimeout(r.kill); r.players.push(c); c.room = r;
      if (!r.players.some(p => p.id === r.host)) r.host = c.id;
      bcast(r, pub(r));
      // oyun sürüyorsa ve bu oyuncunun koltuğu varsa geri oturt
      if (r.game && !r.game.dead && c.tok) { const s = r.game.toks.indexOf(c.tok); if (s >= 0) gameCall(r, `onlSrvBack(${s},${JSON.stringify(c.id)})`); }
      break;
    }
    case "leave": leave(c, true); send(c, { t: "left" }); break;
    case "start": startGame(c, m); break;
    case "chat": if (c.room) bcast(c.room, { t: "chat", from: c.name, id: c.id, x: String(m.x || "").slice(0, 200) }); break;
    case "msg": // oyun mesajları: "to" varsa sadece o oyuncuya, yoksa odadaki herkese
      if (!c.room) break;
      if (m.to === "srv") { const r = c.room; if (r.game && !r.game.dead) { r.game.ctx.__in = JSON.stringify(m.data || null); gameCall(r, `onlMv(${JSON.stringify(c.id)},JSON.parse(__in))`); } break; }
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
