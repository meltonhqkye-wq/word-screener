// Usage: node test.js
const assert = require('node:assert');
const {
	decisionOf,
	setOwn,
	clearOwn,
	sanitizeState,
	makePool,
	parseWordList,
	pickNext,
	escapeHtml,
	wordRowsHtml,
	buildDocx,
	buildPdf,
	roundLeft,
	roundSummary,
	undecidedCount,
	firstRoundComplete,
	canStartNextRound,
} = require('./src/logic.js');

// parseData is the test-side shorthand for "text -> runtime pool".
const parseData = (text) => makePool(parseWordList(text).entries);

// --- parseWordList: plain whitespace format ---
let words = parseData('alpha\nbeta\nitty-bitty');
assert.equal(words.length, 3);
assert.equal(words[2].word, 'itty-bitty'); // hyphens survive parsing

// --- parseWordList: one word per line ---
let r = parseWordList('abandon\nresilient\nserendipity');
assert.equal(r.entries.length, 3);
assert.deepEqual(r.entries[0], { word: 'abandon' }); // no stray fields

// --- parseWordList: CSV, and a leftover frequency column is ignored ---
r = parseWordList('abandon,2.3\nresilient,3.1');
assert.equal(r.entries.length, 2);
assert.deepEqual(r.entries[0], { word: 'abandon' });

// --- parseWordList: upstream words.csv layout (word,pknown,zipf) ---
// Both numeric columns are dropped; nothing is mistaken for a meaning.
r = parseWordList('abandon,0.95,2.3\nresilient,0.91,3.1');
assert.equal(r.entries.length, 2);
assert.deepEqual(r.entries[0], { word: 'abandon' });

// --- parseWordList: tab separated ---
r = parseWordList('abandon\t2.3\nresilient\t3.1');
assert.equal(r.entries[1].word, 'resilient');

// --- parseWordList: header row drives the mapping, any column order ---
r = parseWordList('meaning,word\n放弃,abandon\n有弹性的,resilient');
assert.deepEqual(r.entries[0], { word: 'abandon', def: '放弃' });
assert.equal(r.entries[1].word, 'resilient');

// a header naming only the word column still marks the first line as a header
r = parseWordList('word,meaning\nabandon,to give up');
assert.equal(r.entries.length, 1);
assert.equal(r.entries[0].word, 'abandon');
assert.equal(r.entries[0].def, 'to give up');

// --- meanings come from the list (no network lookup anywhere) ---
r = parseWordList('zipf,释义,word\n2.3,放弃；抛弃,abandon\n3.1,有弹性的,resilient');
assert.equal(r.entries[0].word, 'abandon');
assert.equal(r.entries[0].def, '放弃；抛弃');
assert.equal(r.entries[1].def, '有弹性的');

// no header, two columns: word + meaning
r = parseWordList('abandon,放弃；抛弃\nresilient,有弹性的');
assert.equal(r.entries[0].def, '放弃；抛弃');

// no header, with a part-of-speech column: the longer CJK cell wins over "n."
r = parseWordList('abandon,n.,放弃；抛弃');
assert.equal(r.entries[0].word, 'abandon');
assert.equal(r.entries[0].def, '放弃；抛弃');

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

// spaces between Chinese characters are formatting noise, not content
r = parseWordList('defy,违背； 向…挑战； 违抗\nkeep,keep it');
assert.equal(r.entries[0].def, '违背；向…挑战；违抗');
assert.equal(r.entries[1].def, 'keep it'); // a Latin space is left alone

// --- parseWordList: a word that looks like a header is kept when it's alone ---
r = parseWordList('term\ndatum');
assert.equal(r.entries.length, 2);
assert.equal(r.entries[0].word, 'term');

// --- parseWordList: multi-word entries keep their space ---
r = parseWordList('ice cream\nice cream');
assert.equal(r.entries.length, 1); // repeated spelling folds into one entry
assert.equal(r.merged, 1);
assert.equal(r.entries[0].word, 'ice cream');

// --- repeated words merge their meanings instead of losing them ---
r = parseWordList('bump\tv. 颠簸\nbump\tv. 撞上\nbump\tvi. 碰，撞');
assert.equal(r.entries.length, 1);
assert.equal(r.merged, 2);
assert.equal(r.entries[0].def, 'v. 颠簸；撞上；vi. 碰，撞');

// the same sense twice is not repeated
r = parseWordList('abandon,放弃\nabandon,放弃');
assert.equal(r.entries.length, 1);
assert.equal(r.entries[0].def, '放弃');

// a sense already present is not appended again, in any punctuation
r = parseWordList('virtual,虚拟的；事实上的\nvirtual,事实上的，实际上的');
assert.equal(r.entries[0].def, '虚拟的；事实上的；实际上的');

r = parseWordList('vital,adj. 重要的\nvital,adj. 重要的');
assert.equal(r.entries[0].def, 'adj. 重要的');

// a repeated word with no meanings stays a plain entry
r = parseWordList('abandon\nabandon');
assert.equal(r.entries.length, 1);
assert.equal(r.merged, 1);
assert.equal(r.entries[0].def, undefined);

// --- parseWordList: comments, blanks, duplicates, junk ---
r = parseWordList('# my list\n\nabandon\n  abandon  \nABANDON\nok\nhello world this is a sentence that should be skipped');
assert.equal(r.entries.length, 2); // abandon, ok
assert.equal(r.entries[0].word, 'abandon');
assert.equal(r.skipped, 1); // just the sentence
assert.equal(r.merged, 2); // the two repeat spellings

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

// --- makePool ---
assert.deepEqual(makePool([{ word: 'abandon' }]), [{ word: 'abandon', def: '' }]);
// pools saved by an older build carry "zipf"; it must not leak through
assert.deepEqual(makePool([{ word: 'apron', zipf: 2.1, hasFreq: true }]), [
	{ word: 'apron', def: '' },
]);

// --- exported documents ---
assert.equal(escapeHtml('a<b>&"c"'), 'a&lt;b&gt;&amp;&quot;c&quot;');

const rows = wordRowsHtml([
	{ word: 'bump', def: 'v. 颠簸；撞上' },
	{ word: 'a&b', def: '' },
]);
assert.equal((rows.match(/<tr>/g) || []).length, 1); // two words fit in one row of four
assert.equal((rows.match(/<td/g) || []).length, 8); // four pairs, padded
assert.ok(rows.indexOf('<td class="w">bump</td><td class="d">v. 颠簸；撞上</td>') >= 0);
assert.ok(rows.indexOf('a&amp;b') >= 0); // escaped
assert.ok(rows.indexOf('class="n"') < 0); // no number column

// six words -> two rows, the second padded to four pairs
const twoRows = wordRowsHtml(
	Array.from({ length: 6 }, (_, i) => ({ word: `w${i}`, def: `义${i}` }))
);
assert.equal((twoRows.match(/<tr>/g) || []).length, 2);
assert.equal((twoRows.match(/<td/g) || []).length, 16);
// each word is immediately followed by its own meaning
assert.ok(twoRows.indexOf('<td class="w">w5</td><td class="d">义5</td>') >= 0);

// A real .docx is a ZIP of OOXML parts — an HTML file named .doc shows up as
// garbage in every viewer that does not sniff the content.
const bytes = buildDocx(
	[
		{ word: 'bump', def: 'v. 颠簸；撞上' },
		{ word: 'a<b&c', def: '' },
	],
	{ title: '单词本', date: '2026-12-07' }
);
assert.ok(bytes instanceof Uint8Array);
assert.equal(bytes[0], 0x50); // "PK"
assert.equal(bytes[1], 0x4b);
// every part of a .docx is XML text, so decode as UTF-8 (latin1 would mangle Chinese)
const raw = Buffer.from(bytes).toString('utf8');
assert.ok(raw.indexOf('[Content_Types].xml') >= 0);
assert.ok(raw.indexOf('_rels/.rels') >= 0);
assert.ok(raw.indexOf('word/document.xml') >= 0);
assert.ok(raw.indexOf('wordprocessingml/2006/main') >= 0); // OOXML namespace
assert.ok(raw.indexOf('<w:tblHeader/>') < 0); // no header row
assert.ok(raw.indexOf('<w:tblBorders') >= 0);
assert.equal((raw.match(/<w:gridCol /g) || []).length, 8); // four pairs
assert.ok(raw.indexOf('a&lt;b&amp;c') >= 0); // XML-escaped
assert.ok(raw.indexOf('共 1 个词') < 0); // no title/date line
// the word cell is immediately followed by its own meaning
assert.ok(/<w:t xml:space="preserve">bump<\/w:t>.{0,400}<w:t xml:space="preserve">v\. 颠簸；撞上/.test(raw));
assert.ok(Buffer.from(bytes).includes(Buffer.from('v. 颠簸；撞上', 'utf8'))); // stored uncompressed
const tail = bytes.slice(bytes.length - 22);
assert.equal(tail[0], 0x50); // end-of-central-directory record
assert.equal(tail[3], 0x06);
assert.equal(new DataView(tail.buffer).getUint16(8, true), 3); // three parts

// --- PDF: one JPEG page per page, wrapped in a minimal PDF ---
const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
const pdf = buildPdf([
	{ jpeg: fakeJpeg, width: 1240, height: 1754 },
	{ jpeg: fakeJpeg, width: 1240, height: 1754 },
]);
assert.ok(pdf instanceof Uint8Array);
const pdfText = Buffer.from(pdf).toString('latin1');
assert.ok(pdfText.startsWith('%PDF-1.4'));
assert.ok(pdfText.indexOf('/Count 2') > 0);
assert.ok(pdfText.indexOf('/Filter /DCTDecode') > 0);
assert.ok(pdfText.indexOf('/MediaBox [0 0 595.28 841.89]') > 0);
assert.ok(pdfText.trimEnd().endsWith('%%EOF'));


// every xref offset must land on its own "N 0 obj" header
const startxref = Number(/startxref\n(\d+)/.exec(pdfText)[1]);
const xref = pdfText.slice(startxref);
const entries = xref.split('\n').slice(3); // "xref", "0 N", then the entries
let seen = 0;
for (let id = 1; id <= 7; id++) {
	const entry = entries[id - 1];
	const off = Number(entry.slice(0, 10));
	if (!off) continue;
	seen++;
	assert.equal(pdfText.slice(off, off + `${id} 0 obj`.length), `${id} 0 obj`, `xref offset for object ${id}`);
}
assert.ok(seen >= 5, `checked ${seen} objects`);

// --- rounds: strictly sequential ---
const rpool = [{ word: 'a' }, { word: 'b' }, { word: 'c' }];
const K = (s) => ({ s: 'known', t: 1 });
const U = (s) => ({ s: 'unknown', t: 1 });

assert.equal(roundLeft(null), 0);
assert.equal(
	roundLeft({ n: 2, words: ['a', 'b'], done: { a: 1 } }),
	1 // b not rated in this round yet
);
assert.equal(roundLeft({ n: 2, words: ['a', 'b'], done: { a: 1, b: 1 } }), 0);

const sum = roundSummary(['a', 'b'], { a: { s: 'known' }, b: { s: 'unknown' } });
assert.deepEqual(sum, { known: 1, still: 1 });

assert.equal(undecidedCount(rpool, { a: { s: 'known' } }), 2);
assert.equal(undecidedCount(rpool, { a: K(), b: U(), c: { s: 'ignored' } }), 0);
assert.equal(firstRoundComplete(rpool, { a: K() }), false);
assert.equal(firstRoundComplete(rpool, { a: K(), b: U(), c: { s: 'ignored' } }), true);
assert.equal(firstRoundComplete([], {}), false); // no pool: nothing has been screened

// the gate: first pass done, and any running round finished
assert.equal(canStartNextRound(rpool, {}, null), false);
assert.equal(canStartNextRound(rpool, { a: K(), b: U(), c: { s: 'ignored' } }, null), true);
assert.equal(
	canStartNextRound(rpool, { a: K(), b: U(), c: { s: 'ignored' } }, { n: 2, words: ['b', 'c'], done: { b: 1 } }),
	false // round 2 still has an unrated word
);
assert.equal(
	canStartNextRound(rpool, { a: K(), b: U(), c: { s: 'ignored' } }, { n: 2, words: ['b', 'c'], done: { b: 1, c: 1 } }),
	true
);

// --- pickNext: uniform over the undecided rest ---
// Four words, 4000 draws: each should land near 1000.
const pool = parseData('alpha\nbeta\ngamma\ndelta');
let x = 0.5;
const lcg = () => (x = (1103515245 * x + 12345) % 2147483648) / 2147483648;
const counts = { alpha: 0, beta: 0, gamma: 0, delta: 0 };
for (let i = 0; i < 4000; i++) counts[pickNext(pool, {}, lcg).word]++;
for (const w of Object.keys(counts)) {
	assert.ok(Math.abs(counts[w] - 1000) < 120, `${w} drawn ${counts[w]}/4000, expected ~1000`);
}

// --- pickNext: decided words are skipped, exhausted pool returns null ---
assert.equal(pickNext(parseData('aaa\nccc'), { aaa: { s: 'known' } }, () => 0).word, 'ccc');
assert.equal(
	pickNext(parseData('aaa\nccc'), { aaa: { s: 'known' }, ccc: { s: 'unknown' } }, () => 0),
	null
);
assert.equal(pickNext(makePool([]), {}, () => 0), null); // empty pool must not throw
// every word decided one by one -> null on the pass after the last
let p2 = parseData('aaa\nbbb');
assert.equal(pickNext(p2, {}, () => 0.99).word, 'bbb');
assert.equal(pickNext(p2, { aaa: { s: 'known' }, bbb: { s: 'known' } }, () => 0.99), null);

// --- pool words colliding with Object.prototype ("constructor" is a real word) ---
const proto = parseData('constructor\nzzz');
assert.equal(pickNext(proto, {}, () => 0).word, 'constructor'); // drawable, not "already decided"
assert.equal(pickNext(proto, { constructor: { s: 'known' }, zzz: { s: 'known' } }, () => 0), null);

// --- rand() returning exactly 1 must not read past the end ---
assert.equal(pickNext(proto, {}, () => 1).word, 'zzz');

// --- a first data row must never be mistaken for a header ---
// "translate" / "annotate" are words and "翻译" / "注释" are their meanings. Taken
// as column names, the word would vanish without even a "skipped" count.
r = parseWordList('translate,翻译\nabandon,放弃');
assert.equal(r.entries.length, 2);
assert.equal(r.entries[0].word, 'translate');
assert.equal(r.entries[0].def, '翻译');
assert.equal(r.skipped, 0);

r = parseWordList('annotate\t注释\nabandon\t放弃');
assert.equal(r.entries.length, 2);
assert.equal(r.entries[0].word, 'annotate');

r = parseWordList('mean,意思\nabandon,放弃');
assert.equal(r.entries[0].word, 'mean');

// --- decisions: words that collide with Object.prototype ---
// "__proto__" cannot be stored by assignment: it would replace the prototype,
// leaving the word undecided for ever, so it is drawn again and again.
const protoDec = {};
setOwn(protoDec, '__proto__', { s: 'known', t: 1 });
assert.equal(Object.hasOwn(protoDec, '__proto__'), true);
assert.deepEqual(decisionOf(protoDec, '__proto__'), { s: 'known', t: 1 });
assert.equal(Object.getPrototypeOf(protoDec), Object.prototype); // prototype untouched
assert.equal(pickNext(parseData('__proto__\nzzz'), protoDec, () => 0).word, 'zzz');
// the rating also survives the JSON round-trip through localStorage
assert.deepEqual(decisionOf(JSON.parse(JSON.stringify(protoDec)), '__proto__'), { s: 'known', t: 1 });
clearOwn(protoDec, '__proto__');
assert.equal(Object.hasOwn(protoDec, '__proto__'), false);
assert.equal(decisionOf(protoDec, '__proto__'), undefined);

// "constructor" is a real word: reading an undecided one must not yield the
// prototype's constructor (undo would then store an empty rating).
assert.equal(decisionOf({}, 'constructor'), undefined);
assert.equal(decisionOf({}, 'toString'), undefined);
const cDec = {};
setOwn(cDec, 'constructor', { s: 'unknown', t: 1 });
assert.deepEqual(decisionOf(cDec, 'constructor'), { s: 'unknown', t: 1 });
assert.equal(pickNext(parseData('constructor'), cDec, () => 0), null);

// --- sanitizeState: a backup is untrusted input ---
assert.equal(sanitizeState(null), null);
assert.equal(sanitizeState([]), null);
assert.equal(sanitizeState({}), null);
assert.equal(sanitizeState({ decisions: null }), null); // typeof null === 'object'
assert.equal(sanitizeState({ decisions: [] }), null);
assert.equal(sanitizeState({ decisions: { a: 'known' } }), null); // no usable rating

assert.deepEqual(sanitizeState({ decisions: {} }), { decisions: {} });

assert.deepEqual(
	sanitizeState({ decisions: { abandon: { s: 'unknown', t: 5, r: 1 }, ok: { s: 'known' } } }),
	{ decisions: { abandon: { s: 'unknown', t: 5, r: 1 }, ok: { s: 'known', t: 0 } } }
);

// unusable ratings are dropped, the good ones survive
assert.deepEqual(Object.keys(sanitizeState({ decisions: { a: { s: 'bogus' }, b: { s: 'known', t: 1 } } }).decisions), ['b']);

// a malformed round must never reach the screener (drawSet would throw on it)
assert.equal(sanitizeState({ decisions: {}, round: { n: 2 } }).round, undefined);
assert.equal(sanitizeState({ decisions: {}, round: { n: 2, words: 'abc' } }).round, undefined);
assert.deepEqual(
	sanitizeState({ decisions: {}, round: { n: 2, words: ['a', 5, ''], done: { a: 1 } } }).round,
	{ n: 2, words: ['a'], done: { a: 1 } }
);

// roundLog entries are filtered to the fields the table reads
const cleanLog = sanitizeState({
	decisions: {},
	roundLog: [{ n: 1, at: 1, screened: 2, total: 3, left: 1 }, { n: 0 }, null],
}).roundLog;
assert.equal(cleanLog.length, 1);
assert.deepEqual(cleanLog[0], { n: 1, at: 1, screened: 2, total: 3, left: 1 });

// a "__proto__" key inside a backup stays a rating, not a prototype
const protoState = sanitizeState(JSON.parse('{"decisions":{"__proto__":{"s":"known","t":1}}}'));
assert.equal(Object.hasOwn(protoState.decisions, '__proto__'), true);
assert.equal(Object.getPrototypeOf(protoState.decisions), Object.prototype);

console.log('all tests passed');
