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

// Writing needs the same guard as reading: `decisions['__proto__'] = d` would
// set the prototype instead of storing a rating, so the word stays "undecided"
// for ever and the draw keeps returning it. Assignment also cannot be trusted
// for "constructor" / "toString" — reading those back yields a function, which
// a plain `{ ...prev }` then turns into `{}`, a rating with no status at all.
function setOwn(obj, key, value) {
	Object.defineProperty(obj, key, {
		value,
		writable: true,
		enumerable: true,
		configurable: true,
	});
}

function clearOwn(obj, key) {
	if (Object.hasOwn(obj, key)) delete obj[key];
}

// ---------- saved state ----------

const STATUSES = new Set(['known', 'unknown', 'ignored']);

// A backup file is untrusted input: rejecting a wrong shape here is what keeps
// `Object.hasOwn(null, …)` from throwing during the first render, after which
// the page is dead and even the reset button is out of reach. Returns a clean
// state object, or null when the input cannot be a backup at all.
function sanitizeState(raw) {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
	const src = raw.decisions;
	if (!src || typeof src !== 'object' || Array.isArray(src)) return null;

	const decisions = {};
	let total = 0;
	let kept = 0;
	for (const [word, d] of Object.entries(src)) {
		total++;
		if (!word || !d || typeof d !== 'object') continue;
		if (!STATUSES.has(d.s)) continue;
		const out = { s: d.s, t: Number.isFinite(d.t) ? d.t : 0 };
		if (d.r) out.r = 1;
		if (d.tr) out.tr = 1;
		if (Number.isInteger(d.rn) && d.rn > 0) out.rn = d.rn;
		setOwn(decisions, word, out);
		kept++;
	}
	// A file with ratings that are all unusable is not a backup of this app;
	// importing it would wipe the current progress with an empty state.
	if (total && !kept) return null;

	let round = null;
	const r = raw.round;
	if (r && typeof r === 'object' && Array.isArray(r.words)) {
		const words = r.words.filter((w) => typeof w === 'string' && w);
		if (words.length) {
			const done = {};
			const doneSrc = r.done && typeof r.done === 'object' ? r.done : {};
			for (const w of Object.keys(doneSrc)) setOwn(done, w, 1);
			round = { n: Number.isInteger(r.n) && r.n > 0 ? r.n : 1, words, done };
		}
	}

	const roundLog = Array.isArray(raw.roundLog)
		? raw.roundLog
				.filter((e) => e && typeof e === 'object' && Number.isInteger(e.n) && e.n > 0)
				.slice(-100)
				.map((e) => ({
					n: e.n,
					at: Number.isFinite(e.at) ? e.at : 0,
					screened: Number.isFinite(e.screened) ? e.screened : 0,
					total: Number.isFinite(e.total) ? e.total : 0,
					left: Number.isFinite(e.left) ? e.left : 0,
				}))
		: [];

	const state = { decisions };
	if (round) state.round = round;
	if (roundLog.length) state.roundLog = roundLog;
	return state;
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
			// Only a row that names the *word* column counts as a header. A first
			// row whose meaning happens to read "翻译" / "意思" / "note" is data
			// ("translate,翻译"), and swallowing it would drop a word silently:
			// it is not counted as skipped, so the import summary looks clean.
			if (wi >= 0) {
				wordCol = wi;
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

		// Collapse runs of whitespace, then drop spaces that sit between two CJK
		// characters — lists often carry "违背； 违抗" and that stray space makes the
		// meaning wrap onto an extra line for no reason.
		def = def
			.replace(/\s+/g, ' ')
			.replace(/(?<=[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef])\s+(?=[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef])/g, '')
			.trim();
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

// Rows of four word/meaning pairs, padded so the grid stays rectangular. Used by
// the print view the browser turns into a PDF.
const HTML_PAIRS = 4;

function wordRowsHtml(words) {
	const rows = [];
	for (let i = 0; i < words.length; i += HTML_PAIRS) {
		const slice = words.slice(i, i + HTML_PAIRS);
		let cells = '';
		for (const w of slice) {
			cells +=
				`<td class="w">${escapeHtml(w.word)}</td>` +
				`<td class="d">${escapeHtml(w.def || '')}</td>`;
		}
		for (let k = slice.length; k < HTML_PAIRS; k++) cells += '<td class="w"></td><td class="d"></td>';
		rows.push(`<tr>${cells}</tr>`);
	}
	return rows.join('');
}

// ---------- .docx (OOXML) ----------
//
// An earlier version exported an HTML file named .doc. Word opens that, but
// every other viewer — document previews, Google Docs, Pages, most phone apps —
// expects a real Word binary or OOXML and shows HTML as garbage. So the export
// writes a genuine .docx: a ZIP of three XML parts, stored uncompressed, built
// by hand so the page still needs no library and no network.

const CRC_TABLE = (() => {
	const t = new Uint32Array(256);
	for (let i = 0; i < 256; i++) {
		let c = i;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		t[i] = c >>> 0;
	}
	return t;
})();

function crc32(bytes) {
	let c = 0xffffffff;
	for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

// Minimal ZIP writer, "stored" entries only. Word and every zip tool accept it.
function zipStore(files) {
	const enc = new TextEncoder();
	const now = new Date();
	const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xffff;
	const dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;

	const local = [];
	const central = [];
	let offset = 0;

	for (const f of files) {
		const name = enc.encode(f.name);
		const crc = crc32(f.data);
		const size = f.data.length;

		const head = new Uint8Array(30 + name.length);
		const hv = new DataView(head.buffer);
		hv.setUint32(0, 0x04034b50, true);
		hv.setUint16(4, 20, true); // version needed
		hv.setUint16(6, 0, true); // flags
		hv.setUint16(8, 0, true); // method 0 = stored
		hv.setUint16(10, dosTime, true);
		hv.setUint16(12, dosDate, true);
		hv.setUint32(14, crc, true);
		hv.setUint32(18, size, true);
		hv.setUint32(22, size, true);
		hv.setUint16(26, name.length, true);
		hv.setUint16(28, 0, true); // extra field length
		head.set(name, 30);
		local.push(head, f.data);

		const cen = new Uint8Array(46 + name.length);
		const cv = new DataView(cen.buffer);
		cv.setUint32(0, 0x02014b50, true);
		cv.setUint16(4, 20, true); // version made by
		cv.setUint16(6, 20, true); // version needed
		cv.setUint16(8, 0, true);
		cv.setUint16(10, 0, true); // stored
		cv.setUint16(12, dosTime, true);
		cv.setUint16(14, dosDate, true);
		cv.setUint32(16, crc, true);
		cv.setUint32(20, size, true);
		cv.setUint32(24, size, true);
		cv.setUint16(28, name.length, true);
		cv.setUint16(30, 0, true); // extra
		cv.setUint16(32, 0, true); // comment
		cv.setUint16(34, 0, true); // disk number
		cv.setUint16(36, 0, true); // internal attributes
		cv.setUint32(38, 0, true); // external attributes
		cv.setUint32(42, offset, true);
		cen.set(name, 46);
		central.push(cen);

		offset += head.length + size;
	}

	const centralSize = central.reduce((n, c) => n + c.length, 0);
	const end = new Uint8Array(22);
	const ev = new DataView(end.buffer);
	ev.setUint32(0, 0x06054b50, true);
	ev.setUint16(4, 0, true);
	ev.setUint16(6, 0, true);
	ev.setUint16(8, files.length, true);
	ev.setUint16(10, files.length, true);
	ev.setUint32(12, centralSize, true);
	ev.setUint32(16, offset, true);
	ev.setUint16(20, 0, true);

	const out = new Uint8Array(offset + centralSize + end.length);
	let p = 0;
	for (const c of local) {
		out.set(c, p);
		p += c.length;
	}
	for (const c of central) {
		out.set(c, p);
		p += c.length;
	}
	out.set(end, p);
	return out;
}

const DOCX_FONT = '<w:rFonts w:ascii="Calibri" w:eastAsia="Microsoft YaHei" w:hAnsi="Calibri"/>';
const DOCX_BORDERS = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
	.map((s) => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="cccccc"/>`)
	.join('');

function docxCell(text, o) {
	const opt = o || {};
	const tcPr =
		(opt.w ? `<w:tcW w:w="${opt.w}" w:type="dxa"/>` : '') +
		(opt.fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${opt.fill}"/>` : '');
	const rPr =
		DOCX_FONT +
		(opt.bold ? '<w:b/>' : '') +
		(opt.color ? `<w:color w:val="${opt.color}"/>` : '') +
		`<w:sz w:val="${opt.sz || 21}"/>`;
	return (
		`<w:tc><w:tcPr>${tcPr}</w:tcPr><w:p><w:pPr><w:spacing w:before="20" w:after="20"/></w:pPr>` +
		`<w:r><w:rPr>${rPr}</w:rPr><w:t xml:space="preserve">${escapeHtml(text)}</w:t></w:r></w:p></w:tc>`
	);
}

// Returns the .docx as bytes. Four word/meaning pairs per row, two columns per
// pair, small type — no title, date, numbering or header row. The last row is
// padded with empty cells so the grid stays rectangular.
const DOCX_PAIRS = 4;
const DOCX_WORD_W = 1300; // dxa, ~2.3 cm
const DOCX_DEF_W = 1200;

function buildDocx(words) {
	const rows = [];
	for (let i = 0; i < words.length; i += DOCX_PAIRS) {
		const slice = words.slice(i, i + DOCX_PAIRS);
		let cells = '';
		for (const w of slice) {
			cells += docxCell(w.word, { w: DOCX_WORD_W, bold: true, sz: 16 });
			cells += docxCell(w.def || '', { w: DOCX_DEF_W, sz: 16 });
		}
		for (let k = slice.length; k < DOCX_PAIRS; k++) {
			cells += docxCell('', { w: DOCX_WORD_W, sz: 16 });
			cells += docxCell('', { w: DOCX_DEF_W, sz: 16 });
		}
		rows.push(`<w:tr>${cells}</w:tr>`);
	}

	const document =
		'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
		'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
		'<w:tbl><w:tblPr><w:tblW w:w="10000" w:type="dxa"/>' +
		`<w:tblBorders>${DOCX_BORDERS}</w:tblBorders>` +
		'<w:tblCellMar><w:top w:w="20" w:type="dxa"/><w:left w:w="80" w:type="dxa"/>' +
		'<w:bottom w:w="20" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
		'<w:tblGrid>' +
		'<w:gridCol w:w="1300"/><w:gridCol w:w="1200"/><w:gridCol w:w="1300"/><w:gridCol w:w="1200"/>' +
		'<w:gridCol w:w="1300"/><w:gridCol w:w="1200"/><w:gridCol w:w="1300"/><w:gridCol w:w="1200"/>' +
		'</w:tblGrid>' +
		rows.join('') +
		'</w:tbl>' +
		// Word wants a paragraph after a table that ends the body.
		'<w:p/>' +
		'<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>' +
		'<w:pgMar w:top="1134" w:right="907" w:bottom="1134" w:left="907" ' +
		'w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>' +
		'</w:body></w:document>';

	const contentTypes =
		'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
		'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
		'<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
		'<Default Extension="xml" ContentType="application/xml"/>' +
		'<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
		'</Types>';

	const rels =
		'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
		'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
		'<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
		'</Relationships>';

	const enc = new TextEncoder();
	return zipStore([
		{ name: '[Content_Types].xml', data: enc.encode(contentTypes) },
		{ name: '_rels/.rels', data: enc.encode(rels) },
		{ name: 'word/document.xml', data: enc.encode(document) },
	]);
}

// ---------- .pdf ----------
//
// The page is rendered to JPEG images (so Chinese uses the system font instead of
// an embedded one, which would cost megabytes) and each image becomes one PDF
// page. Text is therefore an image: it prints and reads fine, but cannot be
// selected or searched — the browser's print dialog ("打印") remains the way to
// get selectable text.

// pages: [{ jpeg: Uint8Array, width: number, height: number }] -> PDF bytes.
// pageSize is [width, height] in points; A4 portrait by default.
const PDF_A4 = [595.28, 841.89];

function buildPdf(pages, pageSize) {
	const [pw, ph] = pageSize || PDF_A4;
	const enc = new TextEncoder();
	const chunks = [];
	const offsets = [0]; // object 0 is the free head of the xref chain
	let length = 0;
	const push = (bytes) => {
		chunks.push(bytes);
		length += bytes.length;
	};
	const pushText = (s) => push(enc.encode(s));
	const startObj = (id, body) => {
		offsets[id] = length;
		pushText(`${id} 0 obj\n${body}\nendobj\n`);
	};

	pushText('%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n');

	const pageIds = [];
	const imgIds = [];
	const contentIds = [];
	let next = 3;
	for (let i = 0; i < pages.length; i++) {
		pageIds.push(next++);
		imgIds.push(next++);
		contentIds.push(next++);
	}
	const objCount = next - 1;

	startObj(1, '<< /Type /Catalog /Pages 2 0 R >>');
	startObj(
		2,
		`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`
	);

	for (let i = 0; i < pages.length; i++) {
		const p = pages[i];
		startObj(
			pageIds[i],
			`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] ` +
				`/Resources << /XObject << /Im0 ${imgIds[i]} 0 R >> >> /Contents ${contentIds[i]} 0 R >>`
		);

		offsets[imgIds[i]] = length;
		pushText(
			`${imgIds[i]} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${p.width} ` +
				`/Height ${p.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 ` +
				`/Filter /DCTDecode /Length ${p.jpeg.length} >>\nstream\n`
		);
		push(p.jpeg);
		pushText('\nendstream\nendobj\n');

		const cmd = `q\n${pw} 0 0 ${ph} 0 0 cm\n/Im0 Do\nQ\n`;
		offsets[contentIds[i]] = length;
		pushText(
			`${contentIds[i]} 0 obj\n<< /Length ${enc.encode(cmd).length} >>\nstream\n${cmd}\nendstream\nendobj\n`
		);
	}

	const xrefAt = length;
	let xref = `xref\n0 ${objCount + 1}\n0000000000 65535 f \n`;
	for (let id = 1; id <= objCount; id++) {
		xref += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
	}
	pushText(xref);
	pushText(
		`trailer\n<< /Size ${objCount + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`
	);

	const out = new Uint8Array(length);
	let pos = 0;
	for (const c of chunks) {
		out.set(c, pos);
		pos += c.length;
	}
	return out;
}

// ---------- rounds ----------
//
// After a screening pass the unknown words can be re-screened in rounds: each
// round works on the words that are still unknown, words rated known leave the
// list, and the loop ends when nothing is unknown any more. A round is
// { n, words: [...], done: { word: 1 } } — `done` holds the words already rated
// in this round, so the draw skips them even though their decision exists.

// How many words of the round are still unrated in it.
function roundLeft(round) {
	if (!round) return 0;
	return round.words.filter((w) => !decisionOf(round.done, w)).length;
}

// Outcome of a finished round: how many of its words ended up known versus still
// unknown. `decisions` holds the ratings made during the round.
function roundSummary(roundWords, decisions) {
	let known = 0;
	let still = 0;
	for (const w of roundWords) {
		const d = decisionOf(decisions, w);
		if (d && d.s === 'unknown') still++;
		else known++;
	}
	return { known, still };
}

// How many words of the pool have not been rated at all.
function undecidedCount(poolWords, decisions) {
	return poolWords.filter((w) => !decisionOf(decisions, w.word)).length;
}

// The first pass over the pool is done when nothing is left unrated.
function firstRoundComplete(poolWords, decisions) {
	return poolWords.length > 0 && undecidedCount(poolWords, decisions) === 0;
}

// Rounds are strictly sequential: the next one may start only when the pool has
// been screened once and the current round (if any) is finished. Ending a round
// early counts as finishing it — its unrated words simply carry into the next one.
function canStartNextRound(poolWords, decisions, round) {
	if (!poolWords.length) return false;
	if (round) return roundLeft(round) === 0;
	return firstRoundComplete(poolWords, decisions);
}

if (typeof module !== 'undefined') {
	module.exports = {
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
	};
}
