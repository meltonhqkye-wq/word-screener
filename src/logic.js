// Pure logic, shared between the built page and test.js.
//
// Adaptive draw: a word's probability is proportional to
//   frequency^FREQ_EXP × P(unknown)
// i.e. the expected value of showing it (how often the user will encounter
// the word, times how likely it is to be a gap), with an extra bias toward
// frequent words. P(unknown) is estimated per frequency band from the user's
// own answers, so the draw order calibrates itself to their level.

// 1.0 = plain expected value. Raising it finds high-frequency gaps sooner at
// the cost of fewer total finds per session; 1.5 noticeably starves sessions.
const FREQ_EXP = 1.25;

// band boundaries on the Zipf scale; band 0 is zipf < 2, band 7 is zipf >= 5
const BAND_EDGES = [2, 2.5, 3, 3.5, 4, 4.5, 5];

// prior P(unknown) per band: a typical intermediate learner (logistic around
// Zipf 3.5). Only shapes the cold start — fades after PRIOR_STRENGTH answers.
const BAND_PRIOR = [0.98, 0.94, 0.84, 0.64, 0.36, 0.16, 0.06, 0.012];
const PRIOR_STRENGTH = 20;

function bandOf(zipf) {
	let b = 0;
	while (b < BAND_EDGES.length && zipf >= BAND_EDGES[b]) b++;
	return b;
}

// Decisions are stored in a plain object keyed by word, but the pool contains
// words like "constructor" that collide with Object.prototype properties —
// always look up decisions through this guard, never by direct indexing.
function decisionOf(decisions, word) {
	return Object.hasOwn(decisions, word) ? decisions[word] : undefined;
}

// One entry per line: "word zipf", pre-sorted by zipf descending.
function parseData(text) {
	return text
		.trim()
		.split('\n')
		.map((line) => {
			const i = line.lastIndexOf(' ');
			const zipf = Number(line.slice(i + 1));
			return { word: line.slice(0, i), zipf, band: bandOf(zipf), fw: Math.pow(10, zipf * FREQ_EXP) };
		});
}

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
	module.exports = { FREQ_EXP, BAND_EDGES, BAND_PRIOR, PRIOR_STRENGTH, bandOf, decisionOf, parseData, bandPUnknown, pickNext };
}
