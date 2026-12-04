const STORE_KEY = 'word-screener-v1';
const POOL_KEY = 'word-screener-pool-v1';

// decision: { s: 'known' | 'unknown' | 'ignored', t: epoch ms,
//             r: 1 if the meaning was revealed before deciding,
//             tr: 1 once an unknown word was transferred to the card tool }

// pool: { name: string, at: epoch ms, entries: [{ word, zipf }] }
// The imported word list lives in localStorage so it survives a reload.

const $ = (id) => document.getElementById(id);

let pool = loadPool();
let words = pool ? makePool(pool.entries) : [];
let byWord = new Map(words.map((w) => [w.word, w]));
let state = loadState();
let current = null;
const seenMeaning = new Set(); // words whose meaning was revealed this session
const undoStack = [];
const defCache = new Map();

function loadState() {
	try {
		const s = JSON.parse(localStorage.getItem(STORE_KEY));
		if (s && s.decisions) return s;
	} catch (e) {
		/* corrupt state: start fresh */
	}
	return { decisions: {} };
}

function saveState() {
	localStorage.setItem(STORE_KEY, JSON.stringify(state));
}

// ---------- word pool ----------

function loadPool() {
	try {
		const p = JSON.parse(localStorage.getItem(POOL_KEY));
		if (p && Array.isArray(p.entries)) {
			return { name: p.name || '', at: p.at || 0, entries: p.entries };
		}
	} catch (e) {
		/* corrupt or absent: no pool */
	}
	return null;
}

function setPool(p) {
	pool = p;
	words = p ? makePool(p.entries) : [];
	byWord = new Map(words.map((w) => [w.word, w]));
}

function importWordList(file) {
	file.text().then((text) => {
		const { entries, skipped, withFreq } = parseWordList(text);
		if (!entries.length) {
			alert(
				`No usable words found in “${file.name}”.\n\n` +
					'Expected one word per line — plain text, CSV or TSV.'
			);
			return;
		}

		let carried = 0;
		for (const e of entries) if (decisionOf(state.decisions, e.word)) carried++;

		const p = { name: file.name, at: Date.now(), entries };
		try {
			localStorage.setItem(POOL_KEY, JSON.stringify(p));
		} catch (e) {
			alert(
				`“${file.name}” is too large for browser storage (${entries.length.toLocaleString()} words).\n\n` +
					'Try a smaller list, or split it up.'
			);
			return;
		}

		setPool(p);
		undoStack.length = 0;
		current = null;
		renderAll();
		nextWord();
		showView('screen');

		let msg = `${entries.length.toLocaleString()} words loaded`;
		if (!withFreq) msg += ' · no frequency data, order is random';
		if (skipped) msg += ` · ${skipped.toLocaleString()} lines skipped`;
		if (carried) msg += ` · ${carried.toLocaleString()} earlier ratings matched`;
		toast(msg);
	});
}

function clearPool() {
	if (!words.length) return;
	if (!confirm('Remove the imported word list? Your screening progress is kept.')) return;
	localStorage.removeItem(POOL_KEY);
	setPool(null);
	current = null;
	renderAll();
}

let toastTimer = null;
function toast(msg) {
	const el = $('toast');
	el.textContent = msg;
	el.classList.add('show');
	clearTimeout(toastTimer);
	toastTimer = setTimeout(() => el.classList.remove('show'), 3600);
}

// ---------- screening ----------

function nextWord() {
	current = pickNext(words, state.decisions);
	renderCard();
}

function decide(status) {
	if (!current) return;
	const d = { s: status, t: Date.now() };
	if (seenMeaning.has(current.word)) d.r = 1;
	state.decisions[current.word] = d;
	undoStack.push(current.word);
	if (undoStack.length > 200) undoStack.shift();
	saveState();
	nextWord();
	renderStats();
}

function undo() {
	const w = undoStack.pop();
	if (!w) return;
	delete state.decisions[w];
	saveState();
	current = byWord.get(w) || null;
	if (!current) return renderCard();
	renderCard();
	renderStats();
	if (seenMeaning.has(w)) reveal(); // the meaning was already shown — keep it honest
}

async function reveal() {
	if (!current) return;
	const word = current.word;
	seenMeaning.add(word);
	const panel = $('definition');
	panel.hidden = false;
	panel.innerHTML =
		lookupLinks(word) + '<p class="defs" id="defs">Loading definition…</p>';
	const defs = await fetchDefs(word);
	if (!current || current.word !== word) return; // user moved on meanwhile
	$('defs').innerHTML = defs === null
		? 'No definition found — use the links above.'
		: defs.map((d) => `<b>${d.pos}</b> ${escapeHtml(d.def)}`).join('<br>');
}

function lookupLinks(word) {
	const w = encodeURIComponent(word);
	return `<p class="links">
		<a href="https://www.dict.cc/?s=${w}" target="_blank" rel="noopener">dict.cc</a>
		<a href="https://en.wiktionary.org/wiki/${w}" target="_blank" rel="noopener">Wiktionary</a>
	</p>`;
}

async function fetchDefs(word) {
	if (defCache.has(word)) return defCache.get(word);
	let result = null;
	try {
		const res = await fetch(
			'https://api.dictionaryapi.dev/api/v2/entries/en/' + encodeURIComponent(word)
		);
		if (res.ok) {
			const data = await res.json();
			const out = [];
			for (const entry of data) {
				for (const m of entry.meanings || []) {
					const def = m.definitions && m.definitions[0] && m.definitions[0].definition;
					if (def) out.push({ pos: m.partOfSpeech || '', def });
					if (out.length >= 4) break;
				}
				if (out.length >= 4) break;
			}
			if (out.length) result = out;
		}
	} catch (e) {
		/* offline or CORS trouble: links remain */
	}
	defCache.set(word, result);
	return result;
}

function escapeHtml(s) {
	return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

// ---------- collected list ----------

// Unknown words, most frequent first. Words that were screened under an earlier
// pool stay in the list even after the pool is swapped or cleared, so a list of
// gaps is never silently lost.
function collected() {
	const out = [];
	for (const [w, d] of Object.entries(state.decisions)) {
		if (d.s !== 'unknown' || d.tr) continue;
		out.push(byWord.get(w) || { word: w, zipf: DEFAULT_ZIPF, hasFreq: false });
	}
	return out.sort((a, b) => b.zipf - a.zipf);
}

function transferred() {
	return Object.entries(state.decisions)
		.filter(([, d]) => d.s === 'unknown' && d.tr)
		.map(([w]) => w)
		.sort();
}

function renderCollected() {
	const list = collected();
	$('collected-count').textContent = list.length;
	$('collected-list').innerHTML = list
		.map(
			(w) => `<li>
				<span class="w">${escapeHtml(w.word)}</span>
				${w.hasFreq ? `<span class="zipf" title="Zipf frequency">${w.zipf.toFixed(1)}</span>` : ''}
				${state.decisions[w.word].r ? '<span class="peeked" title="meaning was revealed">○</span>' : ''}
				<button class="small" data-transfer="${escapeHtml(w.word)}">✓ transferred</button>
			</li>`
		)
		.join('');
	const tr = transferred();
	$('transferred-count').textContent = tr.length;
	$('transferred-list').innerHTML = tr
		.map((w) => `<li><span class="w">${escapeHtml(w)}</span> <button class="small" data-untransfer="${escapeHtml(w)}">undo</button></li>`)
		.join('');
}

function copyCollected() {
	const text = collected().map((w) => w.word).join('\n');
	navigator.clipboard.writeText(text).then(() => flash('btn-copy', 'Copied!'));
}

function markAllTransferred() {
	for (const w of collected()) state.decisions[w.word].tr = 1;
	saveState();
	renderCollected();
	renderStats();
}

function flash(id, text) {
	const btn = $(id);
	const old = btn.textContent;
	btn.textContent = text;
	setTimeout(() => (btn.textContent = old), 1200);
}

// ---------- stats / data ----------

const pct = (num, den) => (den ? ((num / den) * 100).toFixed(1) : '0.0');

function renderStats() {
	const ds = Object.values(state.decisions);
	const total = words.length;
	const anyFreq = words.some((w) => w.hasFreq);
	const done = ds.length;
	const unknown = ds.filter((d) => d.s === 'unknown').length;
	const midnight = new Date();
	midnight.setHours(0, 0, 0, 0);
	const today = ds.filter((d) => d.t >= midnight.getTime()).length;

	$('progress').textContent = total
		? `${done.toLocaleString()} / ${total.toLocaleString()} screened · ` +
		  `${unknown} unknown · ${today} today`
		: 'No word list loaded — import one to start screening.';
	$('tab-collected').textContent = `Collected (${collected().length})`;

	$('pool-info').textContent = total
		? `${total.toLocaleString()} words` +
		  (pool && pool.name ? ` · imported from ${pool.name}` : '') +
		  (anyFreq ? '' : ' · no frequency data')
		: 'No word list loaded yet. Import a plain-text or CSV/TSV list of words.';

	// share of running-text word occurrences covered by decided words
	let freqDone = 0;
	let freqTotal = 0;
	if (anyFreq) {
		for (const w of words) {
			if (!w.hasFreq) continue;
			const f = Math.pow(10, w.zipf);
			freqTotal += f;
			if (decisionOf(state.decisions, w.word)) freqDone += f;
		}
	}

	const known = ds.filter((d) => d.s === 'known').length;
	const ignored = ds.filter((d) => d.s === 'ignored').length;
	const peeked = ds.filter((d) => d.r).length;
	const rows = [
		['Pool', `${total.toLocaleString()} words`],
		['Screened', `${done.toLocaleString()}${total ? ` (${pct(done, total)}%)` : ''}`],
		['Known', known.toLocaleString()],
		['Unknown', unknown.toLocaleString()],
		['Ignored', ignored.toLocaleString()],
		['Revealed before deciding', peeked.toLocaleString()],
	];
	if (anyFreq) {
		rows.push([
			'Text coverage of screened words',
			`${(freqTotal ? (freqDone / freqTotal) * 100 : 0).toFixed(2)}%`,
		]);
	}

	renderBands();
	$('stats').innerHTML = rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('');
}

const BAND_LABELS = ['< 2.0', '2.0–2.5', '2.5–3.0', '3.0–3.5', '3.5–4.0', '4.0–4.5', '4.5–5.0', '≥ 5.0'];

// per-band screening stats and the P(unknown) estimate driving the draw
function renderBands() {
	const anyFreq = words.some((w) => w.hasFreq);
	$('band-help').hidden = !anyFreq;
	if (!anyFreq) {
		$('bands').innerHTML =
			'<tr><td>This word list has no frequency data, so every word is equally likely to be drawn.</td></tr>';
		return;
	}
	const pu = bandPUnknown(words, state.decisions);
	const poolN = new Array(BAND_LABELS.length).fill(0);
	const seen = new Array(BAND_LABELS.length).fill(0);
	const unknown = new Array(BAND_LABELS.length).fill(0);
	for (const w of words) {
		poolN[w.band]++;
		const d = decisionOf(state.decisions, w.word);
		if (!d || d.s === 'ignored') continue;
		seen[w.band]++;
		if (d.s === 'unknown') unknown[w.band]++;
	}
	$('bands').innerHTML =
		'<tr><th>Zipf band</th><th>Words</th><th>Screened</th><th>Unknown</th><th>est. P(unknown)</th></tr>' +
		BAND_LABELS.map((label, b) =>
			`<tr><td>${label}</td><td>${poolN[b].toLocaleString()}</td><td>${seen[b].toLocaleString()}</td>` +
			`<td>${unknown[b].toLocaleString()}</td><td>${(pu[b] * 100).toFixed(1)}%</td></tr>`
		).join('');
}

function exportState() {
	const blob = new Blob([JSON.stringify(state)], { type: 'application/json' });
	const a = document.createElement('a');
	a.href = URL.createObjectURL(blob);
	a.download = 'word-screener-backup.json';
	a.click();
	URL.revokeObjectURL(a.href);
}

function importState(file) {
	file.text().then((text) => {
		try {
			const s = JSON.parse(text);
			if (!s || typeof s.decisions !== 'object') throw new Error('bad format');
			state = s;
			saveState();
			renderAll();
			nextWord();
		} catch (e) {
			alert('Import failed: ' + e.message);
		}
	});
}

function resetState() {
	if (!confirm('Delete ALL screening progress? Export a backup first!')) return;
	state = { decisions: {} };
	saveState();
	renderAll();
	nextWord();
}

// ---------- rendering / navigation ----------

function renderCard() {
	const empty = words.length === 0;
	const done = !empty && !current;
	$('empty').hidden = !empty;
	$('word').hidden = empty;
	if (!empty) $('word').textContent = done ? '🎉 Every word screened!' : current.word;
	$('definition').hidden = true;
	$('definition').innerHTML = '';
	$('controls').hidden = empty;
	$('secondary').hidden = empty;
	for (const b of ['btn-known', 'btn-unknown', 'btn-reveal', 'btn-ignore']) $(b).disabled = empty || done;
}

function renderAll() {
	renderCard();
	renderCollected();
	renderStats();
}

function showView(name) {
	for (const v of ['screen', 'collected', 'data']) {
		$(`view-${v}`).hidden = v !== name;
		$(`tab-${v}`).classList.toggle('active', v === name);
	}
	if (name === 'collected') renderCollected();
	if (name === 'data') renderStats();
}

// ---------- wiring ----------

$('btn-known').addEventListener('click', () => decide('known'));
$('btn-unknown').addEventListener('click', () => decide('unknown'));
$('btn-ignore').addEventListener('click', () => decide('ignored'));
$('btn-reveal').addEventListener('click', reveal);
$('btn-undo').addEventListener('click', undo);
$('word').addEventListener('click', reveal);
$('btn-copy').addEventListener('click', copyCollected);
$('btn-transfer-all').addEventListener('click', markAllTransferred);
$('btn-export').addEventListener('click', exportState);
$('btn-reset').addEventListener('click', resetState);
$('btn-import-pool').addEventListener('click', () => $('pool-file').click());
$('btn-import-empty').addEventListener('click', () => $('pool-file').click());
$('btn-clear-pool').addEventListener('click', clearPool);
$('pool-file').addEventListener('change', (e) => {
	if (e.target.files[0]) importWordList(e.target.files[0]);
	e.target.value = '';
});
$('import-file').addEventListener('change', (e) => {
	if (e.target.files[0]) importState(e.target.files[0]);
	e.target.value = '';
});
$('collected-list').addEventListener('click', (e) => {
	const w = e.target.dataset && e.target.dataset.transfer;
	if (!w) return;
	state.decisions[w].tr = 1;
	saveState();
	renderCollected();
});
$('transferred-list').addEventListener('click', (e) => {
	const w = e.target.dataset && e.target.dataset.untransfer;
	if (!w) return;
	delete state.decisions[w].tr;
	saveState();
	renderCollected();
});
for (const v of ['screen', 'collected', 'data']) {
	$(`tab-${v}`).addEventListener('click', () => showView(v));
}

// drag & drop a word list anywhere on the page
let dragDepth = 0;
document.addEventListener('dragenter', (e) => {
	if (!e.dataTransfer || !Array.from(e.dataTransfer.types).includes('Files')) return;
	dragDepth++;
	document.body.classList.add('dragging');
});
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('dragleave', () => {
	if (--dragDepth <= 0) {
		dragDepth = 0;
		document.body.classList.remove('dragging');
	}
});
document.addEventListener('drop', (e) => {
	e.preventDefault();
	dragDepth = 0;
	document.body.classList.remove('dragging');
	const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
	if (f) importWordList(f);
});

document.addEventListener('keydown', (e) => {
	if (e.altKey || e.ctrlKey || e.metaKey) return;
	if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) return;
	if ($('view-screen').hidden) return;
	if (!words.length) return;
	const key = e.key.toLowerCase();
	if (key === 'j' || e.key === 'ArrowRight') decide('known');
	else if (key === 'n' || e.key === 'ArrowLeft') decide('unknown');
	else if (e.key === ' ') reveal();
	else if (key === 'z') undo();
	else if (key === 'x') decide('ignored');
	else return;
	e.preventDefault();
});

// swipe on the card: right = known, left = unknown
let touchX = null;
let touchY = null;
$('card').addEventListener('touchstart', (e) => {
	touchX = e.changedTouches[0].clientX;
	touchY = e.changedTouches[0].clientY;
}, { passive: true });
$('card').addEventListener('touchend', (e) => {
	if (touchX === null) return;
	const dx = e.changedTouches[0].clientX - touchX;
	const dy = e.changedTouches[0].clientY - touchY;
	touchX = touchY = null;
	if (Math.abs(dx) > 60 && Math.abs(dx) > 2 * Math.abs(dy)) {
		decide(dx > 0 ? 'known' : 'unknown');
	}
}, { passive: true });

renderAll();
if (words.length) nextWord();
