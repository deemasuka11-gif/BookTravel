'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');

const FEE = 10;                                    // booking fee (ZMW), always set by the server
const CAT = 2 * 3600e3, DAY = 864e5, SESSION_MS = 12 * 3600e3;   // Zambia is UTC+2, no daylight saving
const cat = ms => new Date(ms + CAT).toISOString();              // Zambia wall-clock time as ISO text
const today = () => cat(Date.now()).slice(0, 10), dayOf = iso => cat(Date.parse(iso)).slice(0, 10);
const departMs = t => Date.parse(`${t.date}T${t.dep}:00Z`) - CAT;
const sha = s => crypto.createHash('sha256').update(s).digest();
const eq = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));
const titleCase = s => s.trim().replace(/\s+/g, ' ').toLowerCase().replace(/(^|[\s-])\S/g, m => m.toUpperCase());
const phoneOf = v => { const m = /^(?:\+?260|0)([79]\d{8})$/.exec(String(v || '').replace(/[\s\-().]/g, '')); return m ? '0' + m[1] : null; };
const validDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;
const validTime = t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
const fail = (status, message) => Object.assign(new Error(message), { status });

function createServer(cfg) {
  const secret = cfg.secret || crypto.randomBytes(32).toString('hex');
  const loginOn = String(cfg.password || '').length >= 8;

  // ---- storage: loaded once, saved atomically; a corrupt file stops the server instead of being overwritten
  const db = (() => {
    try { const d = JSON.parse(fs.readFileSync(cfg.file, 'utf8')); return { trips: d.trips || [], bookings: d.bookings || [] }; }
    catch (e) { if (e.code === 'ENOENT') return { trips: [], bookings: [] }; throw new Error(`Cannot read ${cfg.file}; refusing to start so existing data is not overwritten. ${e.message}`); }
  })();
  db.trips.forEach(t => { t.bookedSeats = t.bookedSeats || []; });
  db.bookings.forEach(b => { if (b.fare == null) { const t = db.trips.find(x => x.id === b.tripId); b.fare = t ? t.price : 0; b.fee = b.fee ?? FEE; b.total = b.fare + b.fee; } });
  const save = () => { const tmp = cfg.file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(db, null, 2)); fs.renameSync(tmp, cfg.file); };
  const uid = (prefix, lo, hi, used) => { let id; do id = prefix + crypto.randomInt(lo, hi); while (used.some(x => x.id === id)); return id; };
  const tripOf = id => db.trips.find(t => t.id === id);
  const pub = t => ({ ...t, fee: FEE });
  const view = b => { const t = tripOf(b.tripId) || {}; return { ...b, from: t.from, to: t.to, date: t.date, dep: t.dep, busReg: t.busReg }; };

  // ---- sessions: signed, expiring cookie (no password ever stored in the cookie)
  const sign = s => crypto.createHmac('sha256', secret).update(s).digest('base64url');
  const makeToken = () => { const p = Buffer.from(JSON.stringify({ u: cfg.user, exp: Date.now() + SESSION_MS })).toString('base64url'); return p + '.' + sign(p); };
  const session = req => {
    const m = /(?:^|;\s*)bt_session=([^;]+)/.exec(req.headers.cookie || ''); if (!m) return null;
    const [p, s] = m[1].split('.'); if (!p || !s) return null;
    const a = Buffer.from(sign(p)), b = Buffer.from(s); if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    try { const d = JSON.parse(Buffer.from(p, 'base64url')); return d.exp > Date.now() ? d : null; } catch { return null; }
  };
  const cookie = (v, age) => `bt_session=${v}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${cfg.secure ? '; Secure' : ''}`;
  const fails = new Map();
  const limited = ip => { const f = fails.get(ip); if (f && Date.now() >= f.until) fails.delete(ip); return !!(fails.get(ip) && fails.get(ip).n >= 5); };
  const noteFail = ip => { const f = fails.get(ip) || { n: 0 }; f.n++; f.until = Date.now() + 15 * 60e3; fails.set(ip, f); };
  const ipOf = req => (req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress;

  // ---- http helpers
  const send = (res, status, data, type = 'application/json', extra = {}) => {
    res.writeHead(status, { 'Content-Type': type + (type.startsWith('text') ? '; charset=utf-8' : ''), 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin', 'Cache-Control': 'no-store', ...extra });
    res.end(type === 'application/json' ? JSON.stringify(data) : data);
  };
  const page = (res, f) => send(res, 200, fs.readFileSync(path.join(__dirname, f), 'utf8'), 'text/html');
  const body = req => new Promise((ok, bad) => {
    let s = '', n = 0;
    req.on('data', c => { n += c.length; if (n > 10000) { bad(fail(413, 'Request too large.')); req.destroy(); } else s += c; });
    req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch { bad(fail(400, 'Invalid request.')); } });
    req.on('error', bad);
  });

  // ---- operator statistics (all numbers come from real bookings)
  function stats() {
    const t0 = today(), month = t0.slice(0, 7), yest = cat(Date.now() - DAY).slice(0, 10);
    const bk = db.bookings, upcoming = db.trips.filter(t => t.date >= t0);
    const todays = db.trips.filter(t => t.date === t0).sort((a, b) => a.dep.localeCompare(b.dep));
    const onSale = new Set(upcoming.map(t => t.id));
    const sum = list => list.reduce((s, b) => s + b.fare, 0);
    const fleet = new Set(db.trips.map(t => t.busReg)), out = new Set(todays.map(t => t.busReg));
    return {
      operator: cfg.operatorName, date: t0,
      todayBookings: bk.filter(b => dayOf(b.createdAt) === t0).length, yesterdayBookings: bk.filter(b => dayOf(b.createdAt) === yest).length,
      seatsSold: bk.filter(b => onSale.has(b.tripId)).length, seatsOffered: upcoming.reduce((s, t) => s + t.seats, 0),
      revenueMonth: sum(bk.filter(b => dayOf(b.createdAt).startsWith(month))),
      activeTrips: upcoming.length, departingToday: todays.length,
      departures: todays.map(t => {
        const n = t.bookedSeats.length, mins = (departMs(t) - Date.now()) / 6e4;
        return { id: t.id, from: t.from, to: t.to, dep: t.dep, busReg: t.busReg, booked: n, seats: t.seats, percent: Math.round(n / t.seats * 100),
          status: mins < 0 ? 'Departed' : n >= t.seats ? 'Full' : mins <= 60 ? 'Boarding soon' : 'Open' };
      }),
      recent: bk.slice(-5).reverse().map(view),
      weekly: [...Array(7)].map((_, i) => { const d = cat(Date.now() - (6 - i) * DAY).slice(0, 10);
        return { date: d, day: new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' }), revenue: sum(bk.filter(b => dayOf(b.createdAt) === d)) }; }),
      fleet: { total: fleet.size, onRoute: out.size, available: fleet.size - out.size },
    };
  }

  const server = http.createServer(async (req, res) => {
    try {
      const p = new URL(req.url, 'http://x').pathname, m = req.method, authed = !!session(req);
      const need = () => { if (!authed) throw fail(401, 'Please log in.'); };if (req.headers['cf-connecting-ip']) req.headers['x-forwarded-for'] = req.headers['cf-connecting-ip'];

      if (m === 'GET') {
        if (p === '/' || p === '/passenger.html') return page(res, 'passenger.html');
        if (p === '/operator.html') return page(res, authed ? 'operator.html' : 'login.html');
        if (p === '/api/trips') return send(res, 200, db.trips.map(pub));
        if (p === '/api/operator/stats') { need(); return send(res, 200, stats()); }
        if (p === '/api/operator/bookings') { need(); return send(res, 200, db.bookings.map(view).reverse()); }
      }

      if (m === 'POST' && p === '/api/operator/login') {
        const ip = ipOf(req); if (limited(ip)) throw fail(429, 'Too many attempts. Try again in 15 minutes.');
        const b = await body(req);
        if (!loginOn) throw fail(503, 'Operator login is not configured on the server.');
        if (!(eq(String(b.username || '').trim().toLowerCase(), cfg.user.toLowerCase()) & eq(String(b.password || ''), cfg.password))) { noteFail(ip); throw fail(401, 'Incorrect username or password.'); }
        fails.delete(ip);
        return send(res, 200, { ok: true }, 'application/json', { 'Set-Cookie': cookie(makeToken(), SESSION_MS / 1000) });
      }
      if (m === 'POST' && p === '/api/operator/logout') return send(res, 200, { ok: true }, 'application/json', { 'Set-Cookie': cookie('', 0) });

      if (m === 'POST' && p === '/api/trips') {
        need(); const b = await body(req);
        const from = titleCase(String(b.from || '')), to = titleCase(String(b.to || '')), busReg = String(b.busReg || '').trim().toUpperCase().slice(0, 15);
        const price = Number(b.price), seats = Number(b.seats), arr = b.arr || '';
        if (!from || !to || !b.date || !b.dep || !busReg || !b.price || !b.seats) throw fail(400, 'Please complete all required trip fields.');
        if (from === to) throw fail(400, 'From and To must be different places.');
        if (!validDate(b.date) || !validTime(b.dep) || (arr && !validTime(arr))) throw fail(400, 'Invalid date or time.');
        if (b.date < today()) throw fail(400, 'Travel date cannot be in the past.');
        if (!(price > 0 && price <= 10000)) throw fail(400, 'Enter a fare between K1 and K10,000.');
        if (!Number.isInteger(seats) || seats < 1 || seats > 80) throw fail(400, 'Seat capacity must be a whole number from 1 to 80.');
        const trip = { id: uid('BT-TRIP-', 10000, 99999, db.trips), operator: cfg.operatorName, from, to, date: b.date, dep: b.dep, arr, price, busReg, seats, bookedSeats: [] };
        db.trips.push(trip);
        try { save(); } catch (e) { db.trips.pop(); throw e; }
        return send(res, 201, pub(trip));
      }

      if (m === 'POST' && p === '/api/bookings') {const ip = ipOf(req), now = Date.now(), L = ((global.bookLog = global.bookLog || new Map()).get(ip) || []).filter(t => now - t < 3600e3); if (L.length >= 10) throw fail(429, 'Too many bookings from this connection. Try again in an hour.'); L.push(now); global.bookLog.set(ip, L);
        const b = await body(req);                       // read the body FIRST; everything below is synchronous, so no two bookings can interleave
        const trip = tripOf(b.tripId); if (!trip) throw fail(404, 'Trip not found.');
        const name = String(b.name || '').trim().slice(0, 80), phone = phoneOf(b.phone), seat = Number(b.seat);
        if (!name) throw fail(400, 'Please complete passenger details.');
        if (!phone) throw fail(400, 'Enter a valid Zambian phone number, e.g. 097XXXXXXX.');
        if (departMs(trip) <= Date.now()) throw fail(400, 'This trip has already departed.');
        if (!Number.isInteger(seat) || seat < 1 || seat > trip.seats) throw fail(400, 'Invalid seat.');
        if (trip.bookedSeats.includes(seat)) throw fail(409, 'That seat has already been booked. Please choose another seat.');
        trip.bookedSeats.push(seat);
        const booking = { id: uid('BT-', 100000, 999999, db.bookings), tripId: trip.id, name, phone, seat, fare: trip.price, fee: FEE, total: trip.price + FEE, createdAt: new Date().toISOString() };
        db.bookings.push(booking);
        try { save(); } catch (e) { trip.bookedSeats.pop(); db.bookings.pop(); throw e; }
        return send(res, 201, { booking, trip: pub(trip) });
      }

      return send(res, 404, { error: 'Not found' });
    } catch (e) {
      if (e.status) return send(res, e.status, { error: e.message });
      console.error(e); return send(res, 500, { error: 'Server error' });
    }
  });
  server.db = db;
  return server;
}

if (require.main === module) {
  const cfg = {
    file: process.env.DATA_FILE || path.join(__dirname, 'data.json'),
    user: process.env.OPERATOR_USER || 'Dee Masuka', password: process.env.OPERATOR_PASSWORD,
    operatorName: process.env.OPERATOR_NAME || 'Mongu Express', secret: process.env.SESSION_SECRET,
    secure: !!(process.env.RENDER || process.env.NODE_ENV === 'production'),
  };
  if (String(cfg.password || '').length < 8) console.warn('WARNING: OPERATOR_PASSWORD is missing or shorter than 8 characters. Operator login is disabled.');
  const PORT = process.env.PORT || 3000;
  createServer(cfg).listen(PORT, '0.0.0.0', () => console.log(`BookTravel running on port ${PORT}`));
}
module.exports = { createServer };
