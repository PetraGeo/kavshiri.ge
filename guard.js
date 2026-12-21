// Spam & bot protection. Everything here lives in memory for a few hours at
// most and is never written anywhere: no message text is kept (only a short
// hash, for 30 minutes, to spot the same text being sent to many people).
//
// Who is "who": the browser sends a random device code (localStorage). Mobile
// carriers put many people behind one IP, so IPs are only a fallback for
// clients that don't send a code (typically scripts).
const crypto = require('crypto');

const MIN = 60e3;
const FLAG_MS = 3 * 60 * MIN;      // suspicious users are shadow-matched for 3 h
const STRIKE_WINDOW = 30 * MIN;    // 2 strikes within 30 min = flagged
const DUP_WINDOW = 30 * MIN;
const DUP_PARTNERS = 4;            // same text to 4+ different people = bot
const DUP_MIN_LEN = 20;            // short greetings ("გამარჯობა") are normal to repeat
const FAST_MS = 1500;              // a long message within 1.5 s of connecting
const FAST_MIN_LEN = 40;
const FIND_PER_MIN = 15;           // more than 15 new partners a minute

const flagged = new Map(); // key -> until (ms)
const strikes = new Map(); // key -> [timestamps]
const dupes = new Map();   // key -> Map(hash -> { partners: Set, first })
const finds = new Map();   // key -> [timestamps]

// ---- Identity ------------------------------------------------------------------
function keyFor(socket) {
  const d = socket.handshake.auth?.d;
  if (typeof d === 'string' && /^[a-z0-9]{16,40}$/.test(d)) return 'd:' + d;
  const fwd = socket.handshake.headers['x-forwarded-for'];
  return 'ip:' + ((typeof fwd === 'string' && fwd.split(',')[0].trim()) || socket.handshake.address);
}

function isFlagged(socket) {
  const until = flagged.get(socket.data.key);
  if (!until) return false;
  if (until > Date.now()) return true;
  flagged.delete(socket.data.key);
  return false;
}

function strike(socket, why) {
  const now = Date.now();
  const list = (strikes.get(socket.data.key) || []).filter((t) => now - t < STRIKE_WINDOW);
  list.push(now);
  strikes.set(socket.data.key, list);
  if (list.length >= 2) flag(socket, why);
}

function flag(socket, why) {
  if (!isFlagged(socket)) console.log(`guard: shadow-matching a client for 3 h (${why})`);
  flagged.set(socket.data.key, Date.now() + FLAG_MS);
}

// ---- 1. Links & contacts ----------------------------------------------------------
const LINK = /(https?:\/\/|www\.|\bt\.me\/|\b[a-z0-9-]{2,}\.(com|ge|net|org|ru|me|io|xyz|info|biz|link|site|online|club|top|shop|store|app|live|pro|vip|cc|ly|gg|to|tv|co)\b)/i;
const HANDLE = /(^|\s)@[a-z0-9_.]{3,}/i;
const APPS = /(telegr|\btg\b|whats\s*app|watsap|vatsap|viber|vaiber|instagram|\binsta\b|\binst\b|snapchat|snap\s*:|onlyfans|discord|facebook|\bfb\b|messenger|ტელეგრამ|ვოტსაპ|ვაცაპ|ვაიბერ|ინსტაგრამ|(?:^|\s)ინსტა(?:$|\s|[,.!?])|სნეპჩატ|ფეისბუქ|მესენჯერ|დისქორდ)/i;

function hasContact(text) {
  // "599 12 34 56", "599-123-456", "+995(599)..." -> join digits split by spaces/dots/dashes
  const joined = text.replace(/(\d)[\s.\-()/]+(?=\d)/g, '$1');
  if (/\d{7,}/.test(joined)) return true; // phone numbers (6-digit chat IDs stay allowed)
  return LINK.test(text) || HANDLE.test(text) || APPS.test(text);
}

// ---- 2 & 3. Behaviour --------------------------------------------------------------
function onMessage(socket, partner, text) {
  const now = Date.now();
  // Same long text to many different people
  const norm = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  if (norm.length >= DUP_MIN_LEN) {
    const hash = crypto.createHash('sha1').update(norm).digest('base64').slice(0, 12);
    let byHash = dupes.get(socket.data.key);
    if (!byHash) dupes.set(socket.data.key, (byHash = new Map()));
    let e = byHash.get(hash);
    if (!e || now - e.first > DUP_WINDOW) byHash.set(hash, (e = { partners: new Set(), first: now }));
    e.partners.add(partner.id);
    if (e.partners.size >= DUP_PARTNERS) flag(socket, 'same text to many people');
  }
  // A long message right after connecting: nobody types that fast
  if (text.length >= FAST_MIN_LEN && now - (socket.data.matchedAt || 0) < FAST_MS) strike(socket, 'instant long message');
}

function onFind(socket) {
  const now = Date.now();
  const list = (finds.get(socket.data.key) || []).filter((t) => now - t < MIN);
  list.push(now);
  finds.set(socket.data.key, list);
  if (list.length > FIND_PER_MIN) strike(socket, 'too many new partners');
}

// Forget old entries
setInterval(() => {
  const now = Date.now();
  for (const [k, until] of flagged) if (until <= now) flagged.delete(k);
  for (const [k, l] of strikes) if (l.every((t) => now - t >= STRIKE_WINDOW)) strikes.delete(k);
  for (const [k, l] of finds) if (l.every((t) => now - t >= MIN)) finds.delete(k);
  for (const [k, m] of dupes) {
    for (const [h, e] of m) if (now - e.first > DUP_WINDOW) m.delete(h);
    if (!m.size) dupes.delete(k);
  }
}, 5 * MIN).unref();

module.exports = { keyFor, isFlagged, hasContact, onMessage, onFind };
