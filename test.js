// Usage: node test.js
const assert = require('node:assert');
const {
	BAND_PRIOR,
	PRIOR_STRENGTH,
	bandOf,
	parseData,
	bandPUnknown,
	pickNext,
} = require('./src/logic.js');

// --- bands ---
assert.equal(bandOf(1.3), 0);
assert.equal(bandOf(2), 1);
assert.equal(bandOf(3.49), 3);
assert.equal(bandOf(4.99), 6);
assert.equal(bandOf(5), 7);
assert.equal(bandOf(7.6), 7);

// --- parseData ---
const words = parseData('alpha 7.0\nbeta 4.0\nitty-bitty 1.3');
assert.equal(words.length, 3);
assert.equal(words[2].word, 'itty-bitty'); // hyphens survive parsing
assert.ok(Math.abs(words[1].fw - 1e5) < 1e-9); // fw = 10^(zipf * 1.25)
assert.equal(words[0].band, 7);
assert.equal(words[2].band, 0);

// --- bandPUnknown ---
// cold start: exactly the prior
let p = bandPUnknown(words, {});
BAND_PRIOR.forEach((p0, b) => assert.ok(Math.abs(p[b] - p0) < 1e-12));

// answers move the estimate; ignored words don't count
const many = parseData(
	Array.from({ length: 10 }, (_, i) => `w${i} 4.2`).join('\n') // all band 5
);
const dec = {};
for (let i = 0; i < 10; i++) dec[`w${i}`] = { s: 'known' };
p = bandPUnknown(many, dec);
const expected = (0 + BAND_PRIOR[5] * PRIOR_STRENGTH) / (10 + PRIOR_STRENGTH);
assert.ok(Math.abs(p[5] - expected) < 1e-12);
assert.ok(p[5] < BAND_PRIOR[5]); // knowns push the estimate down
dec.w0 = { s: 'unknown' };
assert.ok(bandPUnknown(many, dec)[5] > p[5]); // unknowns push it up
dec.w1 = { s: 'ignored' };
const pIgn = bandPUnknown(many, dec);
assert.ok(Math.abs(pIgn[5] - (1 + BAND_PRIOR[5] * PRIOR_STRENGTH) / (9 + PRIOR_STRENGTH)) < 1e-12);

// --- pickNext: fresh state follows frequency × prior ---
// A (zipf 7, prior 0.012) vastly outweighs C (zipf 3, prior 0.64)
const ac = parseData('aaa 7.0\nccc 3.0');
let x = 0.5;
const lcg = () => (x = (1103515245 * x + 12345) % 2147483648) / 2147483648;
let aCount = 0;
for (let i = 0; i < 1000; i++) if (pickNext(ac, {}, lcg).word === 'aaa') aCount++;
assert.ok(aCount > 950, `aaa drawn ${aCount}/1000, expected > 950`);

// --- pickNext: adapts once a band is answered ---
// A (zipf 4.5, band 6) vs B (zipf 3.5, band 4).
// Fresh: wA = 10^(4.5*1.25) * 0.06 ≈ 25302, wB = 10^(3.5*1.25) * 0.36 ≈ 8537
// -> A's share ≈ 0.75, so rand 0.6 picks A.
// After marking 30 filler words in A's band known, the band drops to
// p ≈ 0.024: wA ≈ 10121, A's share ≈ 0.54 -> the same rand 0.6 now picks B.
assert.equal(pickNext(parseData('aa 4.5\nbb 3.5'), {}, () => 0.6).word, 'aa');
const filler = Array.from({ length: 30 }, (_, i) => `f${i} 4.6`);
const ab = parseData(['aa 4.5', ...filler, 'bb 3.5'].join('\n'));
const known30 = {};
for (let i = 0; i < 30; i++) known30[`f${i}`] = { s: 'known' };
assert.equal(pickNext(ab, known30, () => 0.6).word, 'bb');

// --- pickNext: decided words are skipped, exhausted pool returns null ---
assert.equal(pickNext(ac, { aaa: { s: 'known' } }, () => 0).word, 'ccc');
assert.equal(pickNext(ac, { aaa: { s: 'known' }, ccc: { s: 'unknown' } }, () => 0), null);

// --- pool words colliding with Object.prototype ("constructor" is in the pool) ---
const proto = parseData('constructor 1.8\nzzz 1.3');
p = bandPUnknown(proto, {});
BAND_PRIOR.forEach((p0, b) => assert.ok(Math.abs(p[b] - p0) < 1e-12, `band ${b}: phantom answer`));
assert.equal(pickNext(proto, {}, () => 0).word, 'constructor'); // drawable, not "already decided"
assert.equal(pickNext(proto, { constructor: { s: 'known' }, zzz: { s: 'known' } }, () => 0), null);

console.log('all tests passed');
