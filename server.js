'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ---------- Config
const PORT = Number(process.env.PORT) || 3000;
const PROVIDER = process.env.TRANSLATION_PROVIDER || 'mock';
const SECURE = process.env.SECURE_COOKIE === '1';
const ADMIN_CODE = process.env.ADMIN_CODE || 'change-me-code';
const PUBLIC = path.join(__dirname, 'public');
const DB_FILE = path.join(__dirname, 'data', 'db.json');
const MIN = 6e4, DAY = 864e5, SESSION_MS = 7 * DAY;
const LANGS = ['auto', 'th', 'en', 'ja', 'zh', 'ko', 'vi', 'id', 'es', 'fr', 'de'];
const ROLES = ['User', 'Moderator', 'Admin', 'Super Admin'];
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
const CSP = "default-src 'self'; img-src 'self' data: https://i.ytimg.com; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'self'; connect-src 'self'; frame-ancestors 'none'";

// ---------- Storage: ไฟล์ JSON สำหรับเริ่มต้น (production ควรย้ายไป PostgreSQL + Prisma)
const db = { users: [], sessions: {}, resets: {}, keys: [], jobs: [], logs: [], plans: [], orders: [], settings: { reg: true, maint: false } };
try { Object.assign(db, JSON.parse(fs.readFileSync(DB_FILE, 'utf8'))); } catch {}
db.settings.branding ||= { logo: null, cover: null };
function save() {
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
  fs.writeFileSync(DB_FILE + '.tmp', JSON.stringify(db));
  fs.renameSync(DB_FILE + '.tmp', DB_FILE);
}

// ---------- Helpers
class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const fail = (code, msg) => { throw new HttpError(code, msg); };
const now = () => Date.now();
const rid = (n = 16) => crypto.randomBytes(n).toString('hex');
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const clamp = (v, lo, hi, d) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const hashPw = pw => { const s = rid(16); return s + ':' + crypto.scryptSync(String(pw), s, 64).toString('hex'); };
function checkPw(pw, stored) {
  const [s, hex] = String(stored).split(':');
  const a = crypto.scryptSync(String(pw), s, 64), b = Buffer.from(hex, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const isAdmin = u => !!u && (u.role === 'Admin' || u.role === 'Super Admin');
const pubUser = u => ({ id: u.id, u: u.u, e: u.e, role: u.role, status: u.status });
const audit = (actor, action, target = '') => { db.logs.unshift({ at: now(), by: actor ? actor.u : 'system', action, target }); db.logs.length = Math.min(db.logs.length, 300); };
const needUser = me => me || fail(401, 'กรุณาเข้าสู่ระบบ');
const needAdmin = me => (isAdmin(me) && me.adminOK) ? me : fail(403, 'ต้องเข้าโหมดแอดมินก่อน');

// ---------- แพ็กเกจเริ่มต้น (แอดมินแก้ไขได้ภายหลัง)
db.settings.bank ||= { bank: 'ธนาคารกสิกร', holder: 'ภีรภัทร เฮงเจริญ', no: '1593387603' };
if (!db.plans.length) {
  db.plans = [49, 59, 79, 199].map((price, i) => ({ id: rid(4), name: ['เริ่มต้น', 'มาตรฐาน', 'โปร', 'พรีเมียม'][i], price, details: [], active: true, tpl: { minutes: 43200, maxDevices: 1, maxVideos: 10, maxMinutes: 60 }, createdAt: Date.now() }));
  save();
}

// ---------- Seed Super Admin (ครั้งแรกเท่านั้น)
if (!db.users.some(u => u.role === 'Super Admin')) {
  const name = process.env.ADMIN_USER || 'admin';
  const pass = process.env.ADMIN_PASSWORD || 'change-me-now';
  db.users.push({ id: rid(8), u: name, e: name + '@lucifer.local', pw: hashPw(pass), role: 'Super Admin', status: 'active', createdAt: now() });
  save();
  console.log(`[seed] สร้างบัญชี Super Admin: ${name} — ตั้ง ADMIN_PASSWORD ใน .env ก่อนใช้งานจริง`);
}

// ---------- Sessions & rate limit
const cookieOf = req => (/(?:^|;\s*)sid=([a-f0-9]{64})/.exec(req.headers.cookie || '') || [])[1];
function sessionUser(req) {
  const t = cookieOf(req), s = t && db.sessions[sha(t)];
  if (!s || s.exp < now()) return null;
  const u = db.users.find(x => x.id === s.uid);
  return u && u.status === 'active' ? { ...u, adminOK: !!s.admin } : null;
}
function startSession(res, uid) {
  const t = rid(32);
  db.sessions[sha(t)] = { uid, exp: now() + SESSION_MS };
  res.setHeader('Set-Cookie', `sid=${t}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MS / 1000}${SECURE ? '; Secure' : ''}`);
  save();
}
function dropSessions(uid) { for (const [h, s] of Object.entries(db.sessions)) if (s.uid === uid) delete db.sessions[h]; }
const attempts = new Map();
const blocked = k => (attempts.get(k)?.until ?? 0) > now();
function failedAt(k) { const a = attempts.get(k) || { n: 0, until: 0 }; if (++a.n >= 5) { a.until = now() + 15 * MIN; a.n = 0; } attempts.set(k, a); }

// ---------- Keys
// รหัสเต็มเก็บแบบเข้ารหัส (AES-256-GCM) เพื่อให้ Admin คัดลอกส่งลูกค้าได้ภายหลัง
const KEY_FILE = path.join(__dirname, 'data', '.keysecret');
const ENC = (() => {
  if (process.env.KEY_SECRET) return crypto.createHash('sha256').update(process.env.KEY_SECRET).digest();
  try { return fs.readFileSync(KEY_FILE); } catch {}
  const k = crypto.randomBytes(32); fs.mkdirSync(path.dirname(KEY_FILE), { recursive: true }); fs.writeFileSync(KEY_FILE, k, { mode: 0o600 }); return k;
})();
const encCode = code => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', ENC, iv); const d = Buffer.concat([c.update(code, 'utf8'), c.final()]); return Buffer.concat([iv, c.getAuthTag(), d]).toString('base64'); };
const decCode = s => { if (!s) return null; try { const b = Buffer.from(s, 'base64'), d = crypto.createDecipheriv('aes-256-gcm', ENC, b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'); } catch { return null; } };
const CH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const genCode = () => 'LUCIFER-' + [0, 1, 2].map(() => [...crypto.randomBytes(4)].map(b => CH[b % CH.length]).join('')).join('-');
const keyStatus = k => k.status !== 'active' ? 'suspended' : !k.activatedAt ? 'unused' : (k.expiresAt && k.expiresAt <= now()) ? 'expired' : 'active';
const keyView = k => ({ id: k.id, prefix: k.prefix, label: k.label, status: keyStatus(k), durationSec: k.durationSec, activatedAt: k.activatedAt, expiresAt: k.expiresAt, remainingSec: k.expiresAt ? Math.max(0, Math.floor((k.expiresAt - now()) / 1000)) : (k.durationSec || null), devices: k.devices.length, maxDevices: k.maxDevices, usedVideos: k.usedVideos, maxVideos: k.maxVideos, usedSec: k.usedSec, maxMinutes: k.maxMinutes, ownerId: k.ownerId });
const myKey = uid => db.keys.filter(k => k.ownerId === uid && keyStatus(k) === 'active').sort((a, b) => b.activatedAt - a.activatedAt)[0] || null;
// คีย์ล่าสุดของผู้ใช้ในทุกสถานะ (active / expired / suspended) ใช้แสดงสถานะบนแดชบอร์ด
const myKeyLatest = uid => db.keys.filter(k => k.ownerId === uid).sort((a, b) => (b.activatedAt || 0) - (a.activatedAt || 0))[0] || null;
function bindDevice(k, dev) {
  if (!dev) fail(400, 'ไม่พบรหัสอุปกรณ์');
  if (k.devices.includes(dev)) return;
  if (k.devices.length >= k.maxDevices) fail(403, 'คีย์นี้ถูกใช้ครบจำนวนเครื่องที่อนุญาตแล้ว');
  k.devices.push(dev);
}
function activate(user, code, dev) {
  const k = db.keys.find(x => x.hash === sha(String(code || '').trim().toUpperCase())) || fail(404, 'ไม่พบคีย์นี้');
  const st = keyStatus(k);
  if (st === 'suspended') fail(403, 'คีย์นี้ถูกระงับ');
  if (st === 'expired') fail(403, 'คีย์นี้หมดอายุแล้ว');
  if (k.ownerId && k.ownerId !== user.id) fail(403, 'คีย์นี้ถูกใช้กับบัญชีอื่นแล้ว');
  if (!k.ownerId && myKey(user.id)) fail(409, 'บัญชีนี้มีคีย์ที่ใช้งานอยู่แล้ว');
  bindDevice(k, dev);
  k.ownerId = user.id;
  if (!k.activatedAt) { k.activatedAt = now(); k.expiresAt = k.durationSec ? now() + k.durationSec * 1000 : null; }
  save();
  return keyView(k);
}
function makeKeys(admin, b) {
  const pl = b.planId ? (db.plans.find(p => p.id === String(b.planId)) || fail(404, 'ไม่พบแพ็กเกจ')) : null;
  if (!pl) fail(400, 'ต้องเลือกแพ็กเกจก่อนสร้างคีย์ กรุณาเพิ่มแพ็กเกจก่อน');
  const T = pl ? pl.tpl : { minutes: b.minutes, maxDevices: b.maxDevices, maxVideos: b.maxVideos, maxMinutes: b.maxMinutes };
  const n = clamp(b.count, 1, 50, 1), minutes = clamp(T.minutes, 0, 2628000, 0), codes = [];
  for (let i = 0; i < n; i++) {
    let code;
    do code = genCode(); while (db.keys.some(k => k.hash === sha(code)));
    db.keys.push({ id: rid(6), hash: sha(code), enc: encCode(code), prefix: code.slice(0, 7) + '…' + code.slice(-4), label: String(b.label || '').slice(0, 40), durationSec: minutes * 60, status: 'active', maxDevices: clamp(T.maxDevices, 1, 10, 1), maxVideos: clamp(T.maxVideos, 1, 10000, 10), maxMinutes: clamp(T.maxMinutes, 1, 100000, 60), usedVideos: 0, usedSec: 0, devices: [], ownerId: null, activatedAt: null, expiresAt: null, planId: pl ? pl.id : null, reservedFor: null, createdBy: admin.id, createdAt: now() });
    codes.push(code);
  }
  audit(admin, 'สร้าง Key', `${n} คีย์${pl ? ' (' + pl.name + ')' : ''}`);
  save();
  return codes; // คีย์เต็มส่งกลับครั้งเดียวตอนสร้าง (และดูซ้ำได้ที่หน้า Key ของแอดมิน)
}
function patchKey(admin, id, b) {
  const k = db.keys.find(x => x.id === id) || fail(404, 'ไม่พบ Key');
  if (b.status) {
    if (!['active', 'suspended'].includes(b.status)) fail(400, 'สถานะไม่ถูกต้อง');
    k.status = b.status;
    audit(admin, b.status === 'active' ? 'เปิดใช้ Key' : 'ระงับ Key', k.prefix);
  }
  if (b.resetTime) { k.activatedAt = null; k.expiresAt = null; audit(admin, 'รีเซ็ตเวลา Key', k.prefix); }
  if (b.extendMinutes) {
    const m = clamp(b.extendMinutes, 1, 2628000, 0);
    if (k.activatedAt && k.expiresAt) k.expiresAt += m * MIN;
    else if (!k.activatedAt && k.durationSec) k.durationSec += m * 60;
    audit(admin, 'ต่ออายุ Key', `${k.prefix} +${m} นาที`);
  }
  save();
  return keyView(k);
}
function patchUser(admin, id, b) {
  const u = db.users.find(x => x.id === id) || fail(404, 'ไม่พบผู้ใช้');
  if (b.role) {
    if (admin.role !== 'Super Admin') fail(403, 'เฉพาะ Super Admin เปลี่ยน Role ได้');
    if (u.id === admin.id) fail(400, 'เปลี่ยน Role ของตัวเองไม่ได้');
    if (!ROLES.includes(b.role)) fail(400, 'Role ไม่ถูกต้อง');
    u.role = b.role;
    audit(admin, 'เปลี่ยน Role', `${u.u} → ${b.role}`);
  }
  if (b.status) {
    if (u.id === admin.id) fail(400, 'ระงับบัญชีตัวเองไม่ได้');
    if (!['active', 'suspended'].includes(b.status)) fail(400, 'สถานะไม่ถูกต้อง');
    u.status = b.status;
    if (u.status === 'suspended') dropSessions(u.id);
    audit(admin, u.status === 'active' ? 'ปลดระงับบัญชี' : 'ระงับบัญชี', u.u);
  }
  save();
  return pubUser(u);
}

// ---------- YouTube + Translation provider interface
const YT_RX = /(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([\w-]{11})/;
const parseYT = url => (YT_RX.exec(String(url || '')) || fail(400, 'ลิงก์ YouTube ไม่ถูกต้อง'))[1];
async function videoInfo(id) {
  const watch = `https://www.youtube.com/watch?v=${id}`;
  const r = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watch)}`, { signal: AbortSignal.timeout(6000) }).catch(() => null);
  if (!r || !r.ok) fail(422, 'วิดีโอนี้เข้าถึงไม่ได้ (ส่วนตัว ถูกลบ หรือถูกจำกัดภูมิภาค)');
  const d = await r.json();
  return { videoId: id, title: d.title, channel: d.author_name, thumb: `https://i.ytimg.com/vi/${id}/hqdefault.jpg` };
}
const SAMPLE = [[1.2, 4.5, 'สวัสดีทุกคน วันนี้เราจะมาเริ่มกัน'], [4.5, 8.2, 'ผมจะพาทุกคนไปดูวิธีการใช้งาน'], [8.2, 12, 'ระบบจะแปลและพากย์เสียงให้โดยอัตโนมัติ'], [12, 16.5, 'และซิงค์กับวิดีโอตามเวลาที่แม่นยำ']];
const PROVIDERS = {
  // โหมดตัวอย่าง: ไม่เรียก AI จริง ใช้ทดสอบ flow ทั้งระบบได้ทันที
  mock: { ready: () => true, run: async () => ({ durationSec: 16.5, segments: SAMPLE.map(([start, end, text]) => ({ start, end, text })) }) },
  // Provider จริง: ต้องต่อ Transcript → แปล → TTS ให้ครบก่อนใช้งาน
  openai: { ready: () => !!process.env.OPENAI_API_KEY, run: async () => fail(501, 'Provider นี้ยังไม่ได้เชื่อม Pipeline (Transcript → แปล → TTS)') },
};
async function createJob(user, b, dev) {
  const k = myKey(user.id);
  if (!k) fail(403, 'กรุณาใส่คีย์เพื่อเริ่มใช้งาน');
  bindDevice(k, dev);
  if (k.usedVideos >= k.maxVideos) fail(403, 'ใช้จำนวนวิดีโอครบตามโควตาแล้ว');
  if (k.usedSec >= k.maxMinutes * 60) fail(403, 'ใช้เวลาแปลครบตามโควตาแล้ว');
  const provider = PROVIDERS[PROVIDER] || fail(500, `ไม่รู้จัก TRANSLATION_PROVIDER: ${PROVIDER}`);
  if (!provider.ready()) fail(503, 'ต้องตั้งค่า API Key ก่อนใช้งานจริง (เช่น OPENAI_API_KEY ในไฟล์ .env)');
  const videoId = parseYT(b.url);
  const info = await videoInfo(videoId);
  const out = await provider.run({ videoId, src: b.src, tgt: b.tgt });
  k.usedVideos++;
  k.usedSec += out.durationSec;
  const job = { id: rid(8), userId: user.id, keyId: k.id, ...info, src: LANGS.includes(b.src) ? b.src : 'auto', tgt: LANGS.includes(b.tgt) ? b.tgt : 'th', durationSec: out.durationSec, segments: out.segments, mock: PROVIDER === 'mock', createdAt: now() };
  db.jobs.unshift(job);
  save();
  return job;
}

// ---------- Routes
const ROUTES = [];
const route = (method, re, fn) => ROUTES.push({ method, re, fn });

route('GET', /^\/api\/me$/, ({ me }) => {
  const k = me && myKey(me.id);
  const kl = me && myKeyLatest(me.id);
  return { user: me ? pubUser(me) : null, key: k ? keyView(k) : null, keyLatest: kl ? keyView(kl) : null, settings: db.settings, provider: PROVIDER, mock: PROVIDER === 'mock', adminMode: !!(me && me.adminOK && isAdmin(me)) };
});
route('POST', /^\/api\/auth\/register$/, ({ res, b }) => {
  if (!db.settings.reg || db.settings.maint) fail(403, 'ยังไม่เปิดรับสมัครสมาชิกในขณะนี้');
  const u = String(b.username || '').trim(), e = String(b.email || '').trim().toLowerCase(), p = String(b.password || '');
  if (!/^[\w.-]{3,20}$/.test(u)) fail(400, 'Username ต้องมี 3–20 ตัว (ตัวอักษร ตัวเลข . _ -)');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) fail(400, 'อีเมลไม่ถูกต้อง');
  if (p.length < 8) fail(400, 'รหัสผ่านต้องอย่างน้อย 8 ตัวอักษร');
  if (db.users.some(x => x.u.toLowerCase() === u.toLowerCase() || x.e === e)) fail(409, 'Username หรืออีเมลนี้มีอยู่แล้ว');
  const user = { id: rid(8), u, e, pw: hashPw(p), role: 'User', status: 'active', createdAt: now() };
  db.users.push(user);
  startSession(res, user.id);
  return pubUser(user);
});
route('POST', /^\/api\/auth\/login$/, ({ req, res, b }) => {
  const ip = req.socket.remoteAddress || '', id = String(b.id || '').trim();
  if (blocked(ip) || blocked(ip + id)) fail(429, 'พยายามเข้าสู่ระบบบ่อยเกินไป กรุณารอ 15 นาที');
  const u = db.users.find(x => x.u === id || x.e === id.toLowerCase());
  if (!u || !checkPw(b.password, u.pw)) { failedAt(ip); failedAt(ip + id); fail(401, 'Username หรือรหัสผ่านไม่ถูกต้อง'); }
  if (u.status !== 'active') fail(403, 'บัญชีนี้ถูกระงับ');
  if (db.settings.maint && !isAdmin(u)) fail(503, 'ระบบปิดปรับปรุงชั่วคราว');
  attempts.delete(ip + id);
  startSession(res, u.id);
  return pubUser(u);
});
route('POST', /^\/api\/auth\/logout$/, ({ req, res }) => {
  const t = cookieOf(req);
  if (t) delete db.sessions[sha(t)];
  save();
  res.setHeader('Set-Cookie', 'sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
  return { ok: true };
});
route('POST', /^\/api\/auth\/forgot$/, ({ b }) => {
  const u = db.users.find(x => x.e === String(b.email || '').trim().toLowerCase());
  if (u) {
    const t = rid(24);
    db.resets[sha(t)] = { uid: u.id, exp: now() + 30 * MIN };
    save();
    // ยังไม่ได้ตั้งค่า SMTP: ลิงก์จะแสดงในคอนโซลของเซิร์ฟเวอร์ (ห้ามใช้ในโปรดักชันโดยไม่มี SMTP)
    if (!process.env.SMTP_HOST) console.log(`[reset] ${u.e} → http://localhost:${PORT}/#reset=${t}`);
  }
  return { message: 'ถ้าอีเมลนี้มีในระบบ เราได้ส่งลิงก์รีเซ็ตรหัสผ่านให้แล้ว' };
});
route('POST', /^\/api\/auth\/reset$/, ({ b }) => {
  const h = sha(String(b.token || '')), r = db.resets[h];
  if (!r || r.exp < now()) fail(400, 'ลิงก์รีเซ็ตไม่ถูกต้องหรือหมดอายุ');
  if (String(b.password || '').length < 8) fail(400, 'รหัสผ่านต้องอย่างน้อย 8 ตัวอักษร');
  const u = db.users.find(x => x.id === r.uid) || fail(400, 'ไม่พบผู้ใช้');
  u.pw = hashPw(b.password);
  delete db.resets[h];
  dropSessions(u.id);
  save();
  return { ok: true };
});
route('GET', /^\/api\/youtube$/, ({ url }) => videoInfo(parseYT(url.searchParams.get('url'))));
route('POST', /^\/api\/keys\/activate$/, ({ me, b, dev }) => activate(needUser(me), b.code, dev));
route('POST', /^\/api\/jobs$/, ({ me, b, dev }) => createJob(needUser(me), b, dev));
route('GET', /^\/api\/jobs$/, ({ me }) => ({ jobs: db.jobs.filter(j => j.userId === needUser(me).id).slice(0, 100) }));

route('GET', /^\/api\/admin\/overview$/, ({ me }) => {
  needAdmin(me);
  const hrs = db.jobs.reduce((a, j) => a + j.durationSec, 0) / 3600;
  return { members: db.users.length, keysTotal: db.keys.length, keysActive: db.keys.filter(k => keyStatus(k) === 'active').length, keysExpired: db.keys.filter(k => keyStatus(k) === 'expired').length, translations: db.jobs.length, hours: +hrs.toFixed(3), aiCostUsd: +(hrs * 0.5).toFixed(2) };
});
route('GET', /^\/api\/admin\/keys$/, ({ me }) => {
  needAdmin(me);
  return { keys: db.keys.map(k => ({ ...keyView(k), planId: k.planId || null, code: decCode(k.enc), createdAt: k.createdAt, ownerName: (db.users.find(u => u.id === k.ownerId) || {}).u || null })) };
});
route('POST', /^\/api\/admin\/keys$/, ({ me, b }) => ({ codes: makeKeys(needAdmin(me), b) }));
route('PATCH', /^\/api\/admin\/keys\/([\w-]+)$/, ({ me, b, m }) => patchKey(needAdmin(me), m[1], b));
route('DELETE', /^\/api\/admin\/keys\/([\w-]+)$/, ({ me, m }) => {
  needAdmin(me);
  const k = db.keys.find(x => x.id === m[1]) || fail(404, 'ไม่พบ Key');
  for (const o of db.orders) if (o.keyId === k.id && o.status === 'pending') o.status = 'cancelled';
  db.keys = db.keys.filter(x => x !== k);
  audit(me, 'ลบ Key', k.prefix);
  save();
  return { ok: true };
});
route('GET', /^\/api\/admin\/users$/, ({ me }) => {
  needAdmin(me);
  return { users: db.users.map(u => ({ ...pubUser(u), createdAt: u.createdAt, keys: db.keys.filter(k => k.ownerId === u.id).length })) };
});
route('PATCH', /^\/api\/admin\/users\/([\w-]+)$/, ({ me, b, m }) => patchUser(needAdmin(me), m[1], b));
route('PATCH', /^\/api\/admin\/settings$/, ({ me, b }) => {
  needAdmin(me);
  if (typeof b.reg === 'boolean') db.settings.reg = b.reg;
  if (typeof b.maint === 'boolean') db.settings.maint = b.maint;
  if (b.bank && typeof b.bank === 'object') {
    const cur = db.settings.bank || {}, x = b.bank;
    let logo = cur.logo || null;
    if (x.logo === null) logo = null;
    else if (x.logo !== undefined) { if (typeof x.logo !== 'string' || x.logo.length > 400000 || !IMG_RX.test(x.logo)) fail(400, 'รูปโลโก้ไม่ถูกต้องหรือใหญ่เกินไป'); logo = x.logo; }
    db.settings.bank = {
      bank: x.bank !== undefined ? String(x.bank || '').trim().slice(0, 60) : cur.bank,
      holder: x.holder !== undefined ? String(x.holder || '').trim().slice(0, 80) : cur.holder,
      no: x.no !== undefined ? String(x.no || '').replace(/[^0-9-]/g, '').slice(0, 20) : cur.no,
      logo };
  }
  audit(me, 'ตั้งค่าระบบ', `reg=${db.settings.reg} maint=${db.settings.maint}`);
  save();
  return db.settings;
});
route('POST', /^\/api\/admin\/unlock$/, ({ req, me, b }) => {
  if (!isAdmin(me)) fail(403, 'บัญชีนี้ไม่มีสิทธิ์แอดมิน');
  if (blocked('admincode')) fail(429, 'ลองรหัสโหมดแอดมินบ่อยเกินไป กรุณารอ 15 นาที');
  if (String(b.code || '') !== ADMIN_CODE) { failedAt('admincode'); fail(403, 'รหัสโหมดแอดมินไม่ถูกต้อง'); }
  attempts.delete('admincode');
  db.sessions[sha(cookieOf(req))].admin = true;
  audit(me, 'เข้าโหมดแอดมิน');
  save();
  return { adminMode: true };
});
route('POST', /^\/api\/admin\/lock$/, ({ req }) => {
  const s = db.sessions[sha(cookieOf(req) || '')];
  if (s) delete s.admin;
  save();
  return { ok: true };
});
const IMG_RX = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
route('PATCH', /^\/api\/admin\/branding$/, ({ me, b }) => {
  needAdmin(me);
  for (const k of ['logo', 'cover']) {
    if (!(k in b)) continue;
    if (b[k] !== null && (typeof b[k] !== 'string' || b[k].length > (k === 'logo' ? 400000 : 600000) || !IMG_RX.test(b[k]))) fail(400, 'รูปไม่ถูกต้องหรือใหญ่เกินไป');
    db.settings.branding[k] = b[k];
  }
  audit(me, 'อัปเดตหน้าตาเว็บ', Object.keys(b).join(', '));
  save();
  return db.settings;
});
route('GET', /^\/api\/admin\/logs$/, ({ me }) => { needAdmin(me); return { logs: db.logs.slice(0, 100) }; });

// ---------- ร้านค้า: แพ็กเกจ + คำสั่งซื้อ (ชำระเงินด้วยการโอน แอดมินยืนยันเอง)
const planView = p => ({ id: p.id, name: p.name, price: p.price, details: p.details, active: p.active, tpl: p.tpl, image: p.image || null, keyCount: db.keys.filter(k => k.planId === p.id).length, stock: db.keys.filter(k => k.planId === p.id && k.status === 'active' && !k.ownerId && !k.reservedFor && !k.activatedAt).length });
const orderView = o => { const k = db.keys.find(x => x.id === o.keyId), u = db.users.find(x => x.id === o.userId); return { id: o.id, planName: o.planName, price: o.price, status: o.status, createdAt: o.createdAt, paidAt: o.paidAt || null, userName: u ? u.u : '', code: o.status === 'paid' && k ? decCode(k.enc) : null }; };
function setOrderStatus(o, st) {
  const k = db.keys.find(x => x.id === o.keyId);
  o.status = st;
  if (st === 'paid') o.paidAt = now();
  if (st === 'cancelled' && k && k.reservedFor === o.id) k.reservedFor = null;
}
function planFromBody(p, b) {
  if (b.name !== undefined) { const n = String(b.name).trim().slice(0, 40); if (!n) fail(400, 'กรุณาใส่ชื่อแพ็กเกจ'); p.name = n; }
  if (b.price !== undefined) p.price = clamp(b.price, 1, 100000, p.price || 1);
  if (b.details !== undefined) p.details = (Array.isArray(b.details) ? b.details : String(b.details).split('\n')).map(x => String(x).trim().slice(0, 200)).filter(Boolean).slice(0, 30);
  if (b.active !== undefined) p.active = !!b.active;
  if (b.image !== undefined) {
    if (b.image === null) p.image = null;
    else { if (typeof b.image !== 'string' || b.image.length > 600000 || !IMG_RX.test(b.image)) fail(400, 'รูปไม่ถูกต้องหรือใหญ่เกินไป'); p.image = b.image; }
  }
  if (b.tpl) p.tpl = { minutes: clamp(b.tpl.minutes, 0, 2628000, 0), maxDevices: clamp(b.tpl.maxDevices, 1, 10, 1), maxVideos: clamp(b.tpl.maxVideos, 1, 10000, 10), maxMinutes: clamp(b.tpl.maxMinutes, 1, 100000, 60) };
  return p;
}
route('GET', /^\/api\/shop$/, ({ me }) => ({ plans: db.plans.filter(p => p.active).map(planView), bank: db.settings.bank, orders: me ? db.orders.filter(o => o.userId === me.id).slice(0, 20).map(orderView) : [] }));
route('POST', /^\/api\/shop\/orders$/, ({ me, b }) => {
  const u = needUser(me);
  const pl = db.plans.find(p => p.id === String(b.planId) && p.active) || fail(404, 'ไม่พบแพ็กเกจนี้');
  if (db.orders.some(o => o.userId === u.id && o.status === 'pending')) fail(409, 'มีคำสั่งซื้อที่รอชำระอยู่แล้ว กรุณารอให้แอดมินยืนยันก่อน');
  const k = db.keys.find(x => x.planId === pl.id && x.status === 'active' && !x.ownerId && !x.reservedFor && !x.activatedAt) || fail(409, 'แพ็กเกจนี้หมดชั่วคราว');
  const o = { id: rid(6), userId: u.id, planId: pl.id, planName: pl.name, price: pl.price, keyId: k.id, status: 'pending', createdAt: now(), paidAt: null };
  k.reservedFor = o.id; db.orders.unshift(o); audit(u, 'สั่งซื้อแพ็กเกจ', `${pl.name} ${pl.price} บาท`); save();
  return orderView(o);
});
route('POST', /^\/api\/shop\/orders\/([\w-]+)\/cancel$/, ({ me, m }) => {
  const u = needUser(me), o = db.orders.find(x => x.id === m[1] && x.userId === u.id) || fail(404, 'ไม่พบคำสั่งซื้อ');
  if (o.status !== 'pending') fail(400, 'ยกเลิกได้เฉพาะคำสั่งซื้อที่รอชำระ');
  setOrderStatus(o, 'cancelled'); audit(u, 'ยกเลิกคำสั่งซื้อ', o.planName); save();
  return orderView(o);
});
route('GET', /^\/api\/admin\/plans$/, ({ me }) => { needAdmin(me); return { plans: db.plans.map(planView) }; });
route('POST', /^\/api\/admin\/plans$/, ({ me, b }) => {
  const a = needAdmin(me), p = planFromBody({ id: rid(4), details: [], active: true, createdAt: now() }, b);
  if (!p.name) fail(400, 'กรุณาใส่ชื่อแพ็กเกจ');
  db.plans.push(p); audit(a, 'สร้างแพ็กเกจ', p.name); save();
  return planView(p);
});
route('PATCH', /^\/api\/admin\/plans\/([\w-]+)$/, ({ me, b, m }) => {
  const a = needAdmin(me), p = db.plans.find(x => x.id === m[1]) || fail(404, 'ไม่พบแพ็กเกจ');
  planFromBody(p, b); audit(a, 'แก้ไขแพ็กเกจ', p.name); save();
  return planView(p);
});
route('DELETE', /^\/api\/admin\/plans\/([\w-]+)$/, ({ me, m }) => {
  const a = needAdmin(me), p = db.plans.find(x => x.id === m[1]) || fail(404, 'ไม่พบแพ็กเกจ');
  const ids = new Set(db.keys.filter(k => k.planId === p.id).map(k => k.id));
  for (const o of db.orders) if (o.planId === p.id && o.status === 'pending') o.status = 'cancelled';
  db.keys = db.keys.filter(k => !ids.has(k.id));
  db.plans = db.plans.filter(x => x !== p);
  audit(a, 'ลบแพ็กเกจ', `${p.name} (ลบคีย์ ${ids.size} ดอก)`); save();
  return { ok: true, keysRemoved: ids.size };
});
route('GET', /^\/api\/admin\/orders$/, ({ me }) => { needAdmin(me); return { orders: db.orders.slice(0, 200).map(orderView) }; });
route('PATCH', /^\/api\/admin\/orders\/([\w-]+)$/, ({ me, b, m }) => {
  const a = needAdmin(me), o = db.orders.find(x => x.id === m[1]) || fail(404, 'ไม่พบคำสั่งซื้อ');
  if (o.status !== 'pending') fail(400, 'คำสั่งซื้อนี้ดำเนินการแล้ว');
  if (!['paid', 'cancelled'].includes(b.status)) fail(400, 'สถานะไม่ถูกต้อง');
  setOrderStatus(o, b.status); audit(a, b.status === 'paid' ? 'ยืนยันการชำระ' : 'ยกเลิกคำสั่งซื้อ', `${o.planName} · ${o.id}`); save();
  return orderView(o);
});

// ---------- HTTP plumbing
function readBody(req) {
  return new Promise((resolve, reject) => {
    let s = '';
    req.on('data', c => { s += c; if (s.length > 3e6) { reject(new HttpError(413, 'ข้อมูลใหญ่เกินไป')); req.destroy(); } });
    req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch { reject(new HttpError(400, 'รูปแบบ JSON ไม่ถูกต้อง')); } });
  });
}
const json = (res, code, data) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };
async function api(req, res, url) {
  const ctx = { req, res, url, me: sessionUser(req), dev: String(req.headers['x-device'] || '').slice(0, 64), b: {}, m: null };
  const hit = ROUTES.find(r => r.method === req.method && (ctx.m = r.re.exec(url.pathname)));
  if (!hit) fail(404, 'ไม่พบ API นี้');
  if (req.method !== 'GET' && !(req.headers['content-type'] || '').includes('application/json')) fail(415, 'ต้องส่งข้อมูลเป็น application/json');
  if (!isAdmin(ctx.me) && db.settings.maint && !/^\/api\/(auth\/|me$)/.test(url.pathname)) fail(503, 'ระบบปิดปรับปรุงชั่วคราว');
  if (req.method === 'POST' || req.method === 'PATCH') ctx.b = await readBody(req);
  json(res, 200, (await hit.fn(ctx)) ?? { ok: true });
}
function serveStatic(res, pathname) {
  const file = path.normalize(path.join(PUBLIC, pathname === '/' ? 'index.html' : pathname));
  if (!file.startsWith(PUBLIC + path.sep)) return json(res, 404, { error: 'ไม่พบหน้านี้' });
  fs.readFile(file, (err, data) => {
    if (err) return json(res, 404, { error: 'ไม่พบหน้านี้' });
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}

http.createServer(async (req, res) => {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) await api(req, res, url);
    else serveStatic(res, url.pathname);
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    json(res, e instanceof HttpError ? e.code : 500, { error: e instanceof HttpError ? e.message : 'เกิดข้อผิดพลาดภายในระบบ' });
  }
}).listen(PORT, () => console.log(`Lucifer AI Translator → http://localhost:${PORT}  (provider: ${PROVIDER})`));
