// Pure logic, shared between the built page and test.js.
//
// Draw: uniform random over the words you have not decided yet. There is no
// frequency weighting and no per-band calibration — every remaining word is
// equally likely to come up next.
//
// The pool is not built into the page: it comes from a word list the user
// imports (see parseWordList below).

// Decisions are stored in a plain object keyed by word, but the pool may contain
// words like "constructor" that collide with Object.prototype properties —
// always look up decisions through this guard, never by direct indexing.
function decisionOf(decisions, word) {
	return Object.hasOwn(decisions, word) ? decisions[word] : undefined;
}

// ---------- pool ----------

// entries: [{ word: string, def?: string }] -> runtime pool. Pools saved by an
// older build may still carry "zipf" and friends; those fields are ignored.
function makePool(entries) {
	return entries.map((e) => ({
		word: e.word,
		def: typeof e.def === 'string' ? e.def : '',
	}));
}

// ---------- word-list import ----------

const WORD_HEADER = /^(word|words|lemma|term|entry|entries|spelling|单词|词汇|词条)$/i;
const DEF_HEADER =
	/^(meaning|meanings|definition|definitions|def|gloss|translation|explanation|note|含义|释义|解释|词义|意思|中文|中文释义|翻译|注释)$/i;
// Definitions are shown as-is; a hard cap keeps a pasted article from being
// stored 30,000 times over and blowing the localStorage quota.
const MAX_DEF_LEN = 300;

// Letters (any script), combining marks, digits and the punctuation words
// actually use — but at least one letter, so bare numbers are not words.
// Anything else (sentences, markup) is skipped and counted.
const WORD_OK = /^(?=.*\p{L})[\p{L}\p{M}\p{N}'’.\-\p{Pd}\p{Pi}\p{Pf} ]+$/u;
const MAX_WORD_LEN = 60;

// Chinese/Japanese/Korean prose has no spaces, so a pasted paragraph arrives as
// a single token. Real words and idioms are short; anything longer is dropped.
const CJK_ONLY = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+$/u;
const CJK_ANY = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const MAX_CJK_LEN = 10;

// Plain decimal only: "4", "4.2", "-1". Rejects "4%", "1,000", "7 days".
function isNumeric(cell) {
	return /^[+-]?\d+(?:\.\d+)?$/.test(cell);
}

function cleanCell(cell) {
	let c = cell.trim();
	if (c.length > 1 && c[0] === '"' && c[c.length - 1] === '"') c = c.slice(1, -1).replace(/""/g, '"');
	return c.trim();
}

function splitDelimited(line, sep) {
	const out = [];
	let cur = '';
	let quoted = false;
	for (let i = 0; i < line.length; i++) {
		const c = line[i];
		if (quoted) {
			if (c === '"') {
				if (line[i + 1] === '"') {
					cur += '"';
					i++;
				} else quoted = false;
			} else cur += c;
		} else if (c === '"') quoted = true;
		else if (c === sep) {
			out.push(cur);
			cur = '';
		} else cur += c;
	}
	out.push(cur);
	return out;
}

// Tab wins over comma so TSV files with commas inside cells survive.
function detectSep(lines) {
	let tab = 0;
	let comma = 0;
	let semi = 0;
	for (const l of lines.slice(0, 50)) {
		if (l.includes('\t')) tab++;
		if (l.includes(',')) comma++;
		if (l.includes(';')) semi++;
	}
	if (tab) return '\t';
	if (comma) return ',';
	if (semi) return ';';
	return null; // whitespace-separated
}

// A list without a header row gives no column names, so the meaning has to be
// guessed: skip the word cell and anything numeric, then prefer the longest
// remaining cell, and any CJK cell over a Latin one — that keeps a "n." or a
// leftover frequency column from being taken as the meaning.
function pickMeaning(cells, skipCol) {
	let best = '';
	let score = -1;
	for (let c = 0; c < cells.length; c++) {
		if (c === skipCol) continue;
		const v = cells[c];
		if (!v || isNumeric(v)) continue;
		const s = v.length + (CJK_ANY.test(v) ? 1000 : 0);
		if (s > score) {
			score = s;
			best = v;
		}
	}
	return best;
}

// A word list often lists a word once per sense ("bump  v. 颠簸" and
// "bump  v. 撞上"). Keeping only the first line would silently throw the other
// meanings away, so later lines are folded into the same entry instead.
// A shared part-of-speech tag is written once ("v. 颠簸；撞上"), and senses that
// are already present in any spelling are not repeated.
const POS_TAG = /^(?:adj|adv|prep|pron|conj|interj|num|art|vt|vi|v|n|a)\.\s*/i;
const DEF_SEP = /[；;，,、]/;

const defKey = (s) => s.replace(/\s+/g, '').trim();

function mergeDef(base, extra) {
	if (!extra) return base;
	const b = String(base || '').replace(/…$/, ''); // a previously truncated tail
	if (!b) return extra;
	const tb = POS_TAG.exec(b);
	const te = POS_TAG.exec(extra);
	const head = tb ? tb[0] : '';
	const body = head ? b.slice(head.length) : b;
	const extraBody = te ? extra.slice(te[0].length) : extra;

	const have = new Set(body.split(DEF_SEP).map(defKey).filter(Boolean));
	const fresh = extraBody.split(DEF_SEP).map((s) => s.trim()).filter((s) => s && !have.has(defKey(s)));
	if (!fresh.length) return b; // every sense was already there

	// Same (or absent) part of speech: append only the new senses.
	// A different tag is kept whole, so "vi." is not silently turned into "v.".
	if (!te || (head && te[0].trim() === head.trim())) return b + '；' + fresh.join('；');
	return b + '；' + extra;
}

function capDef(s) {
	return s.length > MAX_DEF_LEN ? s.slice(0, MAX_DEF_LEN).trim() + '…' : s;
}

// Accepts, per line: "word", "word, meaning" and any of those with extra
// columns, plus a header row naming them. Returns the entries plus counts of
// skipped lines and of repeated lines folded into an existing entry.
//
// Frequency columns are tolerated but ignored: a "word,2.3" or
// "word,pknown,zipf" list still imports, the numbers are simply dropped.
function parseWordList(text) {
	const lines = String(text)
		.replace(/^\uFEFF/, '')
		.split(/\r?\n/)
		.map((l) => l.trim())
		.filter((l) => l && !l.startsWith('#'));

	const sep = detectSep(lines);
	const entries = [];
	const byKey = new Map();
	let skipped = 0;
	let merged = 0;

	let start = 0;
	let wordCol = 0;
	let defCol = -1;

	// A header row must have more than one cell: in a single-column list the
	// first line is a word, and words like "term" or "entry" are real entries.
	if (lines.length) {
		const cells = (sep ? splitDelimited(lines[0], sep) : lines[0].split(/\s+/)).map(cleanCell);
		if (cells.length > 1) {
			const wi = cells.findIndex((c) => WORD_HEADER.test(c));
			const di = cells.findIndex((c) => DEF_HEADER.test(c));
			if (wi >= 0 || di >= 0) {
				// No column named "word": take the first one that is not the meaning,
				// rather than blindly assuming column 0.
				wordCol = wi >= 0 ? wi : cells.findIndex((_, i) => i !== di);
				if (wordCol < 0) wordCol = 0;
				defCol = di;
				start = 1;
			}
		}
	}

	for (let i = start; i < lines.length; i++) {
		const line = lines[i];
		let word = '';
		let def = '';

		let cells = sep ? splitDelimited(line, sep).map(cleanCell) : null;
		// A file is assumed to use one separator, but hand-made lists mix them. If this
		// line carries no `sep` at all, try the others before falling back to spaces —
		// otherwise the row would be dropped for having "illegal characters".
		if (cells && cells.length <= Math.max(1, wordCol)) {
			for (const alt of [',', ';', '\t']) {
				if (alt === sep || !line.includes(alt)) continue;
				const altCells = splitDelimited(line, alt).map(cleanCell);
				if (altCells.length > 1) {
					cells = altCells;
					break;
				}
			}
		}
		if (cells && cells.length > Math.max(1, wordCol)) {
			word = cells[wordCol] || '';
			def = defCol >= 0 ? (cells[defCol] || '').trim() : pickMeaning(cells, wordCol);
		} else {
			// Whitespace line. A trailing number is a leftover frequency column from
			// an older list — drop it instead of gluing it onto the word.
			const toks = line.split(/\s+/);
			const last = toks[toks.length - 1];
			if (toks.length > 1 && isNumeric(last) && Number(last) >= 1 && Number(last) <= 8) {
				word = toks.slice(0, -1).join(' ');
			} else if (CJK_ANY.test(line) && line.search(CJK_ANY) > 0) {
				// "abandon 放弃" / "give up 放弃": the shift into CJK marks the start
				// of the translation, so "give up" survives as one entry.
				const at = line.search(CJK_ANY);
				word = line.slice(0, at);
				def = line.slice(at);
			} else if (CJK_ANY.test(line) && line.includes(' ')) {
				// "踌躇 犹豫不决": CJK head, so the first space is the split point.
				const sp = line.search(/\s/);
				word = line.slice(0, sp);
				def = line.slice(sp + 1);
			} else {
				word = line;
			}
		}

		word = word.trim();
		if (
			!word ||
			word.length > MAX_WORD_LEN ||
			!WORD_OK.test(word) ||
			word.split(/\s+/).length > 4 ||
			(CJK_ONLY.test(word) && word.length > MAX_CJK_LEN)
		) {
			skipped++;
			continue;
		}

		def = def.replace(/\s+/g, ' ').trim();
		if (def.toLowerCase() === word.toLowerCase()) def = '';

		const key = word.toLowerCase();
		const existing = byKey.get(key);
		if (existing) {
			// Same word again: fold its meaning in rather than dropping the line.
			const before = existing.def || '';
			const after = capDef(mergeDef(before, def));
			if (after !== before) {
				if (after) existing.def = after;
				else delete existing.def;
			}
			merged++;
			continue;
		}
		const entry = { word };
		if (def) entry.def = capDef(def); // omitted when empty, so huge lists stay small
		byKey.set(key, entry);
		entries.push(entry);
	}

	return { entries, skipped, merged };
}

// ---------- draw ----------

// Uniform draw without replacement over the undecided rest of the pool.
function pickNext(words, decisions, rand = Math.random) {
	const rest = words.filter((w) => !decisionOf(decisions, w.word));
	if (!rest.length) return null;
	const i = Math.floor(rand() * rest.length);
	return rest[i < rest.length ? i : rest.length - 1];
}

// ---------- exported documents ----------

function escapeHtml(s) {
	return String(s).replace(/[&<>"]/g, (c) => ({
		'&': '&amp;',
		'<': '&lt;',
		'>': '&gt;',
		'"': '&quot;',
	})[c]);
}

// One table row per word. Shared by the .doc export and the print view that the
// browser turns into a PDF, so both always show the same thing.
function wordRowsHtml(words) {
	return words
		.map(
			(w, i) =>
				`<tr><td class="n">${i + 1}</td><td class="w">${escapeHtml(w.word)}</td>` +
				`<td class="d">${escapeHtml(w.def || '')}</td></tr>`
		)
		.join('');
}

const DOC_CSS = `
@page { size: A4; margin: 2cm 1.6cm; }
body { font-family: "Microsoft YaHei", "PingFang SC", sans-serif; font-size: 11pt; color: #222; }
h1 { font-size: 17pt; margin: 0 0 4pt; }
p.meta { color: #666; font-size: 9pt; margin: 0 0 12pt; }
table { border-collapse: collapse; width: 100%; }
th, td { border: 0.5pt solid #999; padding: 5pt 7pt; vertical-align: top; text-align: left; }
th { background: #efefef; font-size: 10pt; }
td.n { width: 8%; color: #777; }
td.w { width: 28%; font-weight: bold; }
tr { page-break-inside: avoid; }
`.trim();

// Word opens an HTML file with a .doc extension natively, so exporting needs no
// library and the page stays dependency-free. (The PDF route goes through the
// browser's own print-to-PDF, which also keeps Chinese text intact.)
function buildWordDoc(words, meta) {
	const m = meta || {};
	const title = m.title || '单词本';
	const stamp = m.date ? ` · 导出于 ${m.date}` : '';
	return (
		'<!DOCTYPE html><html xmlns:o="urn:schemas-microsoft-com:office:office" ' +
		'xmlns:w="urn:schemas-microsoft-com:office:word"><head><meta charset="utf-8">' +
		`<title>${escapeHtml(title)}</title>` +
		'<!--[if gte mso 9]><xml><w:WordDocument><w:View>Print</w:View>' +
		'<w:Zoom>100</w:Zoom></w:WordDocument></xml><![endif]-->' +
		`<style>${DOC_CSS}</style></head><body>` +
		`<h1>${escapeHtml(title)}</h1>` +
		`<p class="meta">共 ${words.length} 个词${stamp}</p>` +
		'<table><thead><tr><th>#</th><th>单词</th><th>释义</th></tr></thead><tbody>' +
		wordRowsHtml(words) +
		'</tbody></table></body></html>'
	);
}

if (typeof module !== 'undefined') {
	module.exports = {
		decisionOf,
		makePool,
		parseWordList,
		pickNext,
		escapeHtml,
		wordRowsHtml,
		buildWordDoc,
	};
}
