// Kavshiri — single-page client.
// States: welcome -> searching -> chat -> (ended) -> searching ...
// The UI talks to a "transport". DemoTransport fakes strangers so the design
// can be tested locally; swap it for SocketTransport once server.js exists.

const ICONS = {
  next: '<svg viewBox="0 0 24 24"><path d="M5 5l8 7-8 7M13 5l8 7-8 7"/></svg>',
  send: '<svg viewBox="0 0 24 24"><path d="M4 12l16-8-6 16-2-7z"/></svg>',
  heart: '<svg viewBox="0 0 24 24"><path d="M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.5-7 10-7 10z"/></svg>',
  flag: '<svg viewBox="0 0 24 24"><path d="M5 21V4M5 4h11l-2 4 2 4H5"/></svg>',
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
const isId = (x) => typeof x === 'string' && /^[A-Z0-9]{4,8}$/.test(x);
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
const socket = io();
const transport = {
  on(event, fn) {
    const map = { connected: 'matched', partnerLeft: 'partner-left', mutualLike: 'mutual-like' };
    if (event === 'message') return socket.on('message', (m) => fn(m.text));
    socket.on(map[event] || event, fn);
  },
  find()   { socket.emit('find'); },
  join(id) { socket.emit('join', id); },
  cancel() { socket.emit('leave'); },
  send(t)  { socket.emit('message', t); },
  next()   { /* find() moves us to a new partner */ },
  like()   { socket.emit('like'); },
  report() { socket.emit('block'); },
  typing(on) { socket.emit('typing', on); },
};
// Connection lost mid-chat -> show "left" state
socket.on('disconnect', () => {
  if (state.screen === 'chat' && !state.ended) {
    state.ended = true;
    push({ dir: 'sys', kind: 'left', text: 'კავშირი გაწყდა — შეეხე „შემდეგს“' });
  } else if (state.screen === 'searching') {
    socket.once('connect', () => state.screen === 'searching' && (state.room ? transport.join(state.room) : transport.find()));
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
  push({ dir: 'sys', kind: 'left', text: 'თანამოსაუბრემ დატოვა ჩათი — შეეხე „შემდეგს“' });
});
transport.on('mutualLike', (id) => {
  if (!id) return push({ dir: 'sys', kind: 'like', text: 'ორმხრივი სიმპათია!' });
  saveId(id);
  state.contactId = id;
  push({ dir: 'sys', kind: 'like', id, text: `ორმხრივი სიმპათია! თქვენი ID: ${id}` });
  heartBurst();
});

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
socket.on('room-waiting', (id) => { state.room = id; render(); });
socket.on('room-error', () => {
  Object.assign(state, { screen: 'welcome', room: null, joinError: true });
  render();
});

function push(msg) { msg.fresh = true; state.messages.push(msg); render(); }

// ---- Actions ---------------------------------------------------------------
function joinRoom(raw) {
  const id = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!id) return;
  Object.assign(state, { screen: 'searching', messages: [], sheetOpen: false, escArmed: false, room: id, joinError: false });
  render();
  transport.join(id);
}
function startSearch() {
  Object.assign(state, { screen: 'searching', messages: [], sheetOpen: false, escArmed: false, room: null, joinError: false });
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
        <input class="field" id="joinId" maxlength="8" autocomplete="off" autocapitalize="characters" spellcheck="false"
               placeholder="ID-ით დაკავშირება" aria-label="კონტაქტის ID">
        <button class="btn btn-join">დაკავშირება</button>
      </form>
      ${state.joinError ? '<p class="join-err">ასეთი ID არ არსებობს</p>' : ''}
      ${ids.length ? `<div class="ids"><span>შენი კონტაქტები:</span>${ids.map((id) =>
        `<span class="chip"><button data-action="join-saved" data-id="${esc(id)}">${esc(id)}</button><button class="x" data-action="forget" data-id="${esc(id)}" aria-label="წაშლა">×</button></span>`).join('')}</div>` : ''}
    </div>`;
}

function renderSearching() {
  app.innerHTML = `
    <div class="center">
      <div class="logo wave" role="img" aria-label="kavshiri.ge">${[...'kavs'].map((c)=>`<span class="kv">${c}</span>`).join('')}${[...'hiri'].map((c)=>`<span class="hr">${c}</span>`).join('')}${[...'.ge'].map((c)=>`<span>${c}</span>`).join('')}</div><p>${state.room
      ? `ID <b>${esc(state.room)}</b> — ველოდებით თანამოსაუბრეს…<br>მეორემაც ეს ID უნდა შეიყვანოს`
      : 'ვეძებთ თანამოსაუბრეს…'}</p>${onlinePill()}</div>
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
    html += `<div class="b ${m.dir}${prev && prev !== m.dir ? ' gap' : ''}${fresh}">${esc(m.text)}</div>`;
    prev = m.dir;
  }
  if (state.partnerTyping && !state.ended) html += '<div class="typing-b" aria-label="წერს…"><i></i><i></i><i></i></div>';
  state.messages.forEach((m) => (m.fresh = false));

  const ended = state.ended;
  const ids = savedIds();
  app.innerHTML = `
    <aside class="side">
      ${LOGO}
      <button class="btn btn-start" data-action="next">${ICONS.next} ახალი თანამოსაუბრე</button>
      <div class="side-t">შენი კონტაქტები</div>
      ${ids.length ? `<ul class="side-list">${ids.map((id) => `<li><button data-action="join-saved" data-id="${esc(id)}"
        class="${id === state.contactId ? 'on' : ''}"><span class="dot-like">♥</span>${esc(id)}</button></li>`).join('')}</ul>`
        : '<p class="side-empty">ორმხრივი გულის შემდეგ კონტაქტი აქ გამოჩნდება</p>'}
      <p class="side-hint"><kbd>Esc</kbd> ორჯერ — შემდეგი<br><kbd>Enter</kbd> — გაგზავნა</p>
    </aside>
    <section class="main">
    <header class="hd">

      <div class="who"><div class="t">ის</div>
        <div class="st">${ended ? 'დატოვა ჩათი' : '<span class="d"></span>ონლაინ'}</div></div>
      ${state.contactId ? `<div class="myid">თქვენი ID<b>${esc(state.contactId)}</b></div>` : ''}
      <button class="ico ico-like" data-action="like" aria-pressed="${state.liked}" aria-label="მომეწონა" ${ended ? 'disabled' : ''}>${ICONS.heart}</button>
      <button class="ico ico-flag" data-action="report" aria-label="დარეპორტება">${ICONS.flag}</button>
    </header>
    <div class="msgs" id="msgs">${html}</div>
    <form class="bar" id="bar">
      <button type="button" class="ico ico-next" data-action="next" aria-label="${state.escArmed ? 'დარწმუნებული ხარ? კიდევ Esc' : 'შემდეგი'}">${ICONS.next}</button>
      <input class="field" id="field" enterkeyhint="send" autocomplete="off" maxlength="1000"
             placeholder="${ended ? 'საუბარი დასრულდა' : 'შეტყობინება…'}" aria-label="შეტყობინება" ${ended ? 'disabled' : ''}>
      <button class="ico ico-send" aria-label="გაგზავნა" ${ended ? 'disabled' : ''}>${ICONS.send}</button>
    </form>
    </section>
    ${state.sheetOpen ? `
    <div class="sheet" data-action="close-sheet">
      <div class="pane" role="dialog" aria-label="დარეპორტება">
        <h3>რატომ არეპორტებ?</h3>
        <button class="opt" data-action="report-reason" data-reason="spam">სპამი ან რეკლამა</button>
        <button class="opt" data-action="report-reason" data-reason="abuse">შეურაცხყოფა</button>
        <button class="opt danger" data-action="report-reason" data-reason="other">დარეპორტება და შემდეგი</button>
        <button class="opt" data-action="close-sheet">გაუქმება</button>
      </div>
    </div>` : ''}`;

  const field = document.getElementById('field');
  if (!ended) { field.value = draft; if (hadFocus) field.focus(); }
  const msgs = document.getElementById('msgs');
  msgs.scrollTop = msgs.scrollHeight;
}

// ---- Events ----------------------------------------------------------------
app.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  // Clicking inside the sheet pane should not close it
  if (el.classList.contains('sheet') && e.target !== el) return;
  switch (el.dataset.action) {
    case 'start': startSearch(); break;
    case 'join-saved': joinRoom(el.dataset.id); break;
    case 'forget': forgetId(el.dataset.id); render(); break;
    case 'copy':
      navigator.clipboard?.writeText(el.dataset.id).then(() => { el.textContent = 'დაკოპირდა ✓'; }, () => {});
      break;
    case 'cancel': transport.cancel(); Object.assign(state, { screen: 'welcome', room: null }); render(); break;
    case 'next': nextPartner(); break;
    case 'like':
      state.liked = !state.liked;
      if (state.liked) transport.like();
      render();
      if (state.liked) document.querySelector('.ico-like')?.classList.add('pop');
      break;
    case 'report': state.sheetOpen = true; render(); break;
    case 'close-sheet': state.sheetOpen = false; render(); break;
    case 'report-reason': transport.report(el.dataset.reason); nextPartner(); break;
  }
});

app.addEventListener('submit', (e) => {
  e.preventDefault();
  if (e.target.id === 'join') return joinRoom(document.getElementById('joinId').value);
  const field = document.getElementById('field');
  const text = field.value.trim();
  if (!text || state.ended) return;
  transport.send(text);
  clearTimeout(typingTimer); if (typingOn) { typingOn = false; transport.typing(false); }
  field.value = '';
  state.escArmed = false;
  push({ dir: 'out', text });
  document.getElementById('field').focus();
});

// Tell the partner we're typing
let typingOn = false, typingTimer = null;
app.addEventListener('input', (e) => {
  if (e.target.id !== 'field' || state.ended) return;
  if (!typingOn) { typingOn = true; transport.typing(true); }
  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => { typingOn = false; transport.typing(false); }, 2000);
});

// Desktop: Esc once arms, Esc twice = next partner
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || state.screen !== 'chat') return;
  if (state.sheetOpen) { state.sheetOpen = false; return render(); }
  if (state.ended || state.escArmed) return nextPartner();
  state.escArmed = true; render();
});

render();
