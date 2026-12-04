// Pure logic, shared between the built page and test.js.
//
// Adaptive draw: a word's probability is proportional to
//   frequency^FREQ_EXP × P(unknown)
// i.e. the expected value of showing it (how often the user will encounter
// the word, times how likely it is to be a gap), with an extra bias toward
// frequent words. P(unknown) is estimated per frequency band from the user's
// own answers, so the draw order calibrates itself to their level.
//
// The pool is no longer built into the page: it comes from a word list the
// user imports (see parseWordList below).

// 1.0 = plain expected value. Raising it finds high-frequency gaps sooner at
// the cost of fewer total finds per session; 1.5 noticeably starves sessions.
const FREQ_EXP = 1.25;

// band boundaries on the Zipf scale; band 0 is zipf < 2, band 7 is zipf >= 5
const BAND_EDGES = [2, 2.5, 3, 3.5, 4, 4.5, 5];

// prior P(unknown) per band: a typical intermediate learner (logistic around
// Zipf 3.5). Only shapes the cold start — fades after PRIOR_STRENGTH answers.
const BAND_PRIOR = [0.98, 0.94, 0.84, 0.64, 0.36, 0.16, 0.06, 0.012];
const PRIOR_STRENGTH = 20;

// Imported lists often carry no frequency data. Those words are treated as
// Zipf 4 (everyday vocabulary) so the draw still has a footing, but they keep
// a flag so the UI can say the ranking is not actually frequency-aware.
const DEFAULT_ZIPF = 4;

function bandOf(zipf) {
	let b = 0;
	while (b < BAND_EDGES.length && zipf >= BAND_EDGES[b]) b++;
	return b;
}

// Decisions are stored in a plain object keyed by word, but the pool may contain
// words like "constructor" that collide with Object.prototype properties —
// always look up decisions through this guard, never by direct indexing.
function decisionOf(decisions, word) {
	return Object.hasOwn(decisions, word) ? decisions[word] : undefined;
}

// ---------- pool ----------

// entries: [{ word: string, zipf: number | null, def?: string }] -> runtime
// pool with the derived band and draw weight.
function makePool(entries) {
	return entries.map((e) => {
		const hasFreq = typeof e.zipf === 'number' && Number.isFinite(e.zipf);
		const zipf = hasFreq ? e.zipf : DEFAULT_ZIPF;
		return {
			word: e.word,
			zipf,
			hasFreq,
			def: typeof e.def === 'string' ? e.def : '',
			band: bandOf(zipf),
			fw: Math.pow(10, zipf * FREQ_EXP),
		};
	});
}

// ---------- word-list import ----------

const WORD_HEADER = /^(word|words|lemma|term|entry|entries|spelling|单词|词汇|词条)$/i;
const FREQ_HEADER = /(zipf|freq|frequen|count|frequency|词频|频率)/i;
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
// guessed: skip the word cell and anything numeric (frequencies, pknown, raw
// counts), then prefer the longest remaining cell, and any CJK cell over a
// Latin one — that keeps a "n." or "B2" column from being taken as the meaning.
function pickMeaning(cells, wordCol, defCol) {
	let best = '';
	let score = -1;
	for (let c = 0; c < cells.length; c++) {
		if (c === wordCol || c === defCol) continue;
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

// Accepts, per line: "word", "word, zipf", "word zipf", "word, pknown, zipf"
// (the upstream words.csv layout), any of those with a meaning column, and any
// of those with a header row naming the columns. Returns the entries plus
// counters for the import summary.
function parseWordList(text) {
	const lines = String(text)
		.replace(/^\uFEFF/, '')
		.split(/\r?\n/)
		.map((l) => l.trim())
		.filter((l) => l && !l.startsWith('#'));

	const sep = detectSep(lines);
	const entries = [];
	const seen = new Set();
	let skipped = 0;
	let withFreq = 0;

	let start = 0;
	let wordCol = 0;
	let freqCol = -1;
	let defCol = -1;

	// A header row must have more than one cell: in a single-column list the
	// first line is a word, and words like "term" or "entry" are real entries.
	if (lines.length) {
		const cells = (sep ? splitDelimited(lines[0], sep) : lines[0].split(/\s+/)).map(cleanCell);
		if (cells.length > 1) {
			const wi = cells.findIndex((c) => WORD_HEADER.test(c));
			const fi = cells.findIndex((c) => FREQ_HEADER.test(c));
			const di = cells.findIndex((c) => DEF_HEADER.test(c));
			if (wi >= 0 || fi >= 0 || di >= 0) {
				if (wi >= 0) wordCol = wi;
				else {
					// No column named "word": take the first one that is neither the
					// frequency nor the meaning, rather than blindly assuming column 0.
					const rest = cells.findIndex((_, i) => i !== fi && i !== di);
					wordCol = rest >= 0 ? rest : 0;
				}
				freqCol = fi;
				defCol = di;
				start = 1;
			}
		}
	}

	for (let i = start; i < lines.length; i++) {
		const line = lines[i];
		let word = '';
		let zipf = null;
		let def = '';

		const cells = sep ? splitDelimited(line, sep).map(cleanCell) : null;
		if (cells && cells.length > Math.max(1, wordCol)) {
			word = cells[wordCol] || '';
			if (freqCol >= 0) {
				if (isNumeric(cells[freqCol] || '')) zipf = Number(cells[freqCol]);
			} else {
				// No header: take the last cell in the Zipf range. Prevalence-like
				// columns (0–1) and raw counts are ignored rather than mistaken.
				for (let c = cells.length - 1; c >= 0; c--) {
					if (c === wordCol) continue;
					const v = cells[c];
					if (isNumeric(v) && Number(v) >= 1 && Number(v) <= 8) {
						zipf = Number(v);
						break;
					}
				}
			}
			def = defCol >= 0 ? (cells[defCol] || '').trim() : pickMeaning(cells, wordCol, freqCol);
		} else {
			// Whitespace line (or a single-column file): a trailing number is the
			// frequency, everything before it is the word — so "ice cream 4.2"
			// keeps its space.
			const toks = line.split(/\s+/);
			const last = toks[toks.length - 1];
			if (toks.length > 1 && isNumeric(last) && Number(last) >= 1 && Number(last) <= 8) {
				zipf = Number(last);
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
		if (zipf !== null && (zipf < 1 || zipf > 8)) zipf = null;

		def = def.replace(/\s+/g, ' ').trim();
		if (def.length > MAX_DEF_LEN) def = def.slice(0, MAX_DEF_LEN).trim() + '…';
		if (def.toLowerCase() === word.toLowerCase()) def = '';

		const key = word.toLowerCase();
		if (seen.has(key)) {
			skipped++;
			continue;
		}
		seen.add(key);
		if (zipf !== null) withFreq++;
		const entry = { word, zipf };
		if (def) entry.def = def; // omitted when empty, so huge lists stay small
		entries.push(entry);
	}

	return { entries, skipped, withFreq };
}

// ---------- draw ----------

// Smoothed share of "unknown" answers per band. Ignored words don't count;
// known-after-reveal counts as known, since it predicts the next click.
function bandPUnknown(words, decisions) {
	const seen = new Array(BAND_PRIOR.length).fill(0);
	const unknown = new Array(BAND_PRIOR.length).fill(0);
	for (const w of words) {
		const d = decisionOf(decisions, w.word);
		if (!d || d.s === 'ignored') continue;
		seen[w.band]++;
		if (d.s === 'unknown') unknown[w.band]++;
	}
	return BAND_PRIOR.map(
		(p0, b) => (unknown[b] + p0 * PRIOR_STRENGTH) / (seen[b] + PRIOR_STRENGTH)
	);
}

// Weighted draw without replacement over the undecided rest of the pool.
function pickNext(words, decisions, rand = Math.random) {
	const p = bandPUnknown(words, decisions);
	let total = 0;
	for (const w of words) if (!decisionOf(decisions, w.word)) total += w.fw * p[w.band];
	if (total === 0) return null;
	let r = rand() * total;
	for (const w of words) {
		if (decisionOf(decisions, w.word)) continue;
		r -= w.fw * p[w.band];
		if (r <= 0) return w;
	}
	// float rounding tail: return the last undecided word
	for (let i = words.length - 1; i >= 0; i--) {
		if (!decisionOf(decisions, words[i].word)) return words[i];
	}
	return null;
}

if (typeof module !== 'undefined') {
	module.exports = {
		FREQ_EXP,
		BAND_EDGES,
		BAND_PRIOR,
		PRIOR_STRENGTH,
		DEFAULT_ZIPF,
		bandOf,
		decisionOf,
		makePool,
		parseWordList,
		bandPUnknown,
		pickNext,
	};
}
