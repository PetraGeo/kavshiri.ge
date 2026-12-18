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
const io = new Server(server, { maxHttpBufferSize: 1e4 });

app.use(express.static(path.join(__dirname, 'public')));

const queue = [];             // sockets waiting for a partner
const partnerOf = new Map();  // socket.id -> partner socket

// Contact IDs: created on a mutual like; typing the ID on the landing page
// opens a private room, and the other person joins it with the same ID.
// Kept in memory — they are lost when the server restarts.
const contactIds = new Set();
const roomWaiting = new Map(); // contact ID -> socket waiting in that room
const ID_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I

function newContactId() {
  let id;
  do {
    id = '';
    for (let i = 0; i < 6; i++) id += ID_CHARS[Math.floor(Math.random() * ID_CHARS.length)];
  } while (contactIds.has(id));
  contactIds.add(id);
  return id;
}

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
  a.emit('matched');
  b.emit('matched');
}

function joinRoom(socket, raw) {
  const id = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  leaveChat(socket);
  removeFromQueue(socket);
  if (!contactIds.has(id)) return socket.emit('room-error');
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
    !b.data.blocked.has(a.id)
  );
}

function findPartner(socket) {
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
  socket.emit('online', io.engine.clientsCount);

  socket.on('find', () => {
    findPartner(socket);
  });

  socket.on('message', (text, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    const partner = partnerOf.get(socket.id);
    if (!partner || typeof text !== 'string') return reply(false);
    text = text.trim().slice(0, MAX_MSG_LEN);
    if (!text) return reply(false);
    if (isRateLimited(socket)) return reply(false);
    partner.emit('message', { text, ts: Date.now() });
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
    if (!partner) return;
    socket.data.liked = partner.id;
    if (partner.data.liked === socket.id) {
      const id = socket.data.pairId || newContactId();
      socket.data.pairId = partner.data.pairId = id;
      socket.emit('mutual-like', id);
      partner.emit('mutual-like', id);
    }
  });

  socket.on('join', (id) => joinRoom(socket, id));

  socket.on('leave', () => {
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

server.listen(PORT, () => {
  console.log(`kavshiri.ge running on http://localhost:${PORT}`);
});
