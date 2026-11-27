'use strict';
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const DID = localStorage.getItem('did') || (localStorage.setItem('did', Date.now().toString(36) + Math.random().toString(36).slice(2)), localStorage.getItem('did'));

const LANG = { auto: 'ตรวจจับอัตโนมัติ', th: 'ไทย', en: 'อังกฤษ', ja: 'ญี่ปุ่น', zh: 'จีน', ko: 'เกาหลี', vi: 'เวียดนาม', id: 'อินโดนีเซีย', es: 'สเปน', fr: 'ฝรั่งเศส', de: 'เยอรมัน' };
const DUR = [[60, '1 ชั่วโมง'], [1440, '1 วัน'], [10080, '7 วัน'], [43200, '30 วัน'], [129600, '90 วัน'], [0, 'Lifetime']];
const STAGES = ['กำลังโหลดวิดีโอ', 'กำลังสร้าง Transcript', 'กำลังแปลข้อความ', 'กำลังสร้างเสียงพากย์', 'กำลังซิงค์เสียง'];
const S = { me: null, key: null, keyLatest: null, shop: null, shopLoading: false, payOrder: null, settings: {}, jobs: [], info: null, url: '', src: 'auto', tgt: 'th', auto: false, busy: false, err: null, cur: null, pos: 0, playing: false, rate: 1, dub: true, subOn: true, ad: null, adErr: null, adLoading: false, tab: 'overview', codes: null, mode: 'login' };
let keyAt = 0, last = 0, curSeg = -9;

// ---------- Utils
const fmtT = s => { s = Math.max(0, Math.floor(s || 0)); return [s / 3600 | 0, (s % 3600) / 60 | 0, s % 60].map(n => String(n).padStart(2, '0')).join(':'); };
const dt = t => new Date(t).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' });
const dtFull = t => t ? new Date(t).toLocaleString('th-TH', { dateStyle: 'long', timeStyle: 'medium' }) : '—';
const remain = () => (S.key && S.key.remainingSec != null) ? Math.max(0, S.key.remainingSec - (Date.now() - keyAt) / 1000) : null;
const keyTime = () => !S.key ? '—' : remain() == null ? '∞' : fmtT(remain());
const rpct = () => { const r = remain(), d = S.key && S.key.durationSec; return (r == null || !d) ? null : Math.max(0, Math.min(100, r / d * 100)); };
const isAdm = () => !!S.me && (S.me.role === 'Admin' || S.me.role === 'Super Admin');
const route = () => { const r = location.hash.slice(1) || 'dash'; return (r === 'admin' && !(isAdm() && S.adminMode)) || !PAGE_KEYS.has(r) ? 'dash' : r; };
const opts = (list, val) => list.map(k => `<option value="${k}" ${k === val ? 'selected' : ''}>${LANG[k]}</option>`).join('');
async function api(method, path, body) {
  const r = await fetch(path, { method, headers: { 'Content-Type': 'application/json', 'X-Device': DID }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'เกิดข้อผิดพลาด');
  return d;
}
function toast(msg, bad) {
  const t = $('#toast');
  t.textContent = msg; t.className = 'toast' + (bad ? ' bad' : '');
  clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.add('hidden'), 3000);
}
async function run(fn) { try { await fn(); } catch (e) { toast(e.message, true); } render(); }

// ---------- Data
async function boot() {
  const d = await api('GET', '/api/me');
  Object.assign(S, { me: d.user, key: d.key, keyLatest: d.keyLatest, settings: d.settings, mock: d.mock, adminMode: !!d.adminMode });
  keyAt = Date.now();
  S.jobs = S.me ? (await api('GET', '/api/jobs')).jobs : [];
  render();
}
async function loadAdmin() {
  const [ov, ks, us, lg, pl, od] = await Promise.all(['overview', 'keys', 'users', 'logs', 'plans', 'orders'].map(x => api('GET', `/api/admin/${x}`)));
  Object.assign(S, { ad: { ov, keys: ks.keys, users: us.users, logs: lg.logs, plans: pl.plans, orders: od.orders }, adErr: null });
}
async function startJob() {
  if (S.busy) return;
  S.busy = true; S.err = null; render();
  let i = 0;
  const tick = setInterval(() => { i = Math.min(i + 1, STAGES.length - 1); const el = $('#stg'); if (el) el.textContent = STAGES[i]; }, 1800);
  try {
    const job = await api('POST', '/api/jobs', { url: S.url, src: S.src, tgt: S.tgt });
    S.cur = job; S.jobs.unshift(job); S.pos = 0; S.playing = false; curSeg = -9;
    const d = await api('GET', '/api/me'); S.key = d.key; S.keyLatest = d.keyLatest; keyAt = Date.now();
    toast('สร้างคำแปลสำเร็จ');
  } catch (e) { S.err = e.message; toast(e.message, true); }
  finally { clearInterval(tick); S.busy = false; render(); }
}
async function toDataUrl(file, maxW, mime, maxLen) {
  // ใช้ data: URL แทน blob: เพราะ CSP ของเซิร์ฟเวอร์อนุญาตเฉพาะ data:
  const url = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(new Error('อ่านไฟล์รูปไม่ได้')); r.readAsDataURL(file); });
  {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('อ่านไฟล์รูปไม่ได้')); i.src = url; });
    const s = Math.min(1, maxW / img.width), c = document.createElement('canvas');
    c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const data = c.toDataURL(mime, 0.86);
    if (data.length > maxLen) throw new Error('รูปยังใหญ่เกินไป ลองใช้รูปที่เล็กลง');
    return data;
  }
}
function downloadSrt(j) {
  const ts = s => `${fmtT(s)},${String(Math.round(s % 1 * 1000)).padStart(3, '0')}`;
  const txt = j.segments.map((s, i) => `${i + 1}\n${ts(s.start)} --> ${ts(s.end)}\n${s.text}`).join('\n\n') + '\n';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([txt], { type: 'text/plain;charset=utf-8' }));
  a.download = `${j.videoId}-th.srt`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
}

// ---------- Playback: timeline ขับด้วยเวลาจริง (requestAnimationFrame) ไม่ใช้ setTimeout
function setPlaying(on) {
  if (on && S.cur && S.pos >= S.cur.durationSec) S.pos = 0;
  S.playing = on; curSeg = -9;
  if (!on) window.speechSynthesis?.cancel();
  paint();
}
function speak(seg) {
  window.speechSynthesis?.cancel(); // ห้ามเสียงซ้อน
  if (!seg || !S.playing || !S.dub || !window.speechSynthesis) return;
  const u = new SpeechSynthesisUtterance(seg.text);
  const v = speechSynthesis.getVoices().find(x => /^th/i.test(x.lang));
  if (v) u.voice = v;
  u.lang = 'th-TH'; u.rate = S.rate;
  speechSynthesis.speak(u);
}
function paint(i = -1) {
  const b = $('#pbtn');
  if (!b || !S.cur) return;
  b.textContent = S.playing ? '❚❚' : '▶';
  $('#tm').textContent = `${fmtT(S.pos)} / ${fmtT(S.cur.durationSec)}`;
  $('#seek').value = S.pos;
  $('#sub').textContent = S.subOn && i >= 0 ? S.cur.segments[i].text : '';
}
function loop(t) {
  const j = S.cur;
  if (S.playing) S.pos += (t - last) / 1000 * S.rate;
  last = t;
  if (j && S.playing && S.pos >= j.durationSec) { S.pos = j.durationSec; setPlaying(false); }
  if (j) {
    const i = j.segments.findIndex(s => S.pos >= s.start && S.pos < s.end);
    if (i !== curSeg) { curSeg = i; speak(j.segments[i]); document.querySelectorAll('.seg').forEach((el, k) => el.classList.toggle('on', k === i)); }
    paint(i);
  }
  requestAnimationFrame(loop);
}

// ---------- Views
function authView(mode) {
  const tok = location.hash.slice(7);
  const head = `<div class="center" style="margin-bottom:20px">${brandHTML(true)}<p class="muted">แปลวิดีโอ YouTube เป็นภาษาไทยพร้อมพากย์ AI</p></div>`;
  const body = mode === 'reset'
    ? `<label class="lbl">รหัสผ่านใหม่ (อย่างน้อย 8 ตัว)</label><input id="np" type="password"><button class="btn wide" data-act="reset" data-tok="${esc(tok)}">บันทึกรหัสผ่านใหม่</button>`
    : mode === 'forgot'
    ? `<label class="lbl">อีเมล</label><input id="fe" type="email"><button class="btn wide" data-act="forgot">ส่งลิงก์รีเซ็ตรหัสผ่าน</button><p class="center" style="margin-top:14px"><button class="link" data-act="mode" data-m="login">← กลับไปเข้าสู่ระบบ</button></p>`
    : mode === 'register'
    ? `<label class="lbl">Username</label><input id="ru" autocomplete="username"><label class="lbl">อีเมล</label><input id="re" type="email"><label class="lbl">รหัสผ่าน (อย่างน้อย 8 ตัว)</label><input id="rp" type="password" autocomplete="new-password"><button class="btn wide" data-act="register">สมัครสมาชิก</button><p class="center muted" style="margin-top:14px">มีบัญชีแล้ว? <button class="link" data-act="mode" data-m="login">เข้าสู่ระบบ</button></p>`
    : `<label class="lbl">อีเมลหรือ Username</label><input id="li" autocomplete="username"><label class="lbl">รหัสผ่าน</label><input id="lp" type="password" autocomplete="current-password"><button class="btn wide" data-act="login">เข้าสู่ระบบ</button><div class="row sp" style="margin-top:14px"><button class="link" data-act="mode" data-m="register">ยังไม่มีบัญชี? สมัครสมาชิก</button><button class="link" data-act="mode" data-m="forgot">ลืมรหัสผ่าน?</button></div>`;
  const cv = (S.settings.branding || {}).cover;
  return `<div class="auth"${cv ? ` style="background-image:linear-gradient(rgba(7,6,13,.72),rgba(7,6,13,.94)),url('${esc(cv)}');background-size:cover;background-position:center"` : ''}><div class="card">${head}${body}</div></div>`;
}
function renderDrawer(r) {
  const items = [['dash', '🏠', 'แดชบอร์ด'], ['tr', '🎬', 'แปลวิดีโอ'], ['hist', '🗂️', 'ประวัติการแปล'], ['keys', '🔑', 'คีย์ใช้งาน'], ['usage', '⏱️', 'เวลาการใช้งาน'], ['acc', '⚙️', 'ตั้งค่าบัญชี']];
  if (isAdm() && S.adminMode) items.push(['admin', '🛡️', 'Admin Dashboard']);
  $('#drawer').innerHTML = `<div class="dbrand">${brandHTML()}</div>` + items.map(([p, i, t]) => `<button class="nav ${r === p ? 'on' : ''}" data-act="go" data-p="${p}"><span class="ni">${ICON[NI[p]]}</span>${t}</button>`).join('')
    + `<button class="nav danger" data-act="logout"><span class="ni">${ICON.logout}</span>ออกจากระบบ</button>`;
}
const NI = { dash: 'home', tr: 'play', hist: 'hist', keys: 'key', shop: 'bag', usage: 'clock', acc: 'gear', admin: 'shield' };
const svgI = g => `<svg viewBox="0 0 48 48" aria-hidden="true"><rect x="3" y="3" width="42" height="42" rx="14" fill="url(#gT)" filter="url(#fSh)"/><rect x="3" y="3" width="42" height="21" rx="14" fill="url(#gG)"/>${g}</svg>`;
const SW = g => `<g fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">${g}</g>`;
const ICON = {
  bell: svgI('<path fill="#fff" d="M24 12.5c-4.6 0-7.8 3.4-7.8 8.1v5.2l-2.6 3.6c-.4.6 0 1.4.7 1.4h19.4c.7 0 1.1-.8.7-1.4l-2.6-3.6v-5.2c0-4.7-3.2-8.1-7.8-8.1z"/><circle fill="#fff" cx="24" cy="35" r="2.6"/>'),
  home: svgI(SW('<path d="M14 23.5 24 15l10 8.5V33h-6.5v-6h-7v6H14z"/>')),
  play: svgI('<rect x="12" y="13" width="24" height="22" rx="6" fill="#fff"/><path d="M21 19v10l8-5z" fill="#7c3aed"/>'),
  hist: svgI(SW('<rect x="14" y="13" width="20" height="22" rx="4"/><path d="M19 19h10M19 24h10M19 29h6"/>')),
  key: svgI(SW('<circle cx="19" cy="24" r="4.5"/><path d="M23.5 24H34M30 24v4M34 24v3"/>')),
  clock: svgI(SW('<circle cx="24" cy="24" r="10"/><path d="M24 18v6.5l4 2.5"/>')),
  gear: svgI(SW('<circle cx="24" cy="24" r="4"/><circle cx="24" cy="24" r="9.5" stroke-dasharray="3.2 3.1" stroke-width="5"/>')),
  shield: svgI(SW('<path d="M24 13l9 3.5v6.8c0 5.4-3.8 9.6-9 11.7-5.2-2.1-9-6.3-9-11.7v-6.8z"/><path d="M20 24l3 3 5-6"/>')),
  logout: svgI(SW('<path d="M21 15h-5.5v18H21"/><path d="M24 24h11M31 20l4 4-4 4"/>')),
  bag: svgI(SW('<path d="M16 19h16l-1 14H17z"/><path d="M20 19v-2.5a4 4 0 0 1 8 0V19"/>')),
};
const brandHTML = big => {
  const b = (S.settings && S.settings.branding) || {};
  if (big) return `<div class="bigb">${b.logo ? `<img class="logo-img big" src="${esc(b.logo)}" alt="">` : `<span class="logo big">L</span><h1 class="name-big">Lucifer AI Translator</h1>`}</div>`;
  return b.logo ? `<img class="logo-img" src="${esc(b.logo)}" alt="">` : `<span class="logo">L</span><span class="bt">Lucifer AI Translator</span>`;
};
const hero = () => {
  const cv = (S.settings.branding || {}).cover;
  return `<div class="hero"${cv ? ` style="background-image:linear-gradient(120deg,rgba(7,6,13,.2),rgba(7,6,13,.85)),url('${esc(cv)}')"` : ''}><div class="hero-ic">${ICON.play}</div><div><b>แปลวิดีโอเป็นภาษาไทยพร้อมพากย์ AI</b><small>วางลิงก์ YouTube แล้วเริ่มได้เลย</small></div></div>`;
};
const brandAdmin = () => {
  const b = S.settings.branding || {};
  const slot = (k, label, hint) => `<div class="card"><b>${label}</b><p class="muted">${hint}</p>${b[k] ? `<img class="prev ${k}" src="${esc(b[k])}" alt="">` : '<div class="empty">ยังไม่ได้ตั้งค่า</div>'}<div class="row" style="margin-top:12px"><label class="btn sm" style="cursor:pointer">อัปโหลดรูป<input type="file" accept="image/*" data-up="${k}" hidden></label>${b[k] ? `<button class="btn ghost sm" data-act="brandclear" data-k="${k}">ลบรูป</button>` : ''}</div></div>`;
  return slot('logo', 'โลโก้เว็บ', 'แสดงแทนชื่อเว็บทุกจุด เช่น หัวเว็บ เมนู และหน้าเข้าสู่ระบบ ควรเป็นรูปจัตุรัสหรือพื้นหลังโปร่งใส') + slot('cover', 'ปกเว็บ', 'แสดงเป็นภาพหน้าแดชบอร์ดและพื้นหลังหน้าเข้าสู่ระบบ ควรเป็นรูปแนวนอน');
};
const ORD = { pending: 'รอชำระ', paid: 'ชำระแล้ว', cancelled: 'ยกเลิก' };
function keyRow(k) { return `<tr><td class="mono" style="word-break:break-all">${esc(k.code || k.prefix)}<br>${k.code ? `<button class="btn ghost sm" data-act="copykey" data-code="${esc(k.code)}" style="margin-top:6px">คัดลอกคีย์</button>` : '<small class="muted">สร้างก่อนอัปเดต ไม่มีรหัสเต็ม</small>'}<br><small class="muted">${esc(k.label)}</small></td><td>${k.durationSec ? k.durationSec / 60 + ' นาที' : 'Lifetime'}<br><small class="muted">${esc(k.ownerName || 'ยังไม่มีเจ้าของ')}</small><br><small class="muted">ใส่เมื่อ: ${dtFull(k.activatedAt)}</small></td><td>${k.usedVideos}/${k.maxVideos} วิดีโอ<br><small class="muted">${k.devices}/${k.maxDevices} เครื่อง</small></td><td><span class="badge ${k.status === 'active' ? 'ok' : 'bad'}">${k.status}</span></td><td style="white-space:nowrap"><button class="btn ghost sm" data-act="ktoggle" data-id="${k.id}" data-st="${k.status}">${k.status === 'suspended' ? 'เปิด' : 'ระงับ'}</button> <button class="btn ghost sm" data-act="kreset" data-id="${k.id}">รีเซ็ตเวลา</button> <button class="btn red sm" data-act="kdel" data-id="${k.id}">${S.armedKey === k.id ? 'กดอีกครั้งเพื่อยืนยัน' : 'ลบ'}</button></td></tr>`; }
function keyGroups() {
  const plans = S.ad.plans || [];
  const group = (title, sub, list) => `<div class="card"><b>${title}</b><p class="muted">${sub}</p>${list.length ? `<div class="tw"><table><tr><th>Key</th><th>ประเภท</th><th>การใช้งาน</th><th>สถานะ</th><th></th></tr>${list.map(keyRow).join('')}</table></div>` : '<p class="muted">ยังไม่มีคีย์ในราคานี้</p>'}</div>`;
  const out = plans.map(p => group(`${esc(p.name)} · ${p.price} บาท`, `คีย์ ${p.keyCount} ดอก · พร้อมขาย ${p.stock} ดอก`, S.ad.keys.filter(k => k.planId === p.id)));
  const orphan = S.ad.keys.filter(k => !k.planId || !plans.some(p => p.id === k.planId));
  if (orphan.length) out.push(group('ไม่มีแพ็กเกจ', 'คีย์เก่าที่ไม่ได้ผูกกับแพ็กเกจ', orphan));
  return out.join('') || '<div class="card empty">ยังไม่มีคีย์</div>';
}

const KSTAT = { active: ['ok', 'Active'], unused: ['', 'ยังไม่เปิดใช้'], expired: ['bad', 'หมดอายุแล้ว'], suspended: ['bad', 'ถูกระงับ'] };
const KMSG = { expired: ['', 'คีย์นี้หมดอายุแล้ว ใส่คีย์ใหม่ที่เมนู "คีย์ใช้งาน" เพื่อเริ่มใช้งานต่อ'], suspended: ['err', 'คีย์นี้ถูกระงับโดยผู้ดูแลระบบ กรุณาติดต่อผู้ดูแลเพื่อขอข้อมูลเพิ่มเติม'] };
const keyCard = (k = S.keyLatest) => {
  if (!k) return '';
  const on = k.status === 'active', q = (u, m) => m ? Math.min(100, u / m * 100) : 0;
  const [cls, label] = KSTAT[k.status] || ['', k.status];
  const [mcls, msg] = KMSG[k.status] || [];
  const left = on ? keyTime() : k.status === 'expired' ? '00:00:00' : '—';
  return `<div class="card"><div class="row sp"><b>${esc(k.prefix)}</b><span class="badge ${cls}">${esc(label)}</span></div>
  <div style="margin-top:14px"><small class="muted">ใส่คีย์เมื่อ</small><div>${k.activatedAt ? dtFull(k.activatedAt) : 'ยังไม่ได้ใส่คีย์'}</div></div>
  <div style="margin-top:16px"><small class="muted">วิดีโอ ${k.usedVideos}/${k.maxVideos}</small><div class="bar"><i data-w="${q(k.usedVideos, k.maxVideos)}"></i></div></div>
  <div style="margin-top:12px"><small class="muted">เวลาแปลที่ใช้ ${fmtT(k.usedSec)} / ${k.maxMinutes} นาที</small><div class="bar"><i data-w="${q(k.usedSec, k.maxMinutes * 60)}"></i></div></div>
  ${on && k.durationSec ? `<div style="margin-top:14px"><small class="muted">เวลาคงเหลือ</small><div class="bar rbar"><i data-rbar></i></div></div>` : ''}
  <small class="muted" style="display:block;margin-top:12px">อุปกรณ์ที่ใช้ ${k.devices}/${k.maxDevices} เครื่อง</small>${msg ? `<div class="alert ${mcls}">${msg}</div>` : ''}</div>`;
};
const player = j => `<div class="card"><div class="screen"><img src="${esc(j.thumb)}" alt=""><div class="sub" id="sub"></div></div>
  ${j.mock ? '<div class="alert">โหมดตัวอย่าง: คำแปลและเวลาเป็นข้อความทดสอบ ยังไม่ใช่ผลจาก AI</div>' : ''}
  <div class="ctl"><button class="btn round" data-act="play" id="pbtn">▶</button><span class="mono" id="tm"></span><input type="range" id="seek" min="0" max="${j.durationSec}" step="0.1" value="${S.pos}"></div>
  <div class="ctl"><select data-s="rate" style="width:auto">${[0.5, 1, 1.25, 1.5, 2].map(r => `<option value="${r}" ${r === S.rate ? 'selected' : ''}>${r}x</option>`).join('')}</select>
  <label class="chk"><input type="checkbox" data-s="dub" ${S.dub ? 'checked' : ''}> เสียงพากย์ไทย</label>
  <label class="chk"><input type="checkbox" data-s="subOn" ${S.subOn ? 'checked' : ''}> Subtitle</label>
  <button class="btn ghost sm" data-act="srt" style="margin-left:auto">ดาวน์โหลด SRT</button></div>
  <div style="margin-top:12px">${j.segments.map((s, i) => `<div class="seg" data-act="seek" data-i="${i}"><span class="mono">${fmtT(s.start)}</span><span>${esc(s.text)}</span></div>`).join('')}</div></div>`;
const jobsTable = () => !S.jobs.length ? '<div class="empty">ยังไม่มีประวัติการแปล</div>'
  : `<div class="tw"><table><tr><th>วันที่</th><th>วิดีโอ</th><th>ภาษา</th><th>ความยาว</th><th></th></tr>${S.jobs.map((j, i) => `<tr><td>${dt(j.createdAt)}</td><td>${esc(j.title)}${j.mock ? ' <span class="badge">ตัวอย่าง</span>' : ''}</td><td>${LANG[j.src] || j.src} → ${LANG[j.tgt] || j.tgt}</td><td class="mono">${fmtT(j.durationSec)}</td><td><button class="btn ghost sm" data-act="histsrt" data-i="${i}">SRT</button> <button class="btn sm" data-act="openjob" data-i="${i}">เปิด</button></td></tr>`).join('')}</table></div>`;

const ADM = {
  overview: () => {
    const o = S.ad.ov;
    const cells = [['สมาชิก', o.members], ['Key Active', o.keysActive], ['Key ทั้งหมด', o.keysTotal], ['Key หมดอายุ', o.keysExpired], ['การแปล', o.translations], ['ชั่วโมงการแปล', o.hours]];
    return `<div class="stats">${cells.map(([l, v]) => `<div class="card stat"><small>${l}</small><b>${v}</b></div>`).join('')}<div class="card stat"><small>ค่า AI โดยประมาณ</small><b>$${o.aiCostUsd}</b><small>อัตราตัวอย่าง 0.5 USD/ชม.</small></div></div>`;
  },
  keys: () => `<div class="card"><b>${S.ad.plans.length ? 'สร้างคีย์จากแพ็กเกจ' : 'ยังไม่มีแพ็กเกจ'}</b><p class="muted">คีย์ทุกดอกต้องซื้อจากแพ็กเกจ จึงต้องเพิ่มแพ็กเกจก่อน แล้วไปที่แท็บ "แพ็กเกจ" กด "สร้างคีย์ให้แพ็กเกจนี้"</p></div>
   ${keyGroups()}`,
  users: () => `<div class="card tw"><table><tr><th>ผู้ใช้</th><th>สิทธิ์</th><th>สถานะ</th></tr>${S.ad.users.map(u => `<tr><td><b>${esc(u.u)}</b><br><small class="muted">${esc(u.e)} · ${u.keys} คีย์</small></td><td><select data-role="${u.id}" style="width:auto;padding:8px 10px" ${S.me.role === 'Super Admin' && u.id !== S.me.id ? '' : 'disabled'}>${['User', 'Moderator', 'Admin', 'Super Admin'].map(r => `<option ${r === u.role ? 'selected' : ''}>${r}</option>`).join('')}</select></td><td><button class="btn sm ${u.status === 'active' ? 'red' : ''}" data-act="utoggle" data-id="${u.id}" data-st="${u.status}" ${u.id === S.me.id ? 'disabled' : ''}>${u.status === 'active' ? 'ระงับ' : 'ปลดระงับ'}</button></td></tr>`).join('')}</table></div>`,
  settings: () => `<div class="card"><div class="row sp"><div><b>เปิดรับสมัครสมาชิก</b><p class="muted">ปิดเพื่อหยุดการสร้างบัญชีใหม่</p></div><button class="sw ${S.settings.reg ? 'on' : ''}" data-act="setting" data-k="reg" aria-label="เปิดรับสมัครสมาชิก"></button></div></div>
    <div class="card"><div class="row sp"><div><b>Maintenance Mode</b><p class="muted">ปิดระบบชั่วคราว ยกเว้น Admin</p></div><button class="sw ${S.settings.maint ? 'on' : ''}" data-act="setting" data-k="maint" aria-label="Maintenance Mode"></button></div></div>
    <div class="card"><b>บัญชีรับโอนเงิน</b><p class="muted">แสดงให้ผู้ซื้อเมื่อสั่งซื้อสินค้า</p><label class="lbl">ธนาคาร</label><input id="bk-bank" value="${esc((S.settings.bank || {}).bank || '')}"><label class="lbl">ชื่อบัญชี</label><input id="bk-holder" value="${esc((S.settings.bank || {}).holder || '')}"><label class="lbl">เลขที่บัญชี</label><input id="bk-no" inputmode="numeric" value="${esc((S.settings.bank || {}).no || '')}">
    <label class="lbl">โลโก้ / รูปในหน้าชำระเงิน</label>
    <div class="pimgrow">${(S.settings.bank || {}).logo ? `<img class="bank-logo-prev" src="${esc(S.settings.bank.logo)}" alt="">` : '<div class="pimg pimg-empty">ยังไม่มีโลโก้</div>'}
    <div class="row mt"><label class="btn ghost sm filebtn">อัปโหลด/เปลี่ยนโลโก้<input type="file" accept="image/*" data-up-bank="logo" hidden></label>${(S.settings.bank || {}).logo ? '<button class="btn ghost sm" data-act="banklogoclear">ลบโลโก้</button>' : ''}</div></div>
    <button class="btn sm mt" data-act="savepay">บันทึกบัญชี</button></div>`,
  brand: () => brandAdmin(),
  plans: () => `<div class="card"><b>เพิ่มแพ็กเกจใหม่</b>
    <label class="lbl">ชื่อแพ็กเกจ</label><input id="np-name" maxlength="40">
    <label class="lbl">ราคา (บาท)</label><input id="np-price" type="number" min="1" value="49">
    <label class="lbl">รายละเอียด (บรรทัดละ 1 ข้อ)</label><textarea id="np-details" rows="3"></textarea>
    <label class="lbl">โควตาของคีย์ในแพ็กเกจนี้</label>
    <div class="mini"><div><small class="muted">ระยะเวลา (นาที, 0 = Lifetime)</small><input id="np-min" type="number" min="0" value="43200"></div><div><small class="muted">เครื่องสูงสุด</small><input id="np-dev" type="number" min="1" max="10" value="1"></div><div><small class="muted">วิดีโอสูงสุด</small><input id="np-vid" type="number" min="1" value="10"></div><div><small class="muted">นาทีสูงสุดต่อวิดีโอ</small><input id="np-q" type="number" min="1" value="60"></div></div>
    <button class="btn wide mt" data-act="newplan">เพิ่มแพ็กเกจ</button>
    <p class="muted">หลังเพิ่มแล้ว ให้กด "สร้างคีย์ให้แพ็กเกจนี้" ในการ์ดด้านล่าง คีย์จะขึ้นในแท็บ Key ทันที</p></div>
    ${S.ad.plans.map(planCfg).join('') || '<div class="card empty">ยังไม่มีแพ็กเกจ</div>'}`,
  orders: () => `<div class="card tw"><table><tr><th>เวลา</th><th>ผู้ซื้อ</th><th>แพ็กเกจ</th><th>สถานะ</th><th></th></tr>${S.ad.orders.map(o => `<tr><td>${dtFull(o.createdAt)}${o.paidAt ? `<br><small class="muted">ชำระ ${dtFull(o.paidAt)}</small>` : ''}</td><td>${esc(o.userName)}</td><td>${esc(o.planName)}<br><small class="muted">${o.price} บาท</small></td><td><span class="badge ${o.status === 'paid' ? 'ok' : o.status === 'pending' ? '' : 'bad'}">${ORD[o.status]}</span>${o.code ? `<br><span class="mono">${esc(o.code)}</span>` : ''}</td><td class="nowrap">${o.status === 'pending' ? `<button class="btn sm" data-act="orderpaid" data-id="${o.id}">ยืนยันชำระ</button> <button class="btn ghost sm" data-act="ordercancel" data-id="${o.id}">ยกเลิก</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">ยังไม่มีคำสั่งซื้อ</td></tr>'}</table></div>`,
  logs: () => `<div class="card">${S.ad.logs.map(l => `<div class="row sp" style="padding:9px 0;border-bottom:1px solid var(--line)"><span><b>${esc(l.by)}</b> · ${esc(l.action)} <span class="muted">${esc(l.target)}</span></span><small class="muted">${dt(l.at)}</small></div>`).join('') || '<div class="empty">ยังไม่มีบันทึก</div>'}</div>`,
};

const bankLine = () => S.shop && S.shop.bank ? `<p class="bankline">โอนเข้า ${esc(S.shop.bank.bank)} ${esc(S.shop.bank.no)} · ${esc(S.shop.bank.holder)}</p>` : '';
const ordersList = () => {
  if (!S.shop) return '<div class="empty"><span class="spin"></span></div>';
  return S.shop.orders.map(o => `<div class="card">
      <div class="row sp"><b>${esc(o.planName)} · ${o.price} บาท</b><span class="badge ${o.status === 'paid' ? 'ok' : o.status === 'pending' ? '' : 'bad'}">${ORD[o.status]}</span></div>
      <small class="muted">สั่งซื้อเมื่อ ${dtFull(o.createdAt)}${o.paidAt ? '<br>ชำระเมื่อ ' + dtFull(o.paidAt) : ''}</small>
      ${o.status === 'paid' && o.code ? `<div class="codebox"><span class="mono">${esc(o.code)}</span><button class="btn ghost sm" data-act="copykey" data-code="${esc(o.code)}">คัดลอกคีย์</button></div><small class="muted">นำคีย์ไปกรอกที่เมนู "คีย์ใช้งาน" เพื่อเริ่มใช้งาน</small>` : ''}
      ${o.status === 'pending' ? `<div class="row mt"><button class="btn sm" data-act="showpay" data-id="${o.id}">ดูข้อมูลการโอน</button><button class="btn ghost sm" data-act="cancelorder" data-id="${o.id}">ยกเลิก</button></div>` : ''}</div>`).join('') || '<div class="card empty">ยังไม่มีคำสั่งซื้อ</div>';
};
const payModal = () => {
  const o = S.payOrder, b = (S.shop && S.shop.bank) || {};
  return `<div class="modal-ov"><div class="modal" role="dialog" aria-modal="true" aria-label="ข้อมูลการโอนเงิน">
    ${b.logo ? `<img class="pay-logo" src="${esc(b.logo)}" alt="">` : ''}
    <div class="modal-head"><span class="pay-ic">฿</span><div><b>โอนเงินเพื่อรับคีย์</b><small class="muted">${esc(o.planName)} · ${o.price} บาท</small></div></div>
    <div class="bankcard">
      <small>ธนาคาร</small><div class="bank-name">${esc(b.bank)}</div>
      <small>เลขที่บัญชี</small><div class="bank-acc">${esc(b.no)}</div>
      <small>ชื่อบัญชี</small><div class="bank-holder">${esc(b.holder)}</div>
    </div>
    <div class="modal-amt"><small class="muted">ยอดที่ต้องโอน</small><div class="amt">${o.price}<span> บาท</span></div></div>
    <p class="modal-note">โอนแล้วแอดมินจะตรวจสอบและยืนยันการชำระ คีย์จะแสดงในส่วน "คำสั่งซื้อของฉัน" บนหน้าแดชบอร์ด</p>
    <div class="modal-actions"><button class="btn ghost" data-act="copybank">${S.bankCopied ? 'คัดลอกแล้ว ✓' : 'คัดลอกเลขบัญชี'}</button><button class="btn" data-act="closepay">รับทราบ</button></div>
  </div></div>`;
};
const shopGrid = compact => {
  if (!S.shop) return '<div class="empty"><span class="spin"></span></div>';
  const pending = S.shop.orders.some(o => o.status === 'pending');
  return `<div class="pgrid">${S.shop.plans.map(p => `<div class="card pcard">
    ${p.image ? `<img class="pimg" src="${esc(p.image)}" alt="${esc(p.name)}">` : `<div class="pimg pimg-empty">${esc(p.name)}</div>`}
    <b class="pname">${esc(p.name)}</b>
    <div class="pprice">${p.price}<small> บาท</small></div>
    ${compact ? '' : `<ul class="plist">${p.details.map(d => `<li>${esc(d)}</li>`).join('')}</ul>`}
    <button class="btn wide sm" data-act="buy" data-id="${p.id}" ${p.stock > 0 && !pending ? '' : 'disabled'}>${pending ? 'รอชำระ' : p.stock > 0 ? 'สั่งซื้อ' : 'หมด'}</button></div>`).join('') || '<div class="card empty">ยังไม่มีแพ็กเกจ</div>'}</div>`;
};
const planKeys = p => {
  const ks = S.ad.keys.filter(k => k.planId === p.id);
  if (!ks.length) return '<p class="muted">ยังไม่มีคีย์ในราคานี้ กดสร้างคีย์ด้านล่าง</p>';
  return `<div class="pkeys"><small class="muted">คีย์ในราคานี้ ${ks.length} ดอก</small>${ks.map((k, i) => `<div class="pkey">
    <span class="pkey-n">${i + 1}</span>
    <div class="pkey-m"><span class="mono">${esc(k.code || k.prefix)}</span><small class="muted">${k.usedVideos}/${k.maxVideos} วิดีโอ · ${k.devices}/${k.maxDevices} เครื่อง${k.ownerName ? ' · ' + esc(k.ownerName) : ''}</small></div>
    <span class="badge ${(KSTAT[k.status] || ['bad'])[0]}">${(KSTAT[k.status] || [0, k.status])[1]}</span>
    ${k.code ? `<button class="btn ghost sm" data-act="copykey" data-code="${esc(k.code)}">คัดลอก</button>` : ''}
    <button class="btn red sm" data-act="kdel" data-id="${k.id}">${S.armedKey === k.id ? 'ยืนยัน' : 'ลบ'}</button>
  </div>`).join('')}</div>`;
};
const planCfg = p => `<div class="card" data-plan="${p.id}">
  <div class="row sp"><b>${esc(p.name)} · ${p.price} บาท</b><span class="badge ${p.active ? 'ok' : ''}">${p.active ? 'แสดงในร้าน' : 'ซ่อนอยู่'}</span></div>
  <div class="pimgrow">${p.image ? `<img class="pimg" src="${esc(p.image)}" alt="">` : '<div class="pimg pimg-empty">ยังไม่มีรูป</div>'}
  <div class="row mt"><label class="btn ghost sm filebtn">อัปโหลด/เปลี่ยนรูป<input type="file" accept="image/*" data-up-plan="${p.id}" hidden></label>${p.image ? `<button class="btn ghost sm" data-act="planimgclear" data-id="${p.id}">ลบรูป</button>` : ''}</div></div>
  <small class="muted">คีย์ทั้งหมด ${p.keyCount} ดอก · พร้อมขาย ${p.stock} ดอก</small>
  ${planKeys(p)}
  <div class="plancfg">
   <div class="mini"><div><label class="lbl">ชื่อ</label><input data-f="name" maxlength="40" value="${esc(p.name)}"></div><div><label class="lbl">ราคา (บาท)</label><input data-f="price" type="number" min="1" value="${p.price}"></div></div>
   <label class="lbl">รายละเอียด (บรรทัดละ 1 ข้อ)</label><textarea data-f="details" rows="4">${esc(p.details.join('\n'))}</textarea>
   <label class="lbl">การตั้งค่าคีย์ของแพ็กเกจนี้</label>
   <div class="mini"><div><small class="muted">ระยะเวลา (นาที, 0 = Lifetime)</small><input data-f="minutes" type="number" min="0" value="${p.tpl.minutes}"></div><div><small class="muted">เครื่องสูงสุด</small><input data-f="maxDevices" type="number" min="1" max="10" value="${p.tpl.maxDevices}"></div><div><small class="muted">วิดีโอสูงสุด</small><input data-f="maxVideos" type="number" min="1" value="${p.tpl.maxVideos}"></div><div><small class="muted">โควตาเวลาแปล (นาที)</small><input data-f="maxMinutes" type="number" min="1" value="${p.tpl.maxMinutes}"></div></div>
   <label class="chk mt"><input type="checkbox" data-f="active" ${p.active ? 'checked' : ''}> แสดงในร้านค้า</label>
   <div class="row mt"><button class="btn sm" data-act="saveplan" data-id="${p.id}">บันทึกแพ็กเกจ</button></div>
   <div class="row mt"><input type="number" min="1" max="50" value="1" data-f="gencount" class="w90"><button class="btn ghost sm" data-act="genplan" data-id="${p.id}">สร้างคีย์ให้แพ็กเกจนี้</button></div>
   <small class="muted">คีย์ที่สร้างจะแสดงในแท็บ Key พร้อมปุ่มคัดลอก</small>
   <div class="row mt"><button class="btn red sm" data-act="planDel" data-id="${p.id}">${S.armedPlan === p.id ? 'กดอีกครั้งเพื่อลบแพ็กเกจและคีย์ทั้งหมด' : 'ลบแพ็กเกจนี้'}</button></div>
  </div></div>`;
const planBody = c => ({ name: c.querySelector('[data-f=name]').value, price: c.querySelector('[data-f=price]').value, details: c.querySelector('[data-f=details]').value, active: c.querySelector('[data-f=active]').checked, tpl: { minutes: c.querySelector('[data-f=minutes]').value, maxDevices: c.querySelector('[data-f=maxDevices]').value, maxVideos: c.querySelector('[data-f=maxVideos]').value, maxMinutes: c.querySelector('[data-f=maxMinutes]').value } });
const adminGate = () => S.adminMode
  ? `<div class="card"><b>โหมดแอดมินเปิดอยู่</b><p class="muted">เมนู Admin Dashboard แสดงอยู่ในเมนูของคุณ</p><button class="btn ghost" data-act="adminlock">ปิดโหมดแอดมิน</button></div>`
  : `<div class="card"><b>เข้าโหมดแอดมิน</b><p class="muted">กรอกรหัสโหมดแอดมินเพื่อแสดงเมนู Admin Dashboard</p><div class="row"><input id="ac" type="password" placeholder="รหัสโหมดแอดมิน" autocomplete="off" style="flex:1;min-width:180px"><button class="btn" data-act="adminunlock">เข้าโหมดแอดมิน</button></div></div>`;
const PAGE_KEYS = new Set(['dash', 'tr', 'hist', 'keys', 'usage', 'acc', 'admin']);
const PAGE = {
  dash: () => `${hero()}<h1>สวัสดี, ${esc(S.me.u)} 👋</h1>
    ${S.keyLatest ? '' : '<div class="alert">ยังไม่มีคีย์ใช้งาน กรุณาไปที่ <button class="link" data-act="go" data-p="keys">คีย์ใช้งาน</button> เพื่อเริ่มแปลวิดีโอ</div>'}
    <div class="stats"><div class="card stat"><small>วิดีโอที่แปลแล้ว</small><b>${S.jobs.length}</b></div></div>
    <h2>ร้านค้า</h2>${bankLine()}${shopGrid(true)}
    <h2>คำสั่งซื้อของฉัน</h2>${ordersList()}
    <div class="card"><b>เริ่มแปลวิดีโอใหม่</b><p class="muted">วางลิงก์ YouTube เลือกภาษาปลายทาง ระบบจะสร้างคำแปลและเสียงพากย์ไทยให้</p><button class="btn" data-act="go" data-p="tr">ไปหน้าแปลวิดีโอ →</button></div>`,
  tr: () => `<h1>แปลวิดีโอ</h1><p class="muted">รองรับลิงก์ youtube.com/watch, youtu.be และ Shorts</p>
    <div class="card"><div class="row"><input data-s="url" id="url" value="${esc(S.url)}" placeholder="https://www.youtube.com/watch?v=..." style="flex:1;min-width:200px"><button class="btn" data-act="load">โหลดวิดีโอ</button></div>
    ${S.info ? `<div class="vid"><img src="${esc(S.info.thumb)}" alt=""><div><b>${esc(S.info.title)}</b><small>ช่อง: ${esc(S.info.channel)}</small></div></div>` : ''}</div>
    <div class="card"><div class="grid2">
     <div><label class="lbl">ภาษาต้นทาง</label><select data-s="src">${opts(Object.keys(LANG), S.src)}</select></div>
     <div><label class="lbl">ภาษาปลายทาง</label><select data-s="tgt">${opts(Object.keys(LANG).slice(1), S.tgt)}</select></div></div>
    <label class="chk" style="margin-top:14px"><input type="checkbox" data-s="auto" ${S.auto ? 'checked' : ''}> แปลอัตโนมัติเมื่อโหลดวิดีโอ</label>
    ${S.key ? '' : '<div class="alert">กรุณาใส่คีย์เพื่อเริ่มใช้งาน</div>'}
    ${S.key && !S.info ? '<div class="alert">กดปุ่ม "โหลดวิดีโอ" ก่อน แล้วจึงกดเริ่มแปลภาษา</div>' : ''}
    ${S.err ? `<div class="alert err">${esc(S.err)}</div>` : ''}
    ${S.busy ? `<div class="alert"><span class="spin"></span> <span id="stg">${STAGES[0]}</span>…</div>` : ''}
    <button class="btn wide" data-act="start" ${!S.key || !S.info || S.busy ? 'disabled' : ''}>เริ่มแปลภาษา</button></div>
    ${S.cur ? player(S.cur) : ''}`,
  hist: () => `<h1>ประวัติการแปล</h1><div class="card">${jobsTable()}</div>`,
  keys: () => `<h1>คีย์ใช้งาน</h1><p class="muted">ระบบนับเวลาจากเซิร์ฟเวอร์ ไม่ขึ้นกับเวลาในเบราว์เซอร์</p>
    <div class="card"><label class="lbl">คีย์ของคุณ</label><div class="row"><input id="kc" placeholder="LUCIFER-XXXX-XXXX-XXXX" style="flex:1;min-width:200px;text-transform:uppercase"><button class="btn" data-act="activate">Activate Key</button></div></div>
    ${S.keyLatest ? keyCard() : '<div class="card empty">ยังไม่มีคีย์ที่ใช้งานอยู่</div>'}`,
  usage: () => `<h1>เวลาการใช้งาน</h1>${S.keyLatest ? keyCard() : '<div class="card empty">ยังไม่มีคีย์ใช้งาน</div>'}<div class="card"><b>รายการแปล</b>${jobsTable()}</div>`,
  acc: () => `<h1>ตั้งค่าบัญชี</h1>
    <div class="card"><div class="grid2">
     <div><small class="muted">Username</small><div>${esc(S.me.u)}</div></div>
     <div><small class="muted">อีเมล</small><div>${esc(S.me.e)}</div></div>
     <div><small class="muted">สิทธิ์</small><div>${esc(S.me.role)}</div></div>
     <div><small class="muted">สถานะ</small><div>${esc(S.me.status)}</div></div></div></div>
    ${isAdm() ? adminGate() : ''}
    <div class="card"><button class="btn red" data-act="logout">ออกจากระบบ</button></div>`,
  admin: () => {
    if (S.adErr) return `<h1>Admin Dashboard</h1><div class="alert err">${esc(S.adErr)}</div>`;
    if (!S.ad) return '<div class="empty"><span class="spin"></span></div>';
    const tabs = [['overview', 'ภาพรวม'], ['keys', 'Key'], ['plans', 'แพ็กเกจ'], ['orders', 'คำสั่งซื้อ'], ['users', 'สมาชิก'], ['settings', 'ตั้งค่าระบบ'], ['brand', 'หน้าตาเว็บ'], ['logs', 'Log']];
    return `<h1>Admin Dashboard</h1><div class="tabs">${tabs.map(([k, l]) => `<button class="${S.tab === k ? 'on' : ''}" data-act="tab" data-t="${k}">${l}</button>`).join('')}</div>${ADM[S.tab]()}`;
  },
};

function render() {
  const root = $('#root');
  if (location.hash.startsWith('#reset=')) return (root.innerHTML = authView('reset'));
  if (!S.me) return (root.innerHTML = authView(S.mode));
  const r = route();
  if (r === 'admin' && !S.ad && !S.adErr && !S.adLoading) {
    S.adLoading = true;
    loadAdmin().catch(e => { S.adErr = e.message; }).finally(() => { S.adLoading = false; render(); });
  }
  if ((r === 'shop' || r === 'dash') && !S.shop && !S.shopLoading) {
    S.shopLoading = true;
    api('GET', '/api/shop').then(d => { S.shop = d; }).catch(e => toast(e.message, true)).finally(() => { S.shopLoading = false; render(); });
  }
  renderDrawer(r);
  root.innerHTML = `<header class="top"><div class="brand">${brandHTML()}</div>
    <div class="right"><button class="iconbtn" data-act="bell" aria-label="การแจ้งเตือน">${ICON.bell}</button><span class="av">${esc(S.me.u[0].toUpperCase())}</span><span class="uname">${esc(S.me.u)}</span>
    <button class="burger" data-act="menu" aria-label="เมนู"><span></span><span></span><span></span></button></div></header>
    <main class="page">${PAGE[r]()}</main>`;
  if (S.payOrder) root.insertAdjacentHTML('beforeend', payModal());
  root.querySelectorAll('[data-w]').forEach(el => { el.style.width = el.dataset.w + '%'; });
  root.querySelectorAll('[data-rbar]').forEach(el => { el.style.width = (rpct() ?? 100) + '%'; });
  paint();
}

// ---------- Actions
const ACTIONS = {
  menu: () => document.body.classList.toggle('menu'),
  go: el => { document.body.classList.remove('menu'); if (location.hash.slice(1) === el.dataset.p) render(); else location.hash = el.dataset.p; },
  bell: () => toast('ยังไม่มีการแจ้งเตือนใหม่'),
  buy: el => run(async () => { await api('POST', '/api/shop/orders', { planId: el.dataset.id }); S.shop = await api('GET', '/api/shop'); S.payOrder = S.shop.orders.find(o => o.status === 'pending') || null; toast('สั่งซื้อแล้ว กรุณาโอนเงินตามข้อมูลด้านล่าง'); }),
  showpay: el => { S.payOrder = S.shop.orders.find(o => o.id === el.dataset.id) || null; render(); },
  closepay: () => { S.payOrder = null; render(); },
  copybank: () => {
    const no = S.shop.bank.no;
    const done = () => { S.bankCopied = true; render(); clearTimeout(S.bankT); S.bankT = setTimeout(() => { S.bankCopied = false; render(); }, 2000); toast('คัดลอกเลขบัญชีแล้ว'); };
    const fallback = () => {
      const t = document.createElement('textarea'); t.value = no; t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.opacity = '0';
      document.body.appendChild(t); t.select(); let ok = false; try { ok = document.execCommand('copy'); } catch {} t.remove();
      ok ? done() : toast('คัดลอกไม่ได้ กรุณาแตะค้างที่เลขบัญชีเพื่อคัดลอก', true);
    };
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(no).then(done, fallback); else fallback();
  },
  cancelorder: el => run(async () => { await api('POST', `/api/shop/orders/${el.dataset.id}/cancel`); S.shop = await api('GET', '/api/shop'); S.payOrder = null; toast('ยกเลิกคำสั่งซื้อแล้ว'); }),
  banklogoclear: () => run(async () => { S.settings = await api('PATCH', '/api/admin/settings', { bank: { logo: null } }); toast('ลบโลโก้แล้ว'); }),
  savepay: () => run(async () => { S.settings = await api('PATCH', '/api/admin/settings', { bank: { bank: $('#bk-bank').value, holder: $('#bk-holder').value, no: $('#bk-no').value } }); toast('บันทึกข้อมูลบัญชีแล้ว'); }),
  newplan: () => run(async () => { await api('POST', '/api/admin/plans', { name: $('#np-name').value, price: $('#np-price').value, details: $('#np-details').value, tpl: { minutes: $('#np-min').value, maxDevices: $('#np-dev').value, maxVideos: $('#np-vid').value, maxMinutes: $('#np-q').value } }); await loadAdmin(); toast('เพิ่มแพ็กเกจแล้ว'); }),
  planimgclear: el => run(async () => { await api('PATCH', `/api/admin/plans/${el.dataset.id}`, { image: null }); await loadAdmin(); toast('ลบรูปแล้ว'); }),
  planDel: el => {
    const id = el.dataset.id;
    if (S.armedPlan !== id) { S.armedPlan = id; render(); clearTimeout(S.armPT); S.armPT = setTimeout(() => { S.armedPlan = null; render(); }, 5000); return; }
    S.armedPlan = null; run(async () => { const r = await api('DELETE', `/api/admin/plans/${id}`); await loadAdmin(); toast(`ลบแพ็กเกจและคีย์ ${r.keysRemoved} ดอกแล้ว`); });
  },
  saveplan: el => run(async () => { await api('PATCH', `/api/admin/plans/${el.dataset.id}`, planBody(el.closest('[data-plan]'))); await loadAdmin(); toast('บันทึกแพ็กเกจแล้ว'); }),
  genplan: el => run(async () => { const r = await api('POST', '/api/admin/keys', { planId: el.dataset.id, count: el.closest('[data-plan]').querySelector('[data-f=gencount]').value }); toast(`สร้าง ${r.codes.length} คีย์แล้ว ดูได้ที่แท็บ Key`); await loadAdmin(); }),
  orderpaid: el => run(async () => { await api('PATCH', `/api/admin/orders/${el.dataset.id}`, { status: 'paid' }); await loadAdmin(); toast('ยืนยันการชำระแล้ว'); }),
  ordercancel: el => run(async () => { await api('PATCH', `/api/admin/orders/${el.dataset.id}`, { status: 'cancelled' }); await loadAdmin(); toast('ยกเลิกคำสั่งซื้อแล้ว'); }),
  copykey: el => navigator.clipboard.writeText(el.dataset.code).then(() => toast('คัดลอกคีย์แล้ว'), () => toast('คัดลอกไม่ได้ ให้เลือกรหัสแล้วคัดลอกเอง', true)),
  mode: el => { S.mode = el.dataset.m; render(); },
  login: () => run(async () => { await api('POST', '/api/auth/login', { id: $('#li').value.trim(), password: $('#lp').value }); await boot(); }),
  register: () => run(async () => { await api('POST', '/api/auth/register', { username: $('#ru').value.trim(), email: $('#re').value.trim(), password: $('#rp').value }); await boot(); }),
  forgot: () => run(async () => { const d = await api('POST', '/api/auth/forgot', { email: $('#fe').value.trim() }); toast(d.message); }),
  reset: el => run(async () => { await api('POST', '/api/auth/reset', { token: el.dataset.tok, password: $('#np').value }); history.replaceState(null, '', location.pathname); S.mode = 'login'; toast('เปลี่ยนรหัสผ่านแล้ว กรุณาเข้าสู่ระบบ'); }),
  logout: () => {
    // ไม่ใช้ confirm(): artifact viewer ตอบ false ทันที จึงใช้การกดซ้ำแทน
    if (!S.logoutArmed) { S.logoutArmed = true; toast('กดออกจากระบบอีกครั้งเพื่อยืนยัน'); setTimeout(() => { S.logoutArmed = false; }, 4000); return; }
    S.logoutArmed = false;
    run(async () => {
      await api('POST', '/api/auth/logout');
      Object.assign(S, { me: null, key: null, keyLatest: null, shop: null, payOrder: null, jobs: [], cur: null, info: null, url: '', ad: null, adErr: null, err: null, adminMode: false });
      location.hash = '';
    });
  },
  load: () => run(async () => {
    S.url = $('#url').value.trim(); S.info = null;
    S.info = await api('GET', '/api/youtube?url=' + encodeURIComponent(S.url));
    toast('โหลดวิดีโอแล้ว');
    if (S.auto && S.key) await startJob();
  }),
  start: () => startJob(),
  activate: () => run(async () => { S.key = await api('POST', '/api/keys/activate', { code: $('#kc').value.trim() }); S.keyLatest = S.key; keyAt = Date.now(); toast('เปิดใช้งานคีย์สำเร็จ'); }),
  play: () => { if (S.cur) setPlaying(!S.playing); },
  seek: el => { const s = S.cur.segments[+el.dataset.i]; S.pos = s.start; curSeg = -9; window.speechSynthesis?.cancel(); paint(); },
  srt: () => { if (S.cur) downloadSrt(S.cur); },
  histsrt: el => downloadSrt(S.jobs[+el.dataset.i]),
  openjob: el => { S.cur = S.jobs[+el.dataset.i]; S.pos = 0; S.playing = false; location.hash = 'tr'; if (location.hash === '#tr') render(); },
  copycodes: () => navigator.clipboard?.writeText(S.codes.join('\n')).then(() => toast('คัดลอกแล้ว'), () => toast('คัดลอกไม่ได้บนอุปกรณ์นี้', true)),
  tab: el => { S.tab = el.dataset.t; render(); },
  ktoggle: el => run(async () => { await api('PATCH', `/api/admin/keys/${el.dataset.id}`, { status: el.dataset.st === 'suspended' ? 'active' : 'suspended' }); await loadAdmin(); }),
  kreset: el => run(async () => { await api('PATCH', `/api/admin/keys/${el.dataset.id}`, { resetTime: true }); await loadAdmin(); toast('รีเซ็ตเวลาแล้ว'); }),
  kdel: el => {
    const id = el.dataset.id;
    if (S.armedKey !== id) { S.armedKey = id; render(); clearTimeout(S.armKT); S.armKT = setTimeout(() => { S.armedKey = null; render(); }, 5000); return; }
    S.armedKey = null; run(async () => { await api('DELETE', `/api/admin/keys/${id}`); await loadAdmin(); toast('ลบ Key แล้ว'); });
  },
  utoggle: el => run(async () => { await api('PATCH', `/api/admin/users/${el.dataset.id}`, { status: el.dataset.st === 'active' ? 'suspended' : 'active' }); await loadAdmin(); }),
  adminunlock: () => run(async () => { await api('POST', '/api/admin/unlock', { code: $('#ac').value }); S.adminMode = true; S.ad = null; toast('เข้าโหมดแอดมินแล้ว'); }),
  adminlock: () => run(async () => { await api('POST', '/api/admin/lock'); S.adminMode = false; S.ad = null; toast('ปิดโหมดแอดมินแล้ว'); if (location.hash === '#admin') location.hash = 'acc'; }),
  brandclear: el => run(async () => { S.settings = await api('PATCH', '/api/admin/branding', { [el.dataset.k]: null }); toast('ลบรูปแล้ว'); }),
  setting: el => run(async () => { S.settings = await api('PATCH', '/api/admin/settings', { [el.dataset.k]: !S.settings[el.dataset.k] }); }),
};

// ---------- Events
document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (el && ACTIONS[el.dataset.act]) ACTIONS[el.dataset.act](el);
});
document.addEventListener('input', e => {
  const t = e.target;
  if (t.id === 'seek') { S.pos = +t.value; curSeg = -9; window.speechSynthesis?.cancel(); paint(); }
  else if (t.dataset && t.dataset.s) S[t.dataset.s] = t.value;
});
document.addEventListener('change', e => {
  const t = e.target;
  if (t.dataset.up) return run(async () => {
    const f = t.files[0]; if (!f) return;
    const logo = t.dataset.up === 'logo';
    const data = await toDataUrl(f, logo ? 512 : 1280, logo ? 'image/webp' : 'image/jpeg', logo ? 400000 : 600000);
    S.settings = await api('PATCH', '/api/admin/branding', { [t.dataset.up]: data });
    toast('อัปเดตหน้าตาเว็บแล้ว');
  });
  if (t.dataset.upPlan) return run(async () => {
    const f = t.files[0]; if (!f) return;
    const data = await toDataUrl(f, 800, 'image/jpeg', 600000);
    await api('PATCH', `/api/admin/plans/${t.dataset.upPlan}`, { image: data });
    await loadAdmin(); toast('อัปเดตรูปแพ็กเกจแล้ว');
  });
  if (t.dataset.upBank) return run(async () => {
    const f = t.files[0]; if (!f) return;
    const data = await toDataUrl(f, 400, 'image/png', 400000);
    S.settings = await api('PATCH', '/api/admin/settings', { bank: { logo: data } });
    toast('อัปโหลดโลโก้แล้ว');
  });
  if (t.dataset.role) return run(async () => { await api('PATCH', `/api/admin/users/${t.dataset.role}`, { role: t.value }); await loadAdmin(); });
  if (t.dataset.s) {
    const k = t.dataset.s;
    S[k] = t.type === 'checkbox' ? t.checked : k === 'rate' ? Number(t.value) : t.value;
    if (k === 'dub') curSeg = -9;
  }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.closest('.auth')) e.target.closest('.auth').querySelector('.btn.wide')?.click();
});
addEventListener('hashchange', () => { document.body.classList.remove('menu'); render(); });
setInterval(() => {
  document.querySelectorAll('[data-remain]').forEach(el => { el.textContent = keyTime(); });
  document.querySelectorAll('[data-rbar]').forEach(el => { el.style.width = (rpct() ?? 100) + '%'; });
  if (S.key && remain() === 0) { S.key = null; if (S.keyLatest) S.keyLatest = { ...S.keyLatest, status: 'expired', remainingSec: 0 }; toast('คีย์หมดอายุแล้ว', true); render(); }
}, 1000);
requestAnimationFrame(loop);
boot().catch(e => { toast(e.message, true); render(); });
