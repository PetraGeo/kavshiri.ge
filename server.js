const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3000;
const MAX_MSG_LEN = 1000;
const RATE_WINDOW_MS = 5000;
const RATE_MAX = 8; // max messages per window

const app = express();
const server = http.createServer(app);
// 3 MB per packet so a compressed photo or a 1-minute voice note fits
const io = new Server(server, { maxHttpBufferSize: 3e6 });

// Photos and voice notes are relayed straight to the partner and never written
// anywhere: the server keeps no copy once the packet is forwarded.
const MAX_MEDIA_BYTES = 2.5e6;
const MEDIA_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/aac']);
const MEDIA_WINDOW_MS = 60000;
const MEDIA_MAX = 10; // per minute

app.use(express.static(path.join(__dirname, 'public')));

const queue = [];             // sockets waiting for a partner
const partnerOf = new Map();  // socket.id -> partner socket

// Contact IDs: created on a mutual like; typing the ID on the landing page
// opens a private room, and the other person joins it with the same ID.
// Stored by db.js (Postgres when DATABASE_URL is set, otherwise memory).
// IDs are 6 digits (100000–999999), easy to say out loud or type on a phone.
const ids = require('./db');
const guard = require('./guard');
const roomWaiting = new Map(); // contact ID -> socket waiting in that room

function leaveRoom(socket) {
  const id = socket.data.room;
  if (id && roomWaiting.get(id) === socket) roomWaiting.delete(id);
  socket.data.room = null;
}

function removeFromQueue(socket) {
  const i = queue.indexOf(socket);
  if (i !== -1) queue.splice(i, 1);
  leaveRoom(socket);
}

function pair(a, b, roomId = null) {
  partnerOf.set(a.id, b);
  partnerOf.set(b.id, a);
  a.data.lastPartner = b.id;
  b.data.lastPartner = a.id;
  a.data.liked = b.data.liked = null;
  a.data.pairId = b.data.pairId = roomId; // re-liking in a room keeps its ID
  // Contacts/links are allowed only between people who already know each other:
  // after a mutual like, or in an ID room.
  a.data.contactsOk = b.data.contactsOk = !!roomId;
  a.data.matchedAt = b.data.matchedAt = Date.now();
  a.emit('matched');
  b.emit('matched');
}

// Guessing protection: per IP, at most 10 wrong IDs and 10 new IDs per 10 minutes
const LIMIT_WINDOW_MS = 10 * 60 * 1000;
const LIMIT_MAX = 10;
const ipHits = new Map(); // "kind:ip" -> [timestamps]
function clientIp(socket) {
  const fwd = socket.handshake.headers['x-forwarded-for'];
  return (typeof fwd === 'string' && fwd.split(',')[0].trim()) || socket.handshake.address;
}
function ipLimited(socket, kind, record) {
  const key = kind + ':' + clientIp(socket);
  const now = Date.now();
  const hits = (ipHits.get(key) || []).filter((t) => now - t < LIMIT_WINDOW_MS);
  if (record) hits.push(now);
  if (hits.length) ipHits.set(key, hits); else ipHits.delete(key);
  return hits.length > LIMIT_MAX || (!record && hits.length >= LIMIT_MAX);
}
setInterval(() => { // forget old entries
  const now = Date.now();
  for (const [k, hits] of ipHits) if (hits.every((t) => now - t >= LIMIT_WINDOW_MS)) ipHits.delete(k);
}, LIMIT_WINDOW_MS).unref();

async function createId(socket) {
  if (ipLimited(socket, 'create', true)) return socket.emit('room-error', 'limit');
  const seq = ++socket.data.seq;
  let id;
  try { id = await ids.create(); } catch (err) { console.error(err.message); return socket.emit('room-error', 'server'); }
  if (seq === socket.data.seq && socket.connected) enterRoom(socket, id);
}

async function joinRoom(socket, raw) {
  const id = String(raw || '').replace(/\D/g, '');
  leaveChat(socket);
  removeFromQueue(socket);
  if (ipLimited(socket, 'wrong', false)) return socket.emit('room-error', 'limit');
  const seq = ++socket.data.seq; // a newer action (cancel, find…) makes this one stale
  let ok;
  try { ok = /^\d{6}$/.test(id) && await ids.has(id); } catch (err) { console.error(err.message); return socket.emit('room-error', 'server'); }
  if (seq !== socket.data.seq || !socket.connected) return;
  if (!ok) { ipLimited(socket, 'wrong', true); return socket.emit('room-error', 'unknown'); }
  ids.touch(id).catch(() => {});
  enterRoom(socket, id);
}

function enterRoom(socket, id) {
  leaveChat(socket);
  removeFromQueue(socket);
  const other = roomWaiting.get(id);
  if (other && other !== socket && other.connected) {
    roomWaiting.delete(id);
    other.data.room = null;
    return pair(socket, other, id);
  }
  roomWaiting.set(id, socket);
  socket.data.room = id;
  socket.emit('room-waiting', id);
}

function leaveChat(socket) {
  const partner = partnerOf.get(socket.id);
  if (!partner) return;
  partnerOf.delete(socket.id);
  partnerOf.delete(partner.id);
  partner.emit('partner-left');
}

function canPair(a, b) {
  return (
    a !== b &&
    b.connected &&
    !a.data.blocked.has(b.id) &&
    !b.data.blocked.has(a.id) &&
    guard.isFlagged(a) === guard.isFlagged(b) // suspected bots only meet each other
  );
}

function findPartner(socket) {
  socket.data.seq++;
  leaveChat(socket);
  removeFromQueue(socket);

  // Prefer someone other than the last partner; fall back to anyone allowed.
  let idx = queue.findIndex((s) => canPair(socket, s) && s.id !== socket.data.lastPartner);
  if (idx === -1) idx = queue.findIndex((s) => canPair(socket, s));
  if (idx === -1) {
    queue.push(socket);
    return;
  }

  pair(socket, queue.splice(idx, 1)[0]);
}

function isMediaLimited(socket) {
  const now = Date.now();
  socket.data.mediaHits = (socket.data.mediaHits || []).filter((t) => now - t < MEDIA_WINDOW_MS);
  if (socket.data.mediaHits.length >= MEDIA_MAX) return true;
  socket.data.mediaHits.push(now);
  return false;
}

function isRateLimited(socket) {
  const now = Date.now();
  const hits = socket.data.hits.filter((t) => now - t < RATE_WINDOW_MS);
  socket.data.hits = hits;
  if (hits.length >= RATE_MAX) return true;
  hits.push(now);
  return false;
}

io.on('connection', (socket) => {
  socket.data.blocked = new Set();
  socket.data.hits = [];
  socket.data.seq = 0; // bumps on every find/join/leave so slow DB lookups can't act late
  socket.data.key = guard.keyFor(socket);
  socket.emit('online', io.engine.clientsCount);

  socket.on('find', () => {
    guard.onFind(socket);
    findPartner(socket);
  });

  socket.on('message', (text, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    const partner = partnerOf.get(socket.id);
    if (!partner || typeof text !== 'string') return reply(false);
    text = text.trim().slice(0, MAX_MSG_LEN);
    if (!text) return reply(false);
    if (isRateLimited(socket)) return reply(false);
    if (!socket.data.contactsOk && guard.hasContact(text)) return reply('contact');
    guard.onMessage(socket, partner, text);
    partner.emit('message', { text, ts: Date.now() });
    reply(true);
  });

  socket.on('media', (m, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    const partner = partnerOf.get(socket.id);
    if (!partner || !m || typeof m !== 'object') return reply(false);
    const kind = m.kind === 'image' || m.kind === 'audio' ? m.kind : null;
    const type = String(m.type || '').split(';')[0].trim().toLowerCase();
    const data = m.data;
    if (!kind || !MEDIA_TYPES.has(type) || !type.startsWith(kind === 'image' ? 'image/' : 'audio/')) return reply(false);
    if (!Buffer.isBuffer(data) || data.length === 0 || data.length > MAX_MEDIA_BYTES) return reply(false);
    if (isMediaLimited(socket)) return reply(false);
    const dur = Math.max(0, Math.min(120, Number(m.dur) || 0));
    partner.emit('media', { kind, type, data, dur, ts: Date.now() });
    reply(true);
  });

  socket.on('typing', (on) => {
    partnerOf.get(socket.id)?.emit('typing', !!on);
  });

  socket.on('block', () => {
    const partner = partnerOf.get(socket.id);
    if (partner) {
      socket.data.blocked.add(partner.id);
      partner.data.blocked.add(socket.id);
    }
    leaveChat(socket);
  });

  socket.on('like', () => {
    const partner = partnerOf.get(socket.id);
    if (!partner || socket.data.liked === partner.id) return; // once per chat
    socket.data.liked = partner.id;
    if (partner.data.liked === socket.id) {
      const give = (id) => {
        socket.data.pairId = partner.data.pairId = id;
        socket.data.contactsOk = partner.data.contactsOk = true;
        socket.emit('mutual-like', id);
        partner.emit('mutual-like', id);
      };
      if (socket.data.pairId) give(socket.data.pairId);
      else ids.create().then(give, (err) => console.error(err.message));
    } else {
      partner.emit('liked-you'); // one-sided: let them know
    }
  });

  socket.on('join', (id) => joinRoom(socket, id));
  socket.on('create-id', () => createId(socket));

  socket.on('leave', () => {
    socket.data.seq++;
    leaveChat(socket);
    removeFromQueue(socket);
  });

  socket.on('disconnect', () => {
    leaveChat(socket);
    removeFromQueue(socket);
  });
});

// Broadcast online count periodically instead of on every connect/disconnect.
let lastOnline = -1;
setInterval(() => {
  const n = io.engine.clientsCount;
  if (n !== lastOnline) {
    lastOnline = n;
    io.emit('online', n);
  }
}, 2000);

ids.init().then(
  () => server.listen(PORT, () => console.log(`kavshiri.ge running on http://localhost:${PORT} (IDs: ${ids.kind})`)),
  (err) => { console.error('Database init failed:', err.message); process.exit(1); }
);
