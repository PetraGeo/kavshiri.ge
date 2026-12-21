// Kavshiri — single-page client.
// States: welcome -> searching -> chat -> (ended) -> searching ...
// The UI talks to the server through a small "transport" (Socket.IO).

const ICONS = {
  next: '<svg viewBox="0 0 24 24"><path d="M5 5l8 7-8 7M13 5l8 7-8 7"/></svg>',
  send: '<svg viewBox="0 0 24 24"><path d="M4 12l16-8-6 16-2-7z"/></svg>',
  heart: '<svg viewBox="0 0 24 24"><path d="M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.5-7 10-7 10z"/></svg>',
  photo: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="15" rx="3"/><circle cx="9" cy="11" r="2"/><path d="M21 17l-5-5-8 8"/></svg>',
  mic: '<svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M8 5v14M16 5v14"/></svg>',
};

const LOGO = '<div class="logo" role="img" aria-label="kavshiri.ge"><span class="kv">kavs</span><span class="hr">hiri</span>.ge</div>';

const app = document.getElementById('app');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---- State ----------------------------------------------------------------
const state = {
  screen: 'welcome',   // welcome | searching | chat
  messages: [],        // { dir: 'in'|'out'|'sys', text, kind?, fresh? }
  ended: false,        // partner left
  liked: false,
  partnerTyping: false,
  sheetOpen: false,
  escArmed: false,     // desktop: first Esc arms, second Esc = next
  room: null,          // contact ID of the private room we're waiting in / chatting in
  joinError: false,
  online: null,        // people connected right now (from the server)
};

// Contact IDs saved in this browser after a mutual like
const IDS_KEY = 'kavshiri.ids';
const isId = (x) => typeof x === 'string' && /^\d{6}$/.test(x);
function savedIds() {
  try { const v = JSON.parse(localStorage.getItem(IDS_KEY)); return Array.isArray(v) ? v.filter(isId) : []; } catch { return []; }
}
function saveId(id) {
  if (!isId(id)) return;
  const ids = [id, ...savedIds().filter((x) => x !== id)].slice(0, 10);
  try { localStorage.setItem(IDS_KEY, JSON.stringify(ids)); } catch {}
}
function forgetId(id) {
  try { localStorage.setItem(IDS_KEY, JSON.stringify(savedIds().filter((x) => x !== id))); } catch {}
}

// ---- Transport: Socket.IO (server.js) -------------------------------------
// Random per-browser code so anti-spam limits hit one device, not everyone on the same mobile IP
let deviceId;
try {
  deviceId = localStorage.getItem('kavshiri.d');
  if (!/^[a-z0-9]{16,40}$/.test(deviceId || '')) {
    deviceId = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 24);
    localStorage.setItem('kavshiri.d', deviceId);
  }
} catch { deviceId = undefined; }
const socket = io({ auth: deviceId ? { d: deviceId } : {} });
const transport = {
  on(event, fn) {
    const map = { connected: 'matched', partnerLeft: 'partner-left', mutualLike: 'mutual-like' };
    if (event === 'message') return socket.on('message', (m) => fn(m.text));
    socket.on(map[event] || event, fn);
  },
  find()   { socket.emit('find'); },
  join(id) { socket.emit('join', id); },
  cancel() { socket.emit('leave'); },
  send(t, cb) { socket.emit('message', t, cb); },
  next()   { /* find() moves us to a new partner */ },
  like()   { socket.emit('like'); },
  typing(on) { socket.emit('typing', on); },
  media(m, cb) { socket.emit('media', m, cb); },
};
// Connection lost mid-chat -> show "left" state
socket.on('disconnect', () => {
  if (state.screen === 'chat' && !state.ended) {
    state.ended = true;
    stopRecording(false);
    wipeMedia();
    push({ dir: 'sys', kind: 'left', text: 'კავშირი გაწყდა — შეეხე „შემდეგს“' });
  } else if (state.screen === 'searching') {
    socket.once('connect', () => {
      if (state.screen !== 'searching') return;
      if (state.room) transport.join(state.room);
      else if (state.creating) socket.emit('create-id');
      else transport.find();
    });
  }
});


// ---- Transport events -> state -------------------------------------------
transport.on('connected', () => {
  Object.assign(state, { contactId: state.room, screen: 'chat', ended: false, liked: false, partnerTyping: false, sheetOpen: false, escArmed: false });
  state.messages = [{ dir: 'sys', kind: 'hello', text: 'დაკავშირდით — უთხარი გამარჯობა', fresh: true }];
  render();
});
transport.on('message', (text) => { state.partnerTyping = false; push({ dir: 'in', text }); });
transport.on('typing', (on) => { state.partnerTyping = !!on; render(); });
transport.on('partnerLeft', () => {
  state.ended = true; state.partnerTyping = false;
  stopRecording(false);
  wipeMedia();
  push({ dir: 'sys', kind: 'left', text: 'თანამოსაუბრემ დატოვა ჩათი — შეეხე „შემდეგს“' });
});
transport.on('mutualLike', (id) => {
  if (!id) return push({ dir: 'sys', kind: 'like', text: 'ორმხრივი სიმპათია!' });
  saveId(id);
  state.contactId = id;
  push({ dir: 'sys', kind: 'like', id, text: `ორმხრივი სიმპათია! თქვენი ID: ${id}` });
  heartBurst();
});

// Partner pressed the heart (not mutual yet): small pop-up notification
socket.on('liked-you', () => {
  if (state.screen !== 'chat' || state.ended) return;
  showToast(state.liked ? 'შენც მოეწონე! ❤️' : 'შენ მოეწონე! დააჭირე გულს, თუ შენც მოგწონს', !state.liked);
});

let toastEl = null, toastTimer = null;
function showToast(text, canLike) {
  hideToast(true);
  toastEl = document.createElement('div');
  toastEl.className = 'toast';
  toastEl.setAttribute('role', 'status');
  toastEl.innerHTML = `<span class="toast-heart">♥</span><span class="toast-t">${esc(text)}</span>${canLike
    ? '<button class="toast-btn" type="button">♥ მეც</button>' : ''}`;
  toastEl.querySelector('.toast-btn')?.addEventListener('click', () => {
    hideToast();
    if (state.screen === 'chat' && !state.ended && !state.liked) document.querySelector('.ico-like')?.click();
  });
  toastEl.addEventListener('click', (e) => { if (!e.target.closest('.toast-btn')) hideToast(); });
  document.body.appendChild(toastEl);
  toastTimer = setTimeout(hideToast, 5000);
}
function hideToast(now) {
  clearTimeout(toastTimer);
  const el = toastEl; toastEl = null;
  if (!el) return;
  if (now) return el.remove();
  el.classList.add('out');
  setTimeout(() => el.remove(), 250);
}

// Hearts that float up from the like button (lives outside #app so re-renders don't kill it)
function heartBurst() {
  const from = document.querySelector('.ico-like')?.getBoundingClientRect();
  const x0 = from ? from.left + from.width / 2 : innerWidth / 2;
  const y0 = from ? from.top + from.height / 2 : innerHeight / 2;
  for (let i = 0; i < 14; i++) {
    const h = document.createElement('span');
    h.className = 'burst';
    h.textContent = '♥';
    const angle = Math.random() * Math.PI - Math.PI; // upward half
    const dist = 60 + Math.random() * 120;
    h.style.left = x0 + 'px';
    h.style.top = y0 + 'px';
    h.style.setProperty('--dx', Math.cos(angle) * dist + 'px');
    h.style.setProperty('--dy', Math.sin(angle) * dist - 40 + 'px');
    h.style.setProperty('--s', (0.7 + Math.random() * 0.9).toFixed(2));
    h.style.animationDelay = Math.random() * 120 + 'ms';
    document.body.appendChild(h);
    h.addEventListener('animationend', () => h.remove());
  }
}
// Online counter: update the number in place so animations aren't restarted
socket.on('online', (n) => {
  state.online = n;
  document.querySelectorAll('.online-n').forEach((el) => (el.textContent = n));
});
const onlinePill = () => `<div class="online"><span class="d"></span><b class="online-n">${state.online ?? '…'}</b> ონლაინ</div>`;
socket.on('room-waiting', (id) => { state.room = id; saveId(id); render(); });
socket.on('room-error', (reason) => {
  Object.assign(state, { screen: 'welcome', room: null, joinError: reason === 'limit' ? 'limit' : 'unknown' });
  render();
});

function push(msg) { msg.fresh = true; state.messages.push(msg); render(); }

// ---- Photos & voice ---------------------------------------------------------
// Media lives only in this tab's memory as blob: URLs. When the chat ends
// (partner leaves, you press Next, connection drops) every URL is revoked and
// the bubbles turn into "deleted" placeholders. Nothing is saved anywhere.
let mediaSeq = 0;
socket.on('media', (m) => {
  if (state.screen !== 'chat' || state.ended) return;
  state.partnerTyping = false;
  const url = URL.createObjectURL(new Blob([m.data], { type: m.type }));
  push({ dir: 'in', kind: m.kind, url, dur: m.dur, mid: ++mediaSeq });
});

function wipeMedia() {
  stopAudio();
  closeViewer();
  for (const m of state.messages) {
    if (m.url) { URL.revokeObjectURL(m.url); m.url = null; m.gone = true; }
  }
}

function sendMedia(kind, blob, dur = 0) {
  if (state.ended || state.screen !== 'chat') return;
  const url = URL.createObjectURL(blob);
  const msg = { dir: 'out', kind, url, dur, mid: ++mediaSeq };
  push(msg);
  blob.arrayBuffer().then((data) => {
    transport.media({ kind, type: blob.type, data, dur }, (ok) => {
      if (!ok) { msg.failed = true; render(); }
    });
  });
}

// Photo: shrink on the device (max 1600px JPEG) so it travels fast
async function pickPhoto(file) {
  if (!file || !file.type.startsWith('image/')) return;
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close?.();
    let q = 0.82, blob;
    do { blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', q)); q -= 0.15; } while (blob && blob.size > 2.4e6 && q > 0.3);
    if (!blob || blob.size > 2.4e6) throw new Error('too big');
    sendMedia('image', blob);
  } catch {
    push({ dir: 'sys', kind: 'info', text: 'ეს ფოტო ვერ გაიგზავნა' });
  }
}

// Voice: hold-free — tap mic to start, ✓ to send, ✕ to cancel. Max 60 s.
const REC_MAX_S = 60;
let rec = null; // { mr, chunks, start, timer, stream }
async function startRecording() {
  if (rec || state.ended) return;
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    return push({ dir: 'sys', kind: 'info', text: 'შენი ბრაუზერი ხმის ჩაწერას ვერ უჭერს მხარს' });
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, sampleRate: 48000, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  }
  catch { return push({ dir: 'sys', kind: 'info', text: 'მიკროფონზე წვდომა არ არის — ნება დართე ბრაუზერში' }); }
  if (state.ended || state.screen !== 'chat') { stream.getTracks().forEach((t) => t.stop()); return; }
  const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported(t)) || '';
  // Opus sounds clear at 64 kbps; AAC (iPhone) needs more. 1 min ≈ 0.5–0.7 MB.
  const bps = type.startsWith('audio/mp4') ? 96000 : 64000;
  const mr = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: bps } : { audioBitsPerSecond: bps });
  rec = { mr, chunks: [], start: Date.now(), stream, send: false };
  mr.ondataavailable = (e) => e.data.size && rec?.chunks.push(e.data);
  mr.onstop = () => {
    const r = rec; rec = null;
    clearInterval(r.timer);
    r.stream.getTracks().forEach((t) => t.stop());
    if (r.send && r.chunks.length) {
      const dur = Math.round((Date.now() - r.start) / 1000);
      sendMedia('audio', new Blob(r.chunks, { type: (mr.mimeType || 'audio/webm').split(';')[0] }), dur);
    } else render();
  };
  mr.start();
  rec.timer = setInterval(() => {
    const s = Math.floor((Date.now() - rec.start) / 1000);
    const el = document.getElementById('recT');
    if (el) el.textContent = fmtDur(s);
    if (s >= REC_MAX_S) stopRecording(true);
  }, 250);
  render();
}
function stopRecording(send) {
  if (!rec || rec.mr.state === 'inactive') return;
  rec.send = send;
  rec.mr.stop();
}
const fmtDur = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

// One shared player so re-renders don't interrupt playback
const player = new Audio();
let playingMid = null;
function toggleAudio(mid) {
  const m = state.messages.find((x) => x.mid === mid);
  if (!m?.url) return;
  if (playingMid === mid && !player.paused) { player.pause(); return syncPlayer(); }
  if (playingMid !== mid) { player.src = m.url; playingMid = mid; }
  player.play().catch(() => {});
  syncPlayer();
}
function stopAudio() { player.pause(); player.removeAttribute('src'); playingMid = null; }
function syncPlayer() {
  document.querySelectorAll('.voice').forEach((el) => {
    const on = Number(el.dataset.mid) === playingMid;
    const playing = on && !player.paused;
    el.querySelector('.vbtn').innerHTML = playing ? ICONS.pause : ICONS.play;
    el.classList.toggle('playing', playing);
    const pct = on && player.duration && isFinite(player.duration) ? (player.currentTime / player.duration) * 100 : 0;
    el.querySelector('.vbar i').style.width = pct + '%';
  });
}
player.addEventListener('timeupdate', syncPlayer);
player.addEventListener('pause', syncPlayer);
player.addEventListener('ended', () => { playingMid = null; syncPlayer(); });

// Full-screen photo viewer (outside #app so re-renders don't close it)
let viewer = null;
function openViewer(url) {
  closeViewer();
  viewer = document.createElement('div');
  viewer.className = 'viewer';
  viewer.innerHTML = `<img src="${url}" alt="" draggable="false"><button class="ico" aria-label="დახურვა">${ICONS.x}</button>`;
  viewer.addEventListener('click', closeViewer);
  viewer.addEventListener('contextmenu', (e) => e.preventDefault());
  document.body.appendChild(viewer);
}
function closeViewer() { viewer?.remove(); viewer = null; }

function mediaHtml(m) {
  if (m.gone) return `<span class="gone">${m.kind === 'image' ? '🖼 ფოტო' : '🎤 ხმოვანი'} წაიშალა</span>`;
  if (m.kind === 'image') {
    // Incoming photos arrive blurred; a tap reveals and opens them
    if (m.dir === 'in' && !m.revealed) return `<button type="button" class="pic-wrap blurred" data-action="reveal" data-mid="${m.mid}" aria-label="ფოტოს ნახვა">
      <img class="pic" src="${m.url}" alt="" draggable="false"><span class="reveal"><span class="eye">👁</span>შეეხე სანახავად</span></button>`;
    return `<img class="pic" src="${m.url}" alt="ფოტო" draggable="false" data-action="view" data-mid="${m.mid}">`;
  }
  const on = playingMid === m.mid && !player.paused;
  return `<div class="voice${on ? ' playing' : ''}" data-mid="${m.mid}">
    <button type="button" class="vbtn" data-action="play" data-mid="${m.mid}" aria-label="მოსმენა">${on ? ICONS.pause : ICONS.play}</button>
    <span class="vbar"><i></i></span><span class="vdur">${fmtDur(m.dur || 0)}</span></div>`;
}

// ---- Actions ---------------------------------------------------------------
function createId() {
  stopRecording(false); wipeMedia(); hideToast(true);
  Object.assign(state, { screen: 'searching', messages: [], sheetOpen: false, escArmed: false, room: null, creating: true, joinError: false });
  render();
  socket.emit('create-id');
}
function joinRoom(raw) {
  const id = String(raw || '').replace(/\D/g, '');
  if (!id) return;
  stopRecording(false); wipeMedia();
  Object.assign(state, { screen: 'searching', messages: [], sheetOpen: false, escArmed: false, room: id, creating: false, joinError: false });
  render();
  transport.join(id);
}
function startSearch() {
  stopRecording(false); wipeMedia(); hideToast(true);
  Object.assign(state, { screen: 'searching', messages: [], sheetOpen: false, escArmed: false, room: null, creating: false, joinError: false });
  render();
  transport.find();
}
function nextPartner() { transport.next(); startSearch(); }

// ---- Rendering -------------------------------------------------------------
let lastScreen = null;
function render() {
  app.dataset.screen = state.screen;
  // Animate only when the screen actually changes, not on every re-render
  app.classList.toggle('enter', lastScreen !== state.screen);
  if (lastScreen !== state.screen) void app.offsetWidth; // restart the animation
  lastScreen = state.screen;
  if (state.screen === 'welcome') return renderWelcome();
  if (state.screen === 'searching') return renderSearching();
  renderChat();
}

function renderWelcome() {
  const ids = savedIds();
  app.innerHTML = `${LOGO}
    <div class="center hero">
      ${onlinePill()}
      <h1>გაცნობის საუკეთესო საიტი, რომელიც არცერთს არ ჰგავს :)</h1>
      <p>თქვენი ანონიმურობა დაცულია — თავისუფალი სივრცე ყველანაირი დანამატის გარეშე.</p>
      <p class="cta">დაწკაპე და იჩატავე</p>
      <p class="wish">სასიამოვნო საუბარს გისურვებთ!</p>
      <p class="note">გვერდითი მოვლენების შემთხვევაში გთხოვთ მიმართოთ ექიმს</p>
    </div>
    <div class="dock panel">
      <h2 class="panel-t">დაიწყე საუბარი</h2>
      <button class="btn btn-start" data-action="start">დაწყება</button>
      <div class="or"><span>ან</span></div>
      <form class="join" id="join">
        <input class="field" id="joinId" maxlength="6" inputmode="numeric" pattern="[0-9]*" autocomplete="off"
               placeholder="ID-ით დაკავშირება" aria-label="კონტაქტის ID">
        <button class="btn btn-join">დაკავშირება</button>
      </form>
      ${state.joinError ? `<p class="join-err">${state.joinError === 'limit'
        ? 'ძალიან ბევრი მცდელობა — სცადე 10 წუთში' : 'ასეთი ID არ არსებობს'}</p>` : ''}
      <button class="btn btn-create" data-action="create-id">＋ ID-ის შექმნა</button>
      <p class="create-hint">ვინმე მოგეწონა გარეთ? შექმენი ID, გაუზიარე და აქ დაიწყეთ საუბარი</p>
      ${ids.length ? `<div class="ids"><span>შენი კონტაქტები:</span>${ids.map((id) =>
        `<span class="chip"><button data-action="join-saved" data-id="${esc(id)}">${esc(id)}</button><button class="x" data-action="forget" data-id="${esc(id)}" aria-label="წაშლა">×</button></span>`).join('')}</div>` : ''}
    </div>`;
}

function renderSearching() {
  app.innerHTML = `
    <div class="center">
      <div class="logo wave" role="img" aria-label="kavshiri.ge">${[...'kavs'].map((c)=>`<span class="kv">${c}</span>`).join('')}${[...'hiri'].map((c)=>`<span class="hr">${c}</span>`).join('')}${[...'.ge'].map((c)=>`<span>${c}</span>`).join('')}</div>${state.room ? `
      <div class="room-card">
        <span class="room-l">შენი ID</span>
        <b class="room-id">${esc(state.room.replace(/(\d{3})(\d{3})/, '$1 $2'))}</b>
        <div class="room-btns">
          <button class="btn btn-join" data-action="copy" data-id="${esc(state.room)}">კოპირება</button>
          ${navigator.share ? `<button class="btn btn-join" data-action="share" data-id="${esc(state.room)}">გაზიარება</button>` : ''}
        </div>
      </div>
      <p>გაუზიარე ეს ID — როცა ისიც შეიყვანს kavshiri.ge-ზე, საუბარი დაიწყება.<br>
      შეგიძლია დახურო: ID შენახულია „შენს კონტაქტებში“.</p>`
      : `<p>${state.creating ? 'ID იქმნება…' : 'ვეძებთ თანამოსაუბრეს…'}</p>`}${onlinePill()}</div>
    <div class="dock"><button class="btn btn-ghost" style="width:100%" data-action="cancel">გაუქმება</button></div>`;
}

function renderChat() {
  // Keep the draft and focus across re-renders
  const oldField = document.getElementById('field');
  const draft = oldField ? oldField.value : '';
  const hadFocus = document.activeElement === oldField;

  let prev = null, html = '';
  for (const m of state.messages) {
    const fresh = m.fresh ? ' new' : '';
    if (m.dir === 'sys') { html += `<div class="sys ${m.kind || ''}${fresh}">${esc(m.text)}${m.id
      ? ` <button class="copy" data-action="copy" data-id="${esc(m.id)}">კოპირება</button><br><small>ეს ID შეყვანეთ მთავარ გვერდზე და ისევ დაუკავშირდებით ერთმანეთს</small>` : ''}</div>`; prev = null; continue; }
    const media = m.kind === 'image' || m.kind === 'audio';
    html += `<div class="b ${m.dir}${media ? ' media ' + m.kind : ''}${m.gone ? ' is-gone' : ''}${prev && prev !== m.dir ? ' gap' : ''}${fresh}">${media ? mediaHtml(m) : esc(m.text)}</div>`;
    if (m.failed) html += `<div class="fail">${esc(typeof m.failed === 'string' ? m.failed : 'ვერ გაიგზავნა')}</div>`;
    prev = m.dir;
  }
  if (state.partnerTyping && !state.ended) html += '<div class="typing-b" aria-label="წერს…"><i></i><i></i><i></i></div>';
  state.messages.forEach((m) => (m.fresh = false));

  const ended = state.ended;
  app.innerHTML = `
    <section class="main">
    <header class="hd">
      <div class="who"><div class="t">ის</div>
        <div class="st">${ended ? 'დატოვა ჩათი' : '<span class="d"></span>ონლაინ'}</div></div>
      ${LOGO}
      <div class="hd-r">
        ${state.contactId ? `<div class="myid">თქვენი ID<b>${esc(state.contactId)}</b></div>` : ''}
        <button class="ico ico-like" data-action="like" aria-pressed="${state.liked}" aria-label="მომეწონა" ${ended ? 'disabled' : ''}>${ICONS.heart}</button>
      </div>
    </header>
    <div class="msgs" id="msgs">${html}</div>
    ${rec ? `
    <div class="bar rec">
      <button type="button" class="ico ico-cancel" data-action="rec-cancel" aria-label="გაუქმება">${ICONS.x}</button>
      <div class="rec-info"><span class="rec-dot"></span><span id="recT">${fmtDur(Math.floor((Date.now() - rec.start) / 1000))}</span><span class="rec-hint">იწერება… მაქს. 1 წთ</span></div>
      <button type="button" class="ico ico-send" data-action="rec-send" aria-label="გაგზავნა">${ICONS.send}</button>
    </div>` : `
    <form class="bar${draft.trim() ? ' has-text' : ''}" id="bar">
      <button type="button" class="ico ico-next" data-action="next" aria-label="${state.escArmed ? 'დარწმუნებული ხარ? კიდევ Esc' : 'შემდეგი'}">${ICONS.next}</button>
      <input class="field" id="field" enterkeyhint="send" autocomplete="off" maxlength="1000"
             placeholder="${ended ? 'საუბარი დასრულდა' : 'შეტყობინება…'}" aria-label="შეტყობინება" ${ended ? 'disabled' : ''}>
      <label class="ico ico-photo${ended ? ' off' : ''}" aria-label="ფოტოს გაგზავნა">${ICONS.photo}
        <input type="file" id="photoIn" accept="image/*" hidden ${ended ? 'disabled' : ''}></label>
      <button type="button" class="ico ico-mic" data-action="rec-start" aria-label="ხმოვანი შეტყობინება" ${ended ? 'disabled' : ''}>${ICONS.mic}</button>
      <button class="ico ico-send" aria-label="გაგზავნა" ${ended ? 'disabled' : ''}>${ICONS.send}</button>
    </form>`}
    </section>`;

  const field = document.getElementById('field');
  if (field && !ended) { field.value = draft; if (hadFocus) field.focus(); }
  const msgs = document.getElementById('msgs');
  msgs.scrollTop = msgs.scrollHeight;
  // Photos change height when they load: keep the newest one in view
  msgs.querySelectorAll('img.pic').forEach((img) => img.complete || img.addEventListener('load', () => { msgs.scrollTop = msgs.scrollHeight; }, { once: true }));
}

// ---- Events ----------------------------------------------------------------
app.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  switch (el.dataset.action) {
    case 'start': startSearch(); break;
    case 'create-id': createId(); break;
    case 'share':
      navigator.share?.({ title: 'kavshiri.ge', text: `დამელაპარაკე kavshiri.ge-ზე, ჩემი ID: ${el.dataset.id}`, url: location.origin }).catch(() => {});
      break;
    case 'join-saved': joinRoom(el.dataset.id); break;
    case 'forget': forgetId(el.dataset.id); render(); break;
    case 'copy':
      navigator.clipboard?.writeText(el.dataset.id).then(() => { el.textContent = 'დაკოპირდა ✓'; }, () => {});
      break;
    case 'cancel': stopRecording(false); wipeMedia(); transport.cancel(); Object.assign(state, { screen: 'welcome', room: null, creating: false }); render(); break;
    case 'next': nextPartner(); break;
    case 'rec-start': startRecording(); break;
    case 'rec-send': stopRecording(true); break;
    case 'rec-cancel': stopRecording(false); break;
    case 'play': toggleAudio(Number(el.dataset.mid)); break;
    case 'reveal': {
      const m = state.messages.find((x) => x.mid === Number(el.dataset.mid));
      if (!m?.url) break;
      m.revealed = true;
      el.classList.add('opening'); // unblur in place
      setTimeout(render, 280);
      break;
    }
    case 'view': { const m = state.messages.find((x) => x.mid === Number(el.dataset.mid)); if (m?.url) openViewer(m.url); break; }
    case 'like':
      state.liked = !state.liked;
      if (state.liked) transport.like();
      render();
      if (state.liked) document.querySelector('.ico-like')?.classList.add('pop');
      break;
  }
});

app.addEventListener('submit', (e) => {
  e.preventDefault();
  if (e.target.id === 'join') return joinRoom(document.getElementById('joinId').value);
  const field = document.getElementById('field');
  const text = field.value.trim();
  if (!text || state.ended) return;
  const msg = { dir: 'out', text };
  transport.send(text, (res) => {
    if (res === true) return;
    msg.failed = res === 'contact'
      ? 'ბმულები და კონტაქტები აკრძალულია — ორმხრივი სიმპათიის შემდეგ შეძლებთ გაცვლას'
      : 'ვერ გაიგზავნა';
    render();
  });
  clearTimeout(typingTimer); if (typingOn) { typingOn = false; transport.typing(false); }
  field.value = '';
  document.getElementById('bar')?.classList.remove('has-text');
  state.escArmed = false;
  push(msg);
  document.getElementById('field').focus();
});

// Tell the partner we're typing
let typingOn = false, typingTimer = null;
app.addEventListener('change', (e) => {
  if (e.target.id !== 'photoIn') return;
  const file = e.target.files?.[0];
  e.target.value = '';
  pickPhoto(file);
});
// No right-click "Save image" on chat photos
app.addEventListener('contextmenu', (e) => { if (e.target.closest('.pic')) e.preventDefault(); });

app.addEventListener('input', (e) => {
  if (e.target.id !== 'field' || state.ended) return;
  document.getElementById('bar')?.classList.toggle('has-text', !!e.target.value.trim());
  if (!typingOn) { typingOn = true; transport.typing(true); }
  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => { typingOn = false; transport.typing(false); }, 2000);
});

// Desktop: Esc once arms, Esc twice = next partner
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || state.screen !== 'chat') return;
  if (viewer) return closeViewer();
  if (rec) return stopRecording(false);
  if (state.ended || state.escArmed) return nextPartner();
  state.escArmed = true; render();
});

render();
