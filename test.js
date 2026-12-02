'use strict';
// Run with: npm test   (starts its own server on a temporary data file; touches nothing real)
const assert = require('assert'), http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const { createServer } = require('./server');

const PASS = 'correct-horse-battery', dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-')), file = path.join(dir, 'data.json');
const mk = f => createServer({ file: f, user: 'Dee Masuka', password: PASS, operatorName: 'Mongu Express', secret: 'x'.repeat(32), secure: false });
const day = n => new Date(Date.now() + 2 * 3600e3 + n * 864e5).toISOString().slice(0, 10);
let srv, base, cookie = '', passed = 0, failed = 0;

async function call(method, url, body, ck = cookie) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(ck ? { Cookie: ck } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text, headers: r.headers };
}
const slowPost = (url, body, ms) => new Promise(ok => {          // body trickles in, like a weak mobile connection
  const d = JSON.stringify(body);
  const r = http.request({ host: '127.0.0.1', port: srv.address().port, path: url, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(d) } },
    rs => { let s = ''; rs.on('data', c => s += c); rs.on('end', () => ok({ status: rs.statusCode })); });
  r.write(d.slice(0, 10)); setTimeout(() => r.end(d.slice(10)), ms);
});
async function t(name, fn) { try { await fn(); passed++; console.log('  ✓', name); } catch (e) { failed++; console.log('  ✗', name, '\n     ', e.message); } }

(async () => {
  srv = mk(file); await new Promise(r => srv.listen(0, '127.0.0.1', r)); base = 'http://127.0.0.1:' + srv.address().port;
  let tripId;
  const trip = { from: 'mongu', to: 'LUSAKA', date: day(1), dep: '07:00', arr: '16:30', price: 250, busReg: 'abc 100', seats: 10 };

  console.log('Security');
  await t('data.json, server.js, package.json, test.js are NOT downloadable', async () => {
    for (const f of ['/data.json', '/server.js', '/package.json', '/render.yaml', '/test.js', '/login.html', '/../server.js'])
      assert.strictEqual((await call('GET', f)).status, 404, f);
  });
  await t('passenger site is public at / ; operator URL shows login, not the dashboard', async () => {
    assert(/Book your journey/.test((await call('GET', '/')).text));
    const o = (await call('GET', '/operator.html')).text; assert(/Operator login/.test(o) && !/OPERATOR PORTAL/.test(o));
  });
  await t('operator APIs reject anonymous requests (401)', async () => {
    for (const [m, u, b] of [['GET', '/api/operator/bookings'], ['GET', '/api/operator/stats'], ['POST', '/api/trips', trip]])
      assert.strictEqual((await call(m, u, b)).status, 401, u);
  });
  await t('wrong password is rejected', async () => assert.strictEqual((await call('POST', '/api/operator/login', { username: 'Dee Masuka', password: 'nope-nope' })).status, 401));
  await t('no CORS header (other websites cannot call the API)', async () => assert.strictEqual((await call('GET', '/api/trips')).headers.get('access-control-allow-origin'), null));

  console.log('Operator');
  await t('Test 1: operator logs in (HttpOnly, SameSite=Strict cookie) and sees the dashboard', async () => {
    const r = await call('POST', '/api/operator/login', { username: 'dee masuka', password: PASS });
    assert.strictEqual(r.status, 200); const sc = r.headers.get('set-cookie'); assert(/HttpOnly/.test(sc) && /SameSite=Strict/.test(sc));
    cookie = sc.split(';')[0]; assert(/OPERATOR PORTAL/.test((await call('GET', '/operator.html')).text));
  });
  await t('Test 2: operator creates Mongu → Lusaka (server cleans names, sets operator itself)', async () => {
    const r = await call('POST', '/api/trips', { ...trip, operator: 'Fake Operator' });
    assert.strictEqual(r.status, 201); tripId = r.json.id;
    assert.deepStrictEqual([r.json.from, r.json.to, r.json.busReg, r.json.operator], ['Mongu', 'Lusaka', 'ABC 100', 'Mongu Express']);
  });
  await t('trip validation: past date, same from/to, bad fare, bad capacity, bad time', async () => {
    for (const bad of [{ date: day(-1) }, { to: 'Mongu' }, { price: -5 }, { seats: 500 }, { dep: '25:99' }])
      assert.strictEqual((await call('POST', '/api/trips', { ...trip, ...bad })).status, 400, JSON.stringify(bad));
  });

  console.log('Passenger');
  await t('Test 3: passenger (not logged in) sees the trip, with the fee set by the server', async () => {
    const r = await call('GET', '/api/trips', null, ''); const x = r.json.find(q => q.id === tripId); assert(x && x.fee === 10 && x.bookedSeats.length === 0);
  });
  await t('Tests 4-5: passenger books Seat 5; phone is normalised; total = fare + K10', async () => {
    const r = await call('POST', '/api/bookings', { tripId, name: 'Martha Banda', phone: '+260 97 123 4567', seat: 5 }, '');
    assert.strictEqual(r.status, 201); assert.strictEqual(r.json.booking.phone, '0971234567'); assert.strictEqual(r.json.booking.total, 260);
    assert.deepStrictEqual(r.json.trip.bookedSeats, [5]);
  });
  await t('Tests 8-9: another passenger tries Seat 5 and is rejected (409)', async () =>
    assert.strictEqual((await call('POST', '/api/bookings', { tripId, name: 'Brian', phone: '0961234567', seat: 5 }, '')).status, 409));
  await t('invalid input rejected: bad phone, seat 0, seat 99, no name, unknown trip', async () => {
    for (const [bad, st] of [[{ phone: '12345' }, 400], [{ seat: 0 }, 400], [{ seat: 99 }, 400], [{ name: ' ' }, 400], [{ tripId: 'BT-TRIP-1' }, 404]])
      assert.strictEqual((await call('POST', '/api/bookings', { tripId, name: 'Esther', phone: '0971111111', seat: 7, ...bad }, '')).status, st, JSON.stringify(bad));
  });
  await t('a trip that has already departed cannot be booked', async () => {
    srv.db.trips.push({ id: 'BT-TRIP-OLD', from: 'Mongu', to: 'Lusaka', date: day(0), dep: '00:00', price: 100, busReg: 'OLD 1', seats: 5, bookedSeats: [] });
    // only meaningful if it is already past 00:00 in Zambia, which is always true unless the clock is exactly midnight
    const r = await call('POST', '/api/bookings', { tripId: 'BT-TRIP-OLD', name: 'Late', phone: '0971111111', seat: 1 }, ''); assert.strictEqual(r.status, 400);
    srv.db.trips.pop();
  });
  await t('two passengers booking the SAME seat at the same moment: exactly one wins, nothing is lost', async () => {
    const [a, b] = await Promise.all([6, 6].map((s, i) => slowPost('/api/bookings', { tripId, name: 'P' + i, phone: '097000000' + i, seat: s }, 300)));
    assert.deepStrictEqual([a.status, b.status].sort(), [201, 409]);
    const disk = JSON.parse(fs.readFileSync(file, 'utf8')); assert.strictEqual(disk.bookings.filter(x => x.seat === 6).length, 1);
  });

  console.log('Operator sees real data');
  await t('Tests 6-7: operator Bookings list shows the real passenger', async () => {
    const r = await call('GET', '/api/operator/bookings'); const m = r.json.find(b => b.name === 'Martha Banda');
    assert(m && m.seat === 5 && m.phone === '0971234567' && m.from === 'Mongu' && m.to === 'Lusaka' && m.date === day(1));
  });
  await t('dashboard statistics are calculated from real bookings', async () => {
    const s = (await call('GET', '/api/operator/stats')).json;
    assert.strictEqual(s.seatsSold, 2); assert.strictEqual(s.revenueMonth >= 0, true); assert.strictEqual(s.activeTrips, 1);
    assert.strictEqual(s.recent.length, 2); assert.strictEqual(s.weekly.length, 7); assert.deepStrictEqual(s.fleet, { total: 1, onRoute: 0, available: 1 });
    assert.strictEqual(s.todayBookings, 2);
  });

  console.log('Reliability');
  await t('bookings survive a server restart (read back from disk)', async () => {
    const b = mk(file); assert.strictEqual(b.db.bookings.length, 2); assert.deepStrictEqual(b.db.trips[0].bookedSeats.sort(), [5, 6]);
  });
  await t('no leftover temp file after saving', async () => assert(!fs.existsSync(file + '.tmp')));
  await t('a corrupt data file stops the server instead of being overwritten', async () => {
    const bad = path.join(dir, 'bad.json'); fs.writeFileSync(bad, '{not json'); assert.throws(() => mk(bad), /refusing to start/);
    assert.strictEqual(fs.readFileSync(bad, 'utf8'), '{not json');
  });

  console.log('Session');
  await t('logout clears the cookie', async () => assert(/Max-Age=0/.test((await call('POST', '/api/operator/logout')).headers.get('set-cookie'))));
  await t('after 5 wrong passwords, even the right password is blocked (429)', async () => {
    for (let i = 0; i < 5; i++) await call('POST', '/api/operator/login', { username: 'Dee Masuka', password: 'wrong-' + i }, '');
    assert.strictEqual((await call('POST', '/api/operator/login', { username: 'Dee Masuka', password: PASS }, '')).status, 429);
  });

  srv.close(); console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0);
})();
