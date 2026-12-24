// The Canadian province calculators: the figures in the first HTML, the two tables, the rounding and the year in the title.
// Starts server.js on a free port and fetches the pages. Run: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const CaTax = require('../public/js/ca-tax');
const CANADA = require('../data/canada-rates');
const PROVINCES = require('../data/province-pages');

const ROOT = path.join(__dirname, '..');
const by = code => PROVINCES.find(p => p.code === code);

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
    s.on('error', reject);
  });
}
const plain = s => s.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

let child;
const html = {};
test.before(async () => {
  const port = await freePort();
  child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(port) }, stdio: 'ignore' });
  const base = 'http://127.0.0.1:' + port;
  for (let i = 0; ; i++) {
    try { await fetch(base + '/sitemap.xml'); break; } catch (e) { if (i > 80) throw e; await new Promise(r => setTimeout(r, 250)); }
  }
  for (const p of PROVINCES) html[p.code] = await (await fetch(base + '/' + p.slug)).text();
});
test.after(() => child && child.kill());

// Worked out by hand from the published rates.
test('adds the tax and rounds each line on its own', () => {
  assert.deepEqual(CaTax.split(by('QC'), 1000, 'add'), { base: 100000, taxes: [5000, 9975], tax: 14975, total: 114975 });
  assert.deepEqual(CaTax.split(by('QC'), 10, 'add'), { base: 1000, taxes: [50, 100], tax: 150, total: 1150 });     // QST 0.9975
  assert.deepEqual(CaTax.split(by('ON'), 85, 'add'), { base: 8500, taxes: [1105], tax: 1105, total: 9605 });
  assert.deepEqual(CaTax.split(by('ON'), 130, 'add'), { base: 13000, taxes: [1690], tax: 1690, total: 14690 });
  assert.deepEqual(CaTax.split(by('BC'), 99.99, 'add'), { base: 9999, taxes: [500, 700], tax: 1200, total: 11199 }); // 4.9995 and 6.9993
  assert.deepEqual(CaTax.split(by('NS'), 0.5, 'add'), { base: 50, taxes: [7], tax: 7, total: 57 });
  assert.equal(CaTax.split(by('QC'), 0.1, 'add').taxes[0], 1, 'half a cent counts as a full cent');
});

test('takes a total back to the price before tax, and the lines add up to the total', () => {
  assert.deepEqual(CaTax.split(by('QC'), 1149.75, 'remove'), { base: 100000, taxes: [5000, 9975], tax: 14975, total: 114975 });
  assert.deepEqual(CaTax.split(by('ON'), 100, 'remove'), { base: 8850, taxes: [1150], tax: 1150, total: 10000 });
  assert.deepEqual(CaTax.split(by('SK'), 111, 'remove'), { base: 10000, taxes: [500, 600], tax: 1100, total: 11100 });
  assert.deepEqual(CaTax.split(by('QC'), 100, 'remove'), { base: 8697, taxes: [435, 868], tax: 1303, total: 10000 });
});

// The pages say this in words, so the test runs the whole range.
test('every price from $0.01 to $5,000 comes back from its own total; dividing alone misses about one in five', () => {
  for (const p of PROVINCES) {
    let missed = 0;
    for (let c = 1; c <= 500000; c++) {
      const total = CaTax.split(p, c / 100, 'add').total, r = CaTax.split(p, total / 100, 'remove');
      if (r.base !== c || r.base + r.tax !== total) assert.fail(p.code + ' ' + c + ' comes back as ' + r.base);
      if (Math.round(total / (1 + p.combined / 100)) !== c) missed++;
    }
    const share = missed / 500000;
    if (p.isHST) assert.equal(share, 0, p.code); else assert.ok(share > 0.17 && share < 0.22, p.code + ' ' + share);
  }
});

test('reads odd input as zero and writes money with separators', () => {
  assert.equal(CaTax.split(by('BC'), '', 'add').total, 0);
  assert.equal(CaTax.split(by('BC'), -5, 'add').total, 0);
  assert.equal(CaTax.money(114975), '1,149.75');
  assert.equal(CaTax.money(5), '0.05');
  assert.equal(CaTax.money(123456789), '1,234,567.89');
});

test('the year turns by itself and disappears when the rates have not been read again', () => {
  assert.equal(CANADA.ratesYear(new Date('2026-12-31T12:00:00Z')), 2026);
  assert.equal(CANADA.ratesYear(new Date('2027-01-01T12:00:00Z')), 2027);
  assert.equal(CANADA.ratesYear(new Date((CANADA.RATES_KNOWN_FOR + 1) + '-01-01T12:00:00Z')), null);
});

test('each page shows its own figures before any script runs', () => {
  const titles = new Set(), descriptions = new Set();
  for (const p of PROVINCES) {
    const h = html[p.code], text = plain(h);
    const first = CaTax.split(p, 1000, 'add');
    assert.match(h, new RegExp('id="rTot">CA\\$' + CaTax.money(first.total) + '<'), p.code + ' total');
    first.taxes.forEach((t, i) => assert.ok(h.includes('id="rTax' + i + '">CA$' + CaTax.money(t) + '<'), p.code + ' tax line ' + i));
    assert.equal((h.match(/<h1[\s>]/g) || []).length, 1);
    for (const a of (p.amounts || []).concat([100, 5000])) assert.ok(text.includes('$' + CaTax.money(CaTax.split(p, a, 'add').total)), p.code + ' row ' + a);
    assert.ok(text.includes('$' + CaTax.money(CaTax.split(p, 200, 'remove').base)), p.code + ' reverse row');

    const title = h.match(/<title>([^<]*)<\/title>/)[1], desc = h.match(/name="description" content="([^"]*)"/)[1];
    assert.ok(!/\{year\}/.test(h), p.code + ' unfilled year');
    assert.ok(title.length <= 60, title);
    assert.ok(desc.length <= 160 && desc.length >= 110, p.code + ' description ' + desc.length);
    titles.add(title); descriptions.add(desc);
    const year = CANADA.ratesYear();
    if (year) assert.ok(title.includes(' ' + year), title);
    for (const m of h.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) assert.doesNotThrow(() => JSON.parse(m[1]), p.code);
  }
  assert.equal(titles.size, PROVINCES.length);
  assert.equal(descriptions.size, PROVINCES.length);
});
