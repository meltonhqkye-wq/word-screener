// Usage: node test.js
const assert = require('node:assert');
const {
	BAND_PRIOR,
	PRIOR_STRENGTH,
	DEFAULT_ZIPF,
	bandOf,
	makePool,
	parseWordList,
	bandPUnknown,
	pickNext,
} = require('./src/logic.js');

// parseData is the test-side shorthand for "word zipf" text -> runtime pool.
const parseData = (text) => makePool(parseWordList(text).entries);

// --- bands ---
assert.equal(bandOf(1.3), 0);
assert.equal(bandOf(2), 1);
assert.equal(bandOf(3.49), 3);
assert.equal(bandOf(4.99), 6);
assert.equal(bandOf(5), 7);
assert.equal(bandOf(7.6), 7);

// --- parseWordList: plain whitespace format ---
let words = parseData('alpha 7.0\nbeta 4.0\nitty-bitty 1.3');
assert.equal(words.length, 3);
assert.equal(words[2].word, 'itty-bitty'); // hyphens survive parsing
assert.ok(Math.abs(words[1].fw - 1e5) < 1e-9); // fw = 10^(zipf * 1.25)
assert.equal(words[0].band, 7);
assert.equal(words[2].band, 0);

// --- parseWordList: one word per line, no frequency ---
let r = parseWordList('abandon\nresilient\nserendipity');
assert.equal(r.entries.length, 3);
assert.equal(r.withFreq, 0);
assert.equal(r.entries[0].zipf, null);
words = makePool(r.entries);
assert.equal(words[0].zipf, DEFAULT_ZIPF);
assert.equal(words[0].hasFreq, false);

// --- parseWordList: CSV with frequency ---
r = parseWordList('abandon,2.3\nresilient,3.1');
assert.equal(r.withFreq, 2);
assert.equal(r.entries[0].word, 'abandon');
assert.equal(r.entries[0].zipf, 2.3);

// --- parseWordList: upstream words.csv layout (word,pknown,zipf) ---
// pknown (0.95) must not be mistaken for the frequency.
r = parseWordList('abandon,0.95,2.3\nresilient,0.91,3.1');
assert.equal(r.withFreq, 2);
assert.equal(r.entries[0].word, 'abandon');
assert.equal(r.entries[0].zipf, 2.3);
assert.equal(r.entries[1].zipf, 3.1);

// --- parseWordList: tab separated ---
r = parseWordList('abandon\t2.3\nresilient\t3.1');
assert.equal(r.withFreq, 2);
assert.equal(r.entries[1].word, 'resilient');
assert.equal(r.entries[1].zipf, 3.1);

// --- parseWordList: header row drives the mapping, any column order ---
r = parseWordList('zipf,meaning,word\n2.3,to give up,abandon\n3.1,able to recover,resilient');
assert.equal(r.entries.length, 2);
assert.equal(r.entries[0].word, 'abandon');
assert.equal(r.entries[0].zipf, 2.3);
assert.equal(r.entries[1].word, 'resilient');

// header named "word" but no frequency column -> no frequency, and the header
// line itself is not ingested as a word
r = parseWordList('word,meaning\nabandon,to give up');
assert.equal(r.entries.length, 1);
assert.equal(r.entries[0].word, 'abandon');
assert.equal(r.withFreq, 0);
assert.equal(r.entries[0].def, 'to give up');

// --- meanings come from the list (no network lookup anywhere) ---
// header-driven, any column order
r = parseWordList('zipf,释义,word\n2.3,放弃；抛弃,abandon\n3.1,有弹性的,resilient');
assert.equal(r.entries[0].word, 'abandon');
assert.equal(r.entries[0].zipf, 2.3);
assert.equal(r.entries[0].def, '放弃；抛弃');
assert.equal(r.entries[1].def, '有弹性的');

// no header, two columns: word + meaning
r = parseWordList('abandon,放弃；抛弃\nresilient,有弹性的');
assert.equal(r.entries[0].def, '放弃；抛弃');
assert.equal(r.entries[0].zipf, null);

// no header, with a part-of-speech column: the longer CJK cell wins over "n."
r = parseWordList('abandon,n.,放弃；抛弃');
assert.equal(r.entries[0].word, 'abandon');
assert.equal(r.entries[0].def, '放弃；抛弃');

// upstream word,pknown,zipf layout must not invent a meaning out of numbers
r = parseWordList('abandon,0.95,2.3');
assert.equal(r.entries[0].def, undefined);

// whitespace: the script change marks where the translation begins
r = parseWordList('abandon 放弃\ngive up 放弃\nice cream');
assert.equal(r.entries.length, 3);
assert.equal(r.entries[0].word, 'abandon');
assert.equal(r.entries[0].def, '放弃');
assert.equal(r.entries[1].word, 'give up'); // multi-word entry survives
assert.equal(r.entries[1].def, '放弃');
assert.equal(r.entries[2].word, 'ice cream'); // no CJK -> no split
assert.equal(r.entries[2].def, undefined);

// CJK head: the first space is the split point
r = parseWordList('踌躇 犹豫不决');
assert.equal(r.entries[0].word, '踌躇');
assert.equal(r.entries[0].def, '犹豫不决');

// a meaning identical to the word is dropped; long cells are capped
r = parseWordList('abandon,abandon\nfloccinaucinihilipilification,' + 'x'.repeat(400));
assert.equal(r.entries[0].def, undefined);
assert.ok(r.entries[1].def.length <= 301);

// makePool carries the meaning through; absent means empty string
const defs = parseData('abandon,放弃\nresilient');
assert.equal(defs[0].def, '放弃');
assert.equal(defs[1].def, '');

// --- parseWordList: a word that looks like a header is kept when it's alone ---
r = parseWordList('term\ndatum');
assert.equal(r.entries.length, 2);
assert.equal(r.entries[0].word, 'term');

// --- parseWordList: multi-word entries keep their space ---
r = parseWordList('ice cream,3.4\nice cream 3.4');
assert.equal(r.entries.length, 1); // second is a duplicate after lowercasing
assert.equal(r.entries[0].word, 'ice cream');
assert.equal(r.entries[0].zipf, 3.4);

// --- parseWordList: comments, blanks, duplicates, junk ---
r = parseWordList('# my list\n\nabandon\n  abandon  \nABANDON\nok 4\nhello world this is a sentence that should be skipped');
assert.equal(r.entries.length, 2); // abandon, ok
assert.equal(r.entries[0].word, 'abandon');
assert.ok(r.skipped >= 3); // dupes + the sentence

// --- parseWordList: CJK ---
// Words and idioms pass; a pasted paragraph (no spaces, one token) does not.
r = parseWordList('踌躇\n氤氲\n旖旎\n一箭双雕\n这是一个很长的句子应该被跳过因为词表不该有句子');
assert.equal(r.entries.length, 4);
assert.equal(r.entries[0].word, '踌躇');
assert.equal(r.skipped, 1);

// --- parseWordList: BOM and CRLF ---
r = parseWordList('\uFEFFabandon,2.3\r\nresilient,3.1\r\n');
assert.equal(r.entries.length, 2);
assert.equal(r.entries[0].word, 'abandon');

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
assert.equal(pickNext(makePool([]), {}, () => 0), null); // empty pool must not throw

// --- pool words colliding with Object.prototype ("constructor" is a real word) ---
const proto = parseData('constructor 1.8\nzzz 1.3');
p = bandPUnknown(proto, {});
BAND_PRIOR.forEach((p0, b) => assert.ok(Math.abs(p[b] - p0) < 1e-12, `band ${b}: phantom answer`));
assert.equal(pickNext(proto, {}, () => 0).word, 'constructor'); // drawable, not "already decided"
assert.equal(pickNext(proto, { constructor: { s: 'known' }, zzz: { s: 'known' } }, () => 0), null);

console.log('all tests passed');
