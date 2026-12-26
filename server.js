// Kanlı Okey – oyun sunucusu (bağımlılık yok, Node.js 18+)
// Kullanım:  node server.js [port]      (varsayılan 3000)
// İnternette (Render) ve yerel ağda (bilgisayarda) aynı dosya çalışır.
// Salonlar, masalar ve özel odalar burada; oyunun kendisini Kanli_Okey.html içindeki kural motoru yönetir.
const http = require("http"), fs = require("fs"), path = require("path"), os = require("os"), crypto = require("crypto"), vm = require("vm");
const PORT = +process.argv[2] || +process.env.PORT || 3000;
const PUBLIC_URL = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || "").replace(/\/+$/, "");
const HTML = process.env.OKEY_HTML || path.join(__dirname, "Kanli_Okey.html");
const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAXMSG = 2 * 1024 * 1024;
const clients = new Set();
let nextId = 1;

// ===== SALONLAR =====
// min/max: salona girebilmek için gereken çip aralığı (max null = üst sınır yok); bets: masa bahis seçenekleri
const SALONS = [
  // min/max: salonda oynanabilecek bahis aralığı (çip limiti değil); bets: masada seçilebilen bahisler
  { id: "bavul", name: "Bavullar", min: 0, max: 5000, bets: [100, 500, 1000, 2500, 5000] },
  { id: "amator", name: "Amatörler", min: 2000, max: 25000, bets: [2000, 5000, 10000, 25000] },
  { id: "usta", name: "Ustalar", min: 10000, max: 100000, bets: [10000, 25000, 50000, 100000] },
  { id: "uzman", name: "Uzmanlar", min: 50000, max: 500000, bets: [50000, 100000, 250000, 500000] },
  { id: "pro", name: "Profesyoneller", min: 250000, max: null, bets: [250000, 500000, 1000000, 2500000] },
  { id: "yerel", name: "Yerel masa", min: 0, max: null, bets: [0, 100, 500, 1000], local: true }
];
const PRIV_BETS = [0, 100, 500, 1000, 5000];
const live = new Map(); // salon id -> { tables: Map, viewers: Set }
function L_(id) { if (!live.has(id)) live.set(id, { tables: new Map(), viewers: new Set() }); return live.get(id); }
setTimeout(() => SALONS.forEach(s => ensureOpen(s.id)), 0);

// ===== ÖZEL ODALAR (kalıcı) =====
// GITHUB_TOKEN tanımlıysa depo içindeki "veri" dalına ozel-odalar.json olarak yazılır; yoksa yanındaki dosyaya.
let PRIV = {}; // id -> { id, name, owner, ownerName, helpers:{tok:name}, members:{tok:name}, req:{tok:{name,t}}, created }
const GH = { token: process.env.GITHUB_TOKEN || "", repo: process.env.GITHUB_REPO || "tugrabildircin/kanli-okey-sunucu", branch: process.env.GITHUB_BRANCH || "veri", file: "ozel-odalar.json", sha: null };
const LOCALFILE = path.join(__dirname, "ozel-odalar.json");
async function gh(method, p, body) {
  const r = await fetch((process.env.GITHUB_API || "https://api.github.com") + "/repos/" + GH.repo + p, { method, headers: { Authorization: "Bearer " + GH.token, Accept: "application/vnd.github+json", "User-Agent": "kanli-okey-sunucu", "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({})); return { ok: r.ok, status: r.status, j };
}
async function loadPriv() {
  try {
    if (GH.token) {
      const r = await gh("GET", `/contents/${GH.file}?ref=${GH.branch}`);
      if (r.ok) { GH.sha = r.j.sha; PRIV = JSON.parse(Buffer.from(r.j.content, "base64").toString("utf8")) || {}; console.log("Özel odalar GitHub'dan yüklendi:", Object.keys(PRIV).length); return; }
      console.log("GitHub'da özel oda kaydı yok (" + r.status + "), yeni oluşturulacak.");
    } else if (fs.existsSync(LOCALFILE)) { PRIV = JSON.parse(fs.readFileSync(LOCALFILE, "utf8")) || {}; console.log("Özel odalar dosyadan yüklendi:", Object.keys(PRIV).length); }
  } catch (e) { console.error("Özel odalar yüklenemedi:", e.message); }
}
let saveT = null;
function savePriv() { clearTimeout(saveT); saveT = setTimeout(doSave, 3000); }
async function doSave() {
  const txt = JSON.stringify(PRIV);
  if (!GH.token) { try { fs.writeFileSync(LOCALFILE, txt); } catch (e) {} return; }
  try {
    let r = await gh("PUT", `/contents/${GH.file}`, { message: "Özel odalar güncellendi", content: Buffer.from(txt).toString("base64"), branch: GH.branch, sha: GH.sha || undefined });
    if (r.status === 404 || r.status === 422) { // dal yoksa main'den oluştur, sonra tekrar dene
      const m = await gh("GET", "/git/ref/heads/main");
      if (m.ok) await gh("POST", "/git/refs", { ref: "refs/heads/" + GH.branch, sha: m.j.object.sha });
      const f = await gh("GET", `/contents/${GH.file}?ref=${GH.branch}`); GH.sha = f.ok ? f.j.sha : null;
      r = await gh("PUT", `/contents/${GH.file}`, { message: "Özel odalar güncellendi", content: Buffer.from(txt).toString("base64"), branch: GH.branch, sha: GH.sha || undefined });
    }
    if (r.status === 409) { const f = await gh("GET", `/contents/${GH.file}?ref=${GH.branch}`); GH.sha = f.ok ? f.j.sha : null; return savePriv(); }
    if (r.ok) GH.sha = r.j.content && r.j.content.sha; else console.error("Özel odalar kaydedilemedi:", r.status, r.j && r.j.message);
  } catch (e) { console.error("Özel odalar kaydedilemedi:", e.message); }
}
function role(p, tok) { if (!p || !tok) return "none"; if (p.owner === tok) return "owner"; if (p.helpers[tok]) return "helper"; if (p.members[tok]) return "member"; if (p.req[tok]) return "pending"; return "none"; }
function salonInfo(id) { const s = SALONS.find(x => x.id === id); if (s) return { ...s, priv: false }; const p = PRIV[id]; return p ? { id, name: p.name, min: 0, max: null, bets: PRIV_BETS, priv: true } : null; }

const server = http.createServer((req, res) => {
  const u = req.url.split("?")[0];
  if (u === "/health") { res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }); return res.end(JSON.stringify({ ok: true, kanli: 2, clients: clients.size, priv: Object.keys(PRIV).length, store: GH.token ? "github" : "dosya", urls: PUBLIC_URL ? [PUBLIC_URL] : lanIps().map(ip => "http://" + ip + ":" + PORT) })); }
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
  const c = { sock, buf: Buffer.alloc(0), frag: [], id: "p" + nextId++, name: "Oyuncu", av: "🙂", tok: "", chips: 0, salon: null, table: null, alive: true };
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
    if (op === 2 && fin) { voiceIn(c, data); continue; }
    if (op === 1 || op === 0) {
      c.frag.push(data);
      if (c.frag.reduce((a, x) => a + x.length, 0) > MAXMSG) { c.sock.destroy(); return; }
      if (fin) { const txt = Buffer.concat(c.frag).toString("utf8"); c.frag = []; let m; try { m = JSON.parse(txt); } catch (e) { continue; } if (m && typeof m === "object") handle(c, m); }
    }
  }
}

// ---- sesli sohbet: masadaki bir oyuncudan gelen ses çerçevesini (12 kHz mu-law) aynı masadaki diğer oyunculara iletir ----
function voiceIn(c, data) {
  if (!data.length || data.length > 2000) return;
  const t = tableOf(c); if (!t || !t.opt || !t.opt.voice) return;
  const i = seatOf(t, c); if (i < 0) return;
  const now = Date.now(); c.vb = Math.min(24000, (c.vb == null ? 24000 : c.vb) + (now - (c.vt || now)) * 16); c.vt = now; // ~16 KB/sn sınır
  if (c.vb < data.length) return; c.vb -= data.length;
  const out = frame(2, Buffer.concat([Buffer.from([i]), data]));
  t.seats.forEach((x, j) => { if (j === i || !x || !x.id) return; const p = [...clients].find(k => k.id === x.id); if (p && !p.sock.destroyed) { try { p.sock.write(out); } catch (e) {} } });
}
function lanIps() { const o = []; Object.values(os.networkInterfaces()).forEach(a => (a || []).forEach(i => { if (i.family === "IPv4" && !i.internal) o.push(i.address); })); return o; }
function rid(n) { const A = "ABCDEFGHJKLMNPRSTUVYZ23456789"; let s = ""; for (let i = 0; i < n; i++) s += A[Math.random() * A.length | 0]; return s; }
const clean = (x, n) => String(x || "").replace(/[\u0000-\u001f<>"'&\\]/g, "").trim().slice(0, n);
function byTok(tok) { for (const c of clients) if (c.tok && c.tok === tok) return c; return null; }
function info(c, x) { send(c, { t: "info", x }); }
function err(c, x) { send(c, { t: "err", x }); }

// ===== LOBİ / SALON GÖRÜNÜMLERİ =====
function lobbyFor(c) {
  const salons = SALONS.map(s => { const l = L_(s.id); let pl = 0; l.tables.forEach(t => t.seats.forEach(x => { if (x && !x.bot) pl++; })); return { ...s, tables: l.tables.size, players: pl, watch: [...l.viewers].filter(c => !c.table).length }; });
  const priv = Object.values(PRIV).map(p => { const l = L_(p.id); return { id: p.id, name: p.name, owner: p.ownerName, members: Object.keys(p.members).length + Object.keys(p.helpers).length + 1, role: role(p, c.tok), tables: l.tables.size, req: (role(p, c.tok) === "owner" || role(p, c.tok) === "helper") ? Object.keys(p.req).length : 0 }; })
    .sort((a, b) => (b.role !== "none") - (a.role !== "none") || a.name.localeCompare(b.name, "tr"));
  return { t: "lobby", salons, priv };
}
let lobT = null;
function lobbyAll() { if (lobT) return; lobT = setTimeout(() => { lobT = null; clients.forEach(c => { if (c.hello && !c.table) send(c, lobbyFor(c)); }); }, 300); }
function tablePub(t) { return { id: t.id, owner: t.owner, mode: t.mode, bet: t.bet, r1: t.opt ? t.opt.r1 : true, assist: !!(t.opt && t.opt.assist), hands: (t.opt && t.opt.hands) || 9, voice: !!(t.opt && t.opt.voice), openMic: !!(t.opt && t.opt.voice && t.opt.openMic), iki: !!(t.opt && t.opt.iki), tek: !!(t.opt && t.opt.tek), gs: !!(t.opt && t.opt.gs), nb: !!(t.opt && t.opt.nb), started: !!(t.game && !t.game.dead), autoIn: t.autoAt ? Math.max(0, t.autoAt - Date.now()) : 0, chg: t.chg || null, seats: t.seats.map((x, i) => x ? { id: x.id, name: x.name, av: x.av, away: !x.id, bot: x.bot || false, j: x.j || 0, rdy: isReady(t, x), cg: !!x.cg } : (t.game && !t.game.dead ? { bot: true, name: "Bot 🤖" } : null)) }; }
function salonFor(c, id) {
  const s = salonInfo(id); if (!s) return null; const l = L_(id);
  const o = { t: "salon", s: { id, name: s.name, min: s.min, max: s.max, bets: s.bets, priv: s.priv, local: !!s.local, tables: [...l.tables.values()].map(tablePub), viewers: l.viewers.size, seated: [...l.tables.values()].reduce((n, t) => n + t.seats.filter(x => x && !x.bot).length, 0) } };
  if (s.priv) {
    const p = PRIV[id], r = role(p, c.tok); o.s.role = r; o.s.owner = p.ownerName;
    if (r === "owner" || r === "helper") { o.s.req = Object.entries(p.req).map(([k, v]) => ({ k: k.slice(0, 8), name: v.name })); o.s.members = Object.entries(p.helpers).map(([k, n]) => ({ k: k.slice(0, 8), name: n, helper: true })).concat(Object.entries(p.members).map(([k, n]) => ({ k: k.slice(0, 8), name: n }))); }
  }
  return o;
}
// her açık salonda oturulabilir en az bir masa hep açık durur; hepsi dolarsa yenisi açılır,
// kimsenin oturmadığı fazla boş masalar (en fazla bir tane kalacak şekilde) kaldırılır
function ensureOpen(id) {
  const s = salonInfo(id); if (!s || s.local) return;
  const l = L_(id), ts = [...l.tables.values()], busy = t => !!(t.game && !t.game.dead);
  const joinable = ts.filter(t => !busy(t) && t.seats.some(x => !x));
  if (!joinable.length) {
    const t = { id: rid(4), sid: id, owner: null, ownerTok: null, mode: "solo", bet: s.bets[0], opt: { r1: true, assist: false, hands: 9, voice: true, openMic: false, iki: false, tek: false, gs: false, nb: false }, seats: [null, null, null, null], game: null, toks: [null, null, null, null], jn: 0, sys: true };
    l.tables.set(t.id, t); return;
  }
  const empty = ts.filter(t => !busy(t) && t.seats.every(x => !x));
  empty.slice(1).forEach(t => { if (t.autoT) clearTimeout(t.autoT); l.tables.delete(t.id); });
}
const salT = new Map();
function salonAll(id) { ensureOpen(id); if (salT.has(id)) return; salT.set(id, setTimeout(() => { salT.delete(id); L_(id).viewers.forEach(c => send(c, salonFor(c, id))); lobbyAll(); }, 150)); }
function canEnter(c, id) {
  const s = salonInfo(id); if (!s) return "Böyle bir salon yok.";
  if (s.priv) { const r = role(PRIV[id], c.tok); return r === "owner" || r === "helper" || r === "member" ? null : "Bu özel odaya girmek için istek göndermelisin."; }
  // salona girmek için en düşük bahse yetecek çip yeterli; üst sınır yok
  if (c.chips < s.bets[0]) return `${s.name} salonunda en düşük bahis ${s.bets[0].toLocaleString("tr-TR")} çip; girmek için en az bu kadar çipin olmalı.`;
  return null;
}
function enter(c, id) {
  const why = canEnter(c, id); if (why) return err(c, why);
  if (c.salon && c.salon !== id) exitSalon(c);
  c.salon = id; L_(id).viewers.add(c); ensureOpen(id); send(c, salonFor(c, id)); salonAll(id);
}
function exitSalon(c) { if (!c.salon) return; standUp(c, true); L_(c.salon).viewers.delete(c); salonAll(c.salon); c.salon = null; }

// ===== MASALAR =====
// masa başkanı ayrılınca başkanlık masaya en erken katılmış oyuncuya geçer
function nextOwner(t) { const h = t.seats.filter(x => x && x.id).sort((a, b) => (a.j || 0) - (b.j || 0))[0]; if (h) { t.owner = h.id; t.ownerTok = h.tok; } return h; }
// dört koltuk da gerçek oyuncuyla dolarsa oyun 5 sn içinde kendiliğinden başlar
// masa başkanı hazır sayılır; diğer oyuncular "Hazır"a basmalı
function isReady(t, x) { return !!(x && x.id && (x.id === t.owner || x.rdy)); }
function allReady(t) { return t.seats.every(x => !x || !x.id || isReady(t, x)); }
function autoCheck(t) {
  const full = !(t.game && !t.game.dead) && t.seats.every(x => x && x.id) && allReady(t);
  if (full && !t.autoT) { t.autoAt = Date.now() + 5000; t.autoT = setTimeout(() => { t.autoT = null; t.autoAt = 0; if (L_(t.sid).tables.get(t.id) === t && !(t.game && !t.game.dead) && t.seats.every(x => x && x.id) && allReady(t)) beginTable(t); else salonAll(t.sid); }, 5000); }
  else if (!full && t.autoT) { clearTimeout(t.autoT); t.autoT = null; t.autoAt = 0; }
}
function tableOf(c) { if (!c.salon || !c.table) return null; return L_(c.salon).tables.get(c.table) || null; }
function seatOf(t, c) { return t.seats.findIndex(x => x && x.id === c.id); }
function createTable(c, m) {
  const s = salonInfo(c.salon); if (!s) return err(c, "Önce bir salona gir.");
  const bet = s.bets.includes(+m.bet) ? +m.bet : s.bets[0], mode = m.mode === "team" ? "team" : "solo";
  if (bet && c.chips < bet) return err(c, "Bu bahis için yeterli çipin yok.");
  standUp(c, true);
  const t = { id: rid(4), sid: c.salon, owner: c.id, ownerTok: c.tok, mode, bet, opt: { r1: m.r1 !== false, assist: !!m.assist, hands: [1, 5, 9].includes(+m.hands) ? +m.hands : 9, voice: m.voice !== false, openMic: m.voice !== false && !!m.openMic, iki: !!m.iki, tek: !!m.tek, gs: !!m.gs, nb: !!m.nb }, seats: [null, null, null, null], game: null, toks: [null, null, null, null], jn: 0 };
  L_(c.salon).tables.set(t.id, t);
  sit(c, { table: t.id, seat: 0 });
}
function sit(c, m) {
  const t = c.salon && L_(c.salon).tables.get(m.table); if (!t) return err(c, "Masa bulunamadı.");
  const i = +m.seat; if (!(i >= 0 && i < 4)) return;
  if (t.game && !t.game.dead) return err(c, "Bu masada oyun sürüyor.");
  if (t.seats[i]) return err(c, "Bu koltuk dolu.");
  if (t.bet && c.chips < t.bet) return err(c, "Bu masanın bahsi için yeterli çipin yok.");
  if (c.table && c.table !== t.id) standUp(c, true);
  const cur = seatOf(t, c), j = cur >= 0 ? t.seats[cur].j : ++t.jn; if (cur >= 0) t.seats[cur] = null;
  t.seats[i] = { id: c.id, tok: c.tok, name: c.name, av: c.av, j, rdy: false }; c.table = t.id;
  if (!t.seats.some(x => x && x.id === t.owner)) { t.owner = c.id; t.ownerTok = c.tok; }
  autoCheck(t); salonAll(t.sid);
}
// masadan kalk; quit=false ise oyun sürüyorsa koltuk geri dönebilmek için saklanır
function standUp(c, quit) {
  const t = tableOf(c); c.table = null; if (!t) return;
  const i = seatOf(t, c); if (i < 0) return;
  if (t.game && !t.game.dead) {
    if (quit) { t.toks[i] = null; t.seats[i] = null; if (t.owner === c.id) nextOwner(t); } else { t.seats[i].id = null; }
    gameCall(t, `onlSrvGone(${i},${!!quit})`);
    if (!t.toks.some(x => x)) closeTable(t);
  } else {
    t.seats[i] = null;
    if (!t.seats.some(x => x)) { if (t.autoT) clearTimeout(t.autoT); L_(t.sid).tables.delete(t.id); }
    else { if (t.owner === c.id) nextOwner(t); autoCheck(t); }
  }
  salonAll(t.sid);
}
function kick(c, m) {
  const t = tableOf(c) || (c.salon && L_(c.salon).tables.get(m.table)); if (!t) return;
  if (t.owner !== c.id) return err(c, "Sadece masayı kuran oyuncu birini masadan çıkarabilir.");
  const i = +m.seat, x = t.seats[i]; if (!x || x.id === c.id) return;
  const v = x.id && [...clients].find(k => k.id === x.id);
  if (v) { send(v, { t: "kicked", x: "Masa sahibi seni masadan çıkardı." }); standUp(v, true); }
  else { t.seats[i] = null; autoCheck(t); if (t.game && !t.game.dead) { t.toks[i] = null; gameCall(t, `onlSrvGone(${i},true)`); if (!t.toks.some(y => y)) closeTable(t); } }
  salonAll(t.sid);
}
function setReady(c, m) {
  const t = tableOf(c); if (!t || (t.game && !t.game.dead)) return;
  const i = seatOf(t, c); if (i < 0) return;
  t.seats[i].rdy = m.on !== false; if (t.seats[i].rdy) t.seats[i].cg = false; autoCheck(t); salonAll(t.sid);
}
// masa başkanı oyun ayarlarını değiştirir: herkesin hazırı iptal olur, oturanlara bildirim gider
function tableSet(c, m) {
  const t = tableOf(c); if (!t) return err(c, "Önce bir masaya otur.");
  if (t.owner !== c.id) return err(c, "Masa ayarlarını sadece masa başkanı değiştirir.");
  if (t.game && !t.game.dead) return err(c, "Oyun sürerken ayarlar değiştirilemez.");
  const s = salonInfo(t.sid), mode = m.mode === "team" ? "team" : "solo", bet = s && s.bets.includes(+m.bet) ? +m.bet : t.bet;
  const opt = { r1: m.r1 !== false, assist: !!m.assist, hands: [1, 5, 9].includes(+m.hands) ? +m.hands : 9, voice: m.voice !== false, openMic: m.voice !== false && !!m.openMic, iki: !!m.iki, tek: !!m.tek, gs: !!m.gs, nb: !!m.nb };
  if (bet > t.bet) { const poor = t.seats.filter(x => x && x.id).map(x => [...clients].find(k => k.id === x.id)).filter(k => k && k.chips < bet); if (poor.length) return err(c, poor.map(k => k.name).join(", ") + " bu bahis için yeterli çipe sahip değil."); }
  const d = [];
  if (mode !== t.mode) d.push(mode === "team" ? "eşli" : "tekli");
  if (bet !== t.bet) d.push("bahis " + bet);
  if (opt.hands !== t.opt.hands) d.push(opt.hands + " el");
  if (opt.assist !== t.opt.assist) d.push(opt.assist ? "yardımlı" : "yardımsız");
  if (opt.r1 !== t.opt.r1) d.push(opt.r1 ? "ilk tur açılmaz" : "ilk turda açılabilir");
  if (opt.iki !== !!t.opt.iki) d.push(opt.iki ? "2 ayrı perle bitilmez" : "2 ayrı perle bitilebilir");
  if (opt.tek !== !!t.opt.tek) d.push(opt.tek ? "tek taş işlemi" : "okeyle çok taş işlenebilir");
  if (opt.gs !== !!t.opt.gs) d.push(opt.gs ? "gösterge elimde demek zorunlu" : "gösterge her zaman kullanılır");
  if (opt.nb !== !!t.opt.nb) d.push(opt.nb ? "el bozdurma yok" : "el bozdurma var");
  if (opt.voice !== !!t.opt.voice) d.push(opt.voice ? "sesli sohbet açık" : "sesli sohbet kapalı");
  if (opt.openMic !== !!t.opt.openMic) d.push(opt.openMic ? "açık mikrofon izinli" : "açık mikrofon kapalı");
  if (!d.length) return;
  t.mode = mode; t.bet = bet; t.opt = opt; t.chg = { n: ((t.chg && t.chg.n) || 0) + 1, x: d.join(", ") };
  t.seats.forEach(x => { if (x) { x.rdy = false; x.cg = x.id !== c.id; } }); autoCheck(t);
  t.seats.forEach(x => { const p = x && x.id && x.id !== c.id && [...clients].find(k => k.id === x.id); if (p) info(p, "Masa ayarları değişti: " + d.join(", ") + ". Yeni ayarlarla oynamak için tekrar Hazır'a bas."); });
  salonAll(t.sid);
}
function closeTable(t) { if (t.game) { t.game.dead = true; t.game = null; } L_(t.sid).tables.delete(t.id); salonAll(t.sid); }
function startTable(c) {
  const t = tableOf(c); if (!t) return err(c, "Önce bir masaya otur.");
  if (t.owner !== c.id) return err(c, "Oyunu masayı kuran oyuncu başlatır.");
  if (t.game && !t.game.dead) return;
  const nr = t.seats.filter(x => x && x.id && !isReady(t, x)).map(x => x.name);
  if (nr.length) return err(c, "Herkes hazır olmadan oyun başlatılamaz. Bekleniyor: " + nr.join(", "));
  beginTable(t, c);
}
// oyunu başlat: boş koltuklara bot oturur
function beginTable(t, c) {
  if (t.autoT) { clearTimeout(t.autoT); t.autoT = null; } t.autoAt = 0; t.chg = null;
  const bots = ["Hasan", "Ayşe", "Mehmet"], BAV = { Hasan: "🦊", "Ayşe": "👑", Mehmet: "🐯" }; let bi = 0;
  const seats = t.seats.map(x => { if (x) return { id: x.id, name: x.name, av: x.av || "🙂", bot: false }; const bn = bots[bi++]; return { id: null, name: bn + " 🤖", bn, av: BAV[bn], bot: true }; });
  t.toks = t.seats.map(x => x ? (x.tok || "x" + x.id) : null);
  try { t.game = newGame(seats, t.toks, t.mode, t.bet, t.opt); } catch (e) { console.error("oyun başlatılamadı:", e && e.stack || e); t.game = null; return c ? err(c, "Oyun başlatılamadı.") : salonAll(t.sid); }
  t.game.onFin = () => finishTable(t);
  seats.forEach(s => { const p = s.id && [...clients].find(k => k.id === s.id); if (p) send(p, { t: "msg", from: "srv", data: { k: "go", seats, mode: t.mode, bet: t.bet, table: t.id, salon: t.sid } }); });
  salonAll(t.sid);
}
// 9 el bitti: oyun kapanır, oyuncular masada kalır; masa sahibi yeniden başlatabilir
function finishTable(t) {
  if (t.game) { t.game.dead = true; t.game = null; }
  t.seats = t.seats.map(x => x && x.id ? x : null); t.seats.forEach(x => { if (x) { x.rdy = false; x.cg = false; } }); t.chg = null;
  if (!t.seats.some(x => x)) { L_(t.sid).tables.delete(t.id); }
  else if (!t.seats.some(x => x && x.id === t.owner)) nextOwner(t);
  t.seats.forEach(x => { const p = x && [...clients].find(k => k.id === x.id); if (p) send(p, { t: "msg", from: "srv", data: { k: "fin" } }); });
  salonAll(t.sid);
}
// bağlantısı kopup dönen oyuncu: oyun sürüyorsa koltuğuna geri oturt
function resume(c) {
  if (!c.tok) return send(c, { t: "nogame" });
  for (const [sid, l] of live) for (const t of l.tables.values()) {
    if (!t.game || t.game.dead) continue;
    const i = t.toks.indexOf(c.tok); if (i < 0) continue;
    const old = t.seats[i] && t.seats[i].id && [...clients].find(k => k.id === t.seats[i].id && k !== c);
    if (old) { old.table = null; old.salon = null; try { old.sock.destroy(); } catch (e) {} }
    if (c.salon && c.salon !== sid) exitSalon(c);
    c.salon = sid; l.viewers.add(c); c.table = t.id;
    t.seats[i] = { id: c.id, tok: c.tok, name: c.name, av: c.av };
    gameCall(t, `onlSrvBack(${i},${JSON.stringify(c.id)})`); salonAll(sid); return;
  }
  send(c, { t: "nogame" });
}

// ===== ÖZEL ODA İŞLEMLERİ =====
function privCreate(c, m) {
  if (!c.tok) return;
  const name = clean(m.name, 24); if (name.length < 3) return err(c, "Oda adı en az 3 harf olmalı.");
  if (Object.values(PRIV).filter(p => p.owner === c.tok).length >= 3) return err(c, "En fazla 3 özel odan olabilir.");
  if (Object.values(PRIV).some(p => p.name.toLocaleLowerCase("tr") === name.toLocaleLowerCase("tr"))) return err(c, "Bu isimde bir oda zaten var.");
  const id = "o" + rid(6); PRIV[id] = { id, name, owner: c.tok, ownerName: c.name, helpers: {}, members: {}, req: {}, created: Date.now() };
  savePriv(); lobbyAll(); enter(c, id); info(c, `"${name}" odası kuruldu. Başkanı sensin.`);
}
function privAsk(c, m) {
  const p = PRIV[m.room]; if (!p || !c.tok) return;
  const r = role(p, c.tok); if (r !== "none") return r === "pending" ? info(c, "İsteğin zaten gönderildi.") : enter(c, p.id);
  if (Object.keys(p.req).length >= 50) return err(c, "Bu odada bekleyen çok fazla istek var, sonra tekrar dene.");
  p.req[c.tok] = { name: c.name, t: Date.now() }; savePriv(); info(c, "İsteğin gönderildi. Oda başkanı ya da yardımcıları kabul edince girebilirsin.");
  clients.forEach(k => { const rr = role(p, k.tok); if (rr === "owner" || rr === "helper") info(k, `${c.name}, "${p.name}" odasına girmek istiyor.`); });
  lobbyAll(); salonAll(p.id);
}
const findTok = (o, k) => Object.keys(o).find(x => x.slice(0, 8) === k);
function privAnswer(c, m) {
  const p = PRIV[m.room]; if (!p) return; const r = role(p, c.tok); if (r !== "owner" && r !== "helper") return err(c, "Bu işlem için yetkin yok.");
  const tk = findTok(p.req, m.k); if (!tk) return; const nm = p.req[tk].name; delete p.req[tk];
  if (m.ok) p.members[tk] = nm;
  savePriv(); const u = byTok(tk); if (u) { info(u, m.ok ? `"${p.name}" odasına kabul edildin.` : `"${p.name}" odasına giriş isteğin reddedildi.`); send(u, lobbyFor(u)); }
  salonAll(p.id); lobbyAll();
}
function privHelper(c, m) {
  const p = PRIV[m.room]; if (!p || p.owner !== c.tok) return err(c, "Yardımcıları sadece oda başkanı belirler.");
  const th = findTok(p.helpers, m.k), tm = findTok(p.members, m.k);
  if (m.on && tm) { p.helpers[tm] = p.members[tm]; delete p.members[tm]; }
  if (!m.on && th) { p.members[th] = p.helpers[th]; delete p.helpers[th]; }
  savePriv(); salonAll(p.id);
}
function privRemove(c, m) {
  const p = PRIV[m.room]; if (!p) return; const r = role(p, c.tok); if (r !== "owner" && r !== "helper") return;
  const th = findTok(p.helpers, m.k), tm = findTok(p.members, m.k);
  if (th && r !== "owner") return err(c, "Yardımcıyı sadece oda başkanı çıkarabilir.");
  const tk = th || tm; if (!tk) return; delete p.helpers[tk]; delete p.members[tk];
  savePriv(); const u = byTok(tk); if (u) { if (u.salon === p.id) { exitSalon(u); send(u, { t: "kicked", x: `"${p.name}" odasından çıkarıldın.` }); } send(u, lobbyFor(u)); }
  salonAll(p.id); lobbyAll();
}
function privDelete(c, m) {
  const p = PRIV[m.room]; if (!p || p.owner !== c.tok) return;
  // önce oda kaydını sil: yoksa her kapanan masanın yerine "hep açık masa" kuralı yenisini açar ve döngü kilitlenir
  delete PRIV[p.id];
  const l = L_(p.id), ts = [...l.tables.values()]; ts.forEach(t => closeTable(t)); l.viewers.forEach(v => { v.salon = null; v.table = null; send(v, { t: "kicked", x: `"${p.name}" odası kapatıldı.` }); });
  live.delete(p.id); savePriv(); lobbyAll();
}

function drop(c) { clients.delete(c); if (c.salon) { standUp(c, false); L_(c.salon).viewers.delete(c); salonAll(c.salon); } }

function handle(c, m) {
  switch (m.t) {
    case "hello":
      c.name = clean(m.name, 20) || "Oyuncu"; c.av = clean(m.av, 8) || "🙂"; c.tok = String(m.tok || "").replace(/[^a-z0-9]/gi, "").slice(0, 40); c.chips = Math.max(0, +m.chips || 0); c.hello = true;
      send(c, { t: "hi", id: c.id, name: c.name }); send(c, lobbyFor(c)); break;
    case "chips": c.chips = Math.max(0, +m.v || 0); break;
    case "lobby": send(c, lobbyFor(c)); break;
    case "enter": enter(c, String(m.salon || "")); break;
    case "exit": exitSalon(c); send(c, lobbyFor(c)); break;
    case "tcreate": createTable(c, m); break;
    case "sit": sit(c, m); break;
    case "stand": standUp(c, true); break;
    case "kick": kick(c, m); break;
    case "tstart": startTable(c); break;
    case "trdy": setReady(c, m); break;
    case "tset": tableSet(c, m); break;
    case "tleave": standUp(c, true); break;
    case "resume": resume(c); break;
    case "pcreate": privCreate(c, m); break;
    case "pask": privAsk(c, m); break;
    case "pans": privAnswer(c, m); break;
    case "phelp": privHelper(c, m); break;
    case "prem": privRemove(c, m); break;
    case "pdel": privDelete(c, m); break;
    case "msg": // oyun hamleleri: sunucudaki oyun motoruna
      if (m.to === "srv") { const t = tableOf(c); if (t && t.game && !t.game.dead) { t.game.ctx.__in = JSON.stringify(m.data || null); gameCall(t, `onlMv(${JSON.stringify(c.id)},JSON.parse(__in))`); } }
      break;
    case "ping": send(c, { t: "pong" }); break;
  }
}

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
function newGame(seats, toks, mode, bet, opt) {
  const g = { dead: false, toks, onFin: null };
  const T = (fn, ms) => setTimeout(() => { if (g.dead) return; try { fn(); } catch (e) { console.error("oyun hatası:", e && e.stack || e); } }, ms);
  const sb = {
    console, setTimeout: T, clearTimeout, setInterval: () => 0, clearInterval: () => {},
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, navigator: {}, location: { protocol: "file:", host: "", origin: "" },
    fetch: () => Promise.reject(new Error("yok")), matchMedia: () => ({ matches: true, addEventListener() {}, addListener() {} }),
    innerWidth: 1440, innerHeight: 720, addEventListener() {}, removeEventListener() {}, requestAnimationFrame: () => 0, getComputedStyle: () => ({}),
    document: { getElementById: id => ["hm", "fn", "ov", "lv", "rp", "prof", "sc", "det", "tu", "tst"].includes(id) ? null : fakeEl(), createElement: () => fakeEl(), querySelector: () => fakeEl(), querySelectorAll: () => [], body: fakeEl(), documentElement: fakeEl(), addEventListener() {}, hidden: false, execCommand() {} },
    Image: function () {}, __fin: () => { if (!g.dead && g.onFin) g.onFin(); },
    __out: (id, json) => { for (const c of clients) if (c.id === id) { if (!c.sock.destroyed) try { c.sock.write(frame(1, Buffer.from('{"t":"msg","from":"srv","data":' + json + "}"))); } catch (e) {} break; } }
  };
  sb.window = sb; sb.self = sb;
  vm.createContext(sb);
  engineScript().runInContext(sb, { timeout: 5000 });
  vm.runInContext(`render=function(){onlQ()};toast=function(){};snd=function(){};finishAnim=function(){onlSrvAfterEnd()};showEnd=function(){};closeOv=function(){};closeRep=function(){rep=null};closeDet=function(){};ezClear=function(){};showHome=function(){};structuredClone=function(x){return gDec(gEnc(x))};onlTo=function(id,data){__out(id,JSON.stringify(data))};`, sb);
  g.ctx = sb;
  sb.__seats = JSON.stringify(seats);
  vm.runInContext(`DUMB=false;onlSrvStart(JSON.parse(__seats),${JSON.stringify(mode)},${+bet || 0},${JSON.stringify(opt || {})})`, sb, { timeout: 5000 });
  return g;
}
function gameCall(t, code) { if (!t.game || t.game.dead) return; try { return vm.runInContext(code, t.game.ctx, { timeout: 3000 }); } catch (e) { console.error("oyun hatası:", e && e.stack || e); } }

setInterval(() => clients.forEach(c => { if (!c.alive) return c.sock.destroy(); c.alive = false; try { c.sock.write(frame(9, Buffer.alloc(0))); } catch (e) {} }), 25000);

loadPriv().finally(() => server.listen(PORT, "0.0.0.0", () => {
  if (PUBLIC_URL) { console.log("\nKanlı Okey sunucusu çalışıyor: " + PUBLIC_URL + "\nÖzel oda kaydı: " + (GH.token ? "GitHub (" + GH.repo + " / " + GH.branch + ")" : "geçici dosya (GITHUB_TOKEN yok)") + "\n"); return; }
  console.log("\nKanlı Okey sunucusu çalışıyor. Aynı wifi'deki cihazlarda uygulamada 'Ağda oyna' ekranına şu adreslerden birini yaz:\n");
  (lanIps().length ? lanIps() : ["localhost"]).forEach(ip => console.log("   ws://" + ip + ":" + PORT + "     (tarayıcıdan: http://" + ip + ":" + PORT + ")"));
  console.log("\nDurdurmak için Ctrl+C.\n");
}));
