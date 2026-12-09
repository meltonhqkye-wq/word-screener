const STORE_KEY = 'word-screener-v1';
const POOL_KEY = 'word-screener-pool-v1';

// decision: { s: 'known' | 'unknown' | 'ignored', t: epoch ms,
//             r: 1 if the meaning was revealed before deciding,
//             tr: 1 once an unknown word was transferred to the card tool }

// pool: { name: string, at: epoch ms, entries: [{ word, def? }] }
// The imported word list normally lives in localStorage so it survives a reload.
// If the browser refuses to store it (storage blocked, or genuinely full) it
// falls back to sessionStorage and then to memory only, so the app keeps working
// instead of refusing the import — poolWhere says which one is in effect.

const $ = (id) => document.getElementById(id);

let poolWhere = 'local'; // 'local' | 'session' | 'memory'
let pool = loadPool();
let words = pool ? makePool(pool.entries) : [];
let byWord = new Map(words.map((w) => [w.word, w]));
let state = loadState();
let current = null;
const seenMeaning = new Set(); // words whose meaning was revealed this session
const undoStack = [];
let stateWarned = false;

function loadState() {
	try {
		// Same validation as an imported backup: a half-written or hand-edited
		// value must not take the page down before it can render.
		const s = sanitizeState(JSON.parse(localStorage.getItem(STORE_KEY)));
		if (s) return s;
	} catch (e) {
		/* corrupt state, or storage blocked: start fresh */
	}
	return { decisions: {} };
}

function saveState() {
	try {
		localStorage.setItem(STORE_KEY, JSON.stringify(state));
	} catch (e) {
		// Ratings must never break the screening loop just because storage is unavailable.
		if (!stateWarned) {
			stateWarned = true;
			toast('答题进度存不进浏览器 —— 关掉页面后不会保留');
		}
	}
}

// ---------- word pool ----------

function readPool(store) {
	const p = JSON.parse(store.getItem(POOL_KEY));
	if (p && Array.isArray(p.entries)) {
		return { name: p.name || '', at: p.at || 0, entries: p.entries };
	}
	return null;
}

function loadPool() {
	for (const [where, store] of [['local', 'localStorage'], ['session', 'sessionStorage']]) {
		try {
			const p = readPool(window[store]);
			if (p) {
				poolWhere = where;
				return p;
			}
		} catch (e) {
			/* corrupt, absent, or storage blocked: try the next one */
		}
	}
	return null;
}

function setPool(p) {
	pool = p;
	words = p ? makePool(p.entries) : [];
	byWord = new Map(words.map((w) => [w.word, w]));
}

// Why did the browser refuse the write? "quota" is a real full disk; "blocked"
// means this page may not use storage at all (private mode, sandboxed preview).
function storageProblem(e) {
	const n = e && e.name;
	if (n === 'QuotaExceededError' || n === 'NS_ERROR_DOM_QUOTA_REACHED') return 'quota';
	if (n === 'SecurityError') return 'blocked';
	return 'unknown';
}

function storageBytes() {
	try {
		let used = 0;
		for (let i = 0; i < localStorage.length; i++) {
			const k = localStorage.key(i);
			used += (k.length + (localStorage.getItem(k) || '').length) * 2; // UTF-16
		}
		return used;
	} catch (e) {
		return -1;
	}
}

function fmtSize(bytes) {
	if (bytes < 1024) return `${bytes} 字节`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace(/\.0$/, '')} KB`;
	return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// Returns where the pool ended up: 'local', 'session', or null when neither
// store accepted it. The reason is left in storePool.problem for the caller.
function storePool(p) {
	const json = JSON.stringify(p);
	for (const [where, store] of [['local', 'localStorage'], ['session', 'sessionStorage']]) {
		try {
			window[store].setItem(POOL_KEY, json);
			storePool.problem = null;
			return where;
		} catch (e) {
			storePool.problem = storageProblem(e);
		}
	}
	return null;
}

// file.text() always assumes UTF-8. A CSV saved by Excel on a Chinese Windows is
// GB18030, and decoding that as UTF-8 does not fail — it yields replacement
// characters, so every meaning arrives as rubbish with no warning at all.
// Decode strictly as UTF-8 first, then fall back to GB18030.
function readTextFile(file) {
	return file.arrayBuffer().then((buf) => {
		const bytes = new Uint8Array(buf);
		try {
			return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
		} catch (e) {
			try {
				return new TextDecoder('gb18030').decode(bytes);
			} catch (e2) {
				return new TextDecoder('utf-8').decode(bytes); // last resort: U+FFFD
			}
		}
	});
}

// Common tail of an import: the new list replaces the old one, and any round in
// progress is closed. A round holds the words of the *previous* pool; after a
// swap they cannot be drawn any more, so the round would sit "in progress" with
// no way to finish it.
function finishImport(p) {
	abandonRound();
	seenMeaning.clear();
	undoStack.length = 0;
	current = null;
	setPool(p);
	saveState(); // a round closed here must not come back after a reload
	renderAll();
	nextWord();
	showView('screen');
}

function importWordList(file) {
	return readTextFile(file)
		.then((text) => {
			const { entries, skipped, merged } = parseWordList(text);
			if (!entries.length) {
				alert(
					`“${file.name}”里没有找到可用的词。\n\n` +
						'需要每行一个词 —— 纯文本、CSV 或 TSV 都可以。'
				);
				return;
			}

			let carried = 0;
			for (const e of entries) if (decisionOf(state.decisions, e.word)) carried++;

			const p = { name: file.name, at: Date.now(), entries };
			const hadDefs = entries.some((e) => e.def);
			let where = storePool(p);
			let droppedDefs = false;
			// Definitions are the bulkiest part of the pool, so a genuine quota problem
			// is worth retrying without them. Blocked storage gains nothing from it.
			if (!where && hadDefs && storePool.problem === 'quota') {
				p.entries = entries.map(({ word }) => ({ word }));
				where = storePool(p);
				droppedDefs = !!where;
			}

			if (!where) {
				// Storage refused everything. Rather than leaving the user with a dead
				// app, keep the list in memory for this session — with its meanings,
				// since memory has no quota to save for — and say exactly why.
				p.entries = entries;
				poolWhere = 'memory';
				finishImport(p);
				const need = JSON.stringify(p).length * 2; // UTF-16, as localStorage counts it
				const used = storageBytes();
				alert(
					storePool.problem === 'quota'
						? `浏览器存储空间不够：这份词表需要约 ${fmtSize(need)}，` +
								`本页面已用约 ${used < 0 ? '未知' : fmtSize(used)}。\n\n` +
								'词表已载入，但只在本次打开期间有效 —— 关掉页面后要重新导入。'
						: '这个页面被浏览器禁止使用本地存储（常见于隐私模式或预览窗口）。\n\n' +
								'词表已载入，但只在本次打开期间有效 —— 关掉页面后要重新导入。'
				);
				return;
			}

			poolWhere = where;
			finishImport(p);

			if (droppedDefs) {
				alert('浏览器存储空间不够，释义没能保存（单词已载入）。\n\n想看释义的话，把词表拆小一点再导入。');
			}
			let msg = `已载入 ${entries.length.toLocaleString()} 个词`;
			if (!p.entries.some((e) => e.def)) msg += ' · 无释义列';
			if (merged) msg += ` · 合并 ${merged.toLocaleString()} 行重复词`;
			if (skipped) msg += ` · 跳过 ${skipped.toLocaleString()} 行`;
			if (carried) msg += ` · 匹配到 ${carried.toLocaleString()} 条已有记录`;
			if (where === 'session') msg += ' · 仅本次会话保存';
			toast(msg);
		})
		.catch(() => alert(`读取“${file.name}”失败 —— 文件可能已损坏或被其它程序占用。`));
}

function clearPool() {
	if (!words.length) return;
	if (!confirm('要移除已导入的词表吗？答题进度会保留。')) return;
	for (const store of ['localStorage', 'sessionStorage']) {
		try {
			window[store].removeItem(POOL_KEY);
		} catch (e) {
			/* storage unavailable: nothing to remove */
		}
	}
	poolWhere = 'local';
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

// In a round the draw is limited to that round's words, and "already rated in
// this round" replaces "already rated at all" as the filter.
function drawSet() {
	return state.round
		? state.round.words.map((w) => byWord.get(w)).filter(Boolean)
		: words;
}

function nextWord() {
	current = pickNext(drawSet(), state.round ? state.round.done : state.decisions);
	renderCard();
}

function decide(status) {
	if (!current) return;
	const word = current.word;
	// Never index `decisions` directly: "constructor" is a real English word, and
	// the prototype's constructor would be read back as a previous rating.
	const prev = decisionOf(state.decisions, word);

	if (status === 'ignored' && state.round) {
		// Mid-round skip: the word keeps its rating (it stays a gap for the next
		// round) and just sits this one out.
		setOwn(state.round.done, word, 1);
		undoStack.push({ word, prev: prev ? { ...prev } : null });
		saveState();
		nextWord();
		renderStats();
		return;
	}

	const d = { s: status, t: Date.now() };
	if (seenMeaning.has(word)) d.r = 1;
	if (state.round) d.rn = state.round.n;
	setOwn(state.decisions, word, d);
	if (state.round) setOwn(state.round.done, word, 1);
	undoStack.push({ word, prev: prev ? { ...prev } : null });
	if (undoStack.length > 200) undoStack.shift();
	saveState();
	nextWord();
	renderAll();
}

function undo() {
	const item = undoStack.pop();
	if (!item) return;
	const w = item.word;
	if (item.prev) setOwn(state.decisions, w, { ...item.prev });
	else clearOwn(state.decisions, w);
	if (state.round) clearOwn(state.round.done, w);
	saveState();
	current = byWord.get(w) || null;
	renderAll();
	if (current && seenMeaning.has(w)) reveal(); // the meaning was already shown — keep it honest
}

// ---------- rounds ----------
//
// 第二轮、第三轮……：每轮只筛上一轮仍不认识的词，认识一个少一个，
// 直到生词本清空。

function nextRoundNumber() {
	const fromLog = state.roundLog && state.roundLog.length
		? state.roundLog[state.roundLog.length - 1].n
		: 1;
	return Math.max(state.round ? state.round.n : 1, fromLog) + 1;
}

function startRound() {
	const list = collected().map((w) => w.word);
	if (!list.length) {
		alert('生词本里没有要复查的词 —— 先标几个「不认识」。');
		return;
	}
	if (!canStartNextRound(words, state.decisions, state.round)) {
		alert('要按顺序来：第一轮（整个词库）筛完才能开始第二轮，之后每轮也要筛完才能进下一轮。');
		return;
	}
	if (state.round) logRound(state.round); // the round being replaced still counts
	state.round = { n: nextRoundNumber(), words: list, done: {} };
	saveState();
	showView('screen');
	nextWord();
	toast(`第 ${state.round.n} 轮开始 · ${list.length} 个词`);
}

function endRound() {
	const r = state.round;
	if (!r) return;
	logRound(r);
	state.round = null;
	saveState();
	renderAll();
	nextWord();
	toast(`第 ${r.n} 轮已结束`);
}

function logRound(r) {
	if (!state.roundLog) state.roundLog = [];
	state.roundLog.push({
		n: r.n,
		at: Date.now(),
		screened: r.words.filter((w) => decisionOf(r.done, w)).length,
		total: r.words.length,
		left: roundSummary(r.words, state.decisions).still,
	});
	if (state.roundLog.length > 100) state.roundLog.shift();
}

// A round whose words are no longer in the pool can never be finished. Close it
// (keeping the record) instead of leaving the screener stuck on it.
function abandonRound() {
	if (!state.round) return;
	logRound(state.round);
	state.round = null;
}

// The meaning is whatever the imported list says — no request leaves the page,
// so this works offline and what you see is exactly your own word list.
function reveal() {
	if (!current) return;
	const word = current.word;
	seenMeaning.add(word);
	const entry = byWord.get(word);
	const def = (entry && entry.def) || '';
	const panel = $('definition');
	panel.hidden = false;
	panel.innerHTML = `<p class="defs">${def ? escapeHtml(def) : missingDefHint(word)}</p>`;
}

function missingDefHint(word) {
	if (!words.some((w) => w.def)) {
		return '这份词表没有释义列 —— 加上一列释义（列名写 meaning 或 释义）重新导入就会显示了。';
	}
	return `这份词表里没有「${escapeHtml(word)}」的释义。`;
}

// escapeHtml lives in logic.js (shared with the document export).
// ---------- collected list ----------

// Unknown words, alphabetically. Words that were screened under an earlier
// pool stay in the list even after the pool is swapped or cleared, so a list of
// gaps is never silently lost.
function collected() {
	const out = [];
	for (const [w, d] of Object.entries(state.decisions)) {
		if (d.s !== 'unknown' || d.tr) continue;
		out.push(byWord.get(w) || { word: w, def: '' });
	}
	return out.sort((a, b) => a.word.localeCompare(b.word));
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
				<span class="w">${escapeHtml(w.word)}${
					w.def ? `<span class="m">${escapeHtml(w.def)}</span>` : ''
				}</span>
				${state.decisions[w.word].r ? '<span class="peeked" title="作答前看过释义">○</span>' : ''}
				<button class="small" data-transfer="${escapeHtml(w.word)}">✓ 已导出</button>
			</li>`
		)
		.join('');
	const tr = transferred();
	$('transferred-count').textContent = tr.length;
	$('transferred-list').innerHTML = tr
		.map((w) => `<li><span class="w">${escapeHtml(w)}</span> <button class="small" data-untransfer="${escapeHtml(w)}">撤销</button></li>`)
		.join('');

	// 轮次入口：严格按顺序 —— 第一轮（整个词库）筛完才能开第二轮，
	// 之后每一轮也要筛完才能开下一轮。
	const btn = $('btn-round');
	const hint = $('round-hint');
	hint.hidden = true;
	btn.hidden = true;

	if (state.round) {
		const left = roundLeft(state.round);
		if (left > 0) {
			hint.hidden = false;
			hint.textContent =
				`第 ${state.round.n} 轮筛查进行中（还剩 ${left} 个词）—— ` +
				'到「筛查」页继续，或在那里结束本轮。';
		} else if (list.length) {
			btn.hidden = false;
			btn.textContent = `开始第 ${nextRoundNumber()} 轮筛查（${list.length} 个词）`;
		} else {
			hint.hidden = false;
			hint.textContent = '没有不认识的词了 🎉';
		}
	} else if (!words.length) {
		hint.hidden = false;
		hint.textContent = '先导入词表，才能开始轮次筛查。';
	} else if (!canStartNextRound(words, state.decisions, null)) {
		hint.hidden = false;
		hint.textContent =
			`第一轮还没筛完（还剩 ${undecidedCount(words, state.decisions).toLocaleString()} 个词没筛查）—— ` +
			'全部筛完后才能开始第二轮。';
	} else if (list.length) {
		btn.hidden = false;
		btn.textContent = `开始第 ${nextRoundNumber()} 轮筛查（${list.length} 个词）`;
	} else {
		hint.hidden = false;
		hint.textContent = '没有不认识的词了 🎉';
	}
}

function copyCollected() {
	const text = collected().map((w) => w.word).join('\n');
	navigator.clipboard.writeText(text).then(() => flash('btn-copy', '已复制'));
}

// ---------- exporting the collected list ----------

function todayStamp() {
	const d = new Date();
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
		d.getDate()
	).padStart(2, '0')}`;
}

function exportList() {
	const list = collected();
	if (!list.length) {
		alert('生词本还是空的 —— 先标几个「不认识」再导出。');
		return null;
	}
	return list;
}

// Some embedded browsers ignore a download triggered by a detached anchor, and a
// few block programmatic downloads outright. So: append the anchor to the page
// (that alone fixes most cases), then leave a real link the user can click, since
// a click on an actual anchor is the one thing every browser honours.
let lastBlobUrl = null;

function offerDownload(blob, filename, slotId) {
	lastBlobUrl && URL.revokeObjectURL(lastBlobUrl);
	const url = URL.createObjectURL(blob);
	lastBlobUrl = url;

	const a = document.createElement('a');
	a.href = url;
	a.download = filename;
	a.rel = 'noopener';
	document.body.appendChild(a);
	a.click();
	a.remove();

	// The fallback link has to live in the view the user is looking at, so the
	// caller says which slot to fill.
	const slot = $(slotId || 'save-slot');
	slot.hidden = false;
	slot.innerHTML =
		`<a href="${url}" download="${escapeHtml(filename)}">${escapeHtml(filename)}</a>` +
		` <span class="hint">${fmtSize(blob.size)} · 没有自动开始下载？点左边的文件名保存</span>`;
	slot.scrollIntoView({ block: 'nearest' });
}

// A real .docx (OOXML), so Word, WPS, LibreOffice, Google Docs and document
// previews all open it. Built by hand in logic.js — no library, no network.
function exportWord() {
	const list = exportList();
	if (!list) return;
	const stamp = todayStamp();
	const bytes = buildDocx(list);
	const blob = new Blob([bytes], {
		type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
	});
	offerDownload(blob, `单词本-${stamp}.docx`);
	toast(`Word 文件已生成（${list.length} 个词）`);
}

// ---------- PDF: the page is drawn to canvas, so Chinese uses the system font
// instead of an embedded one (which would cost megabytes), then each page's JPEG
// is wrapped in a PDF by buildPdf(). The text is an image: readable and
// printable, but not selectable — "打印" stays for that.

// Portrait A4, four pairs across: five needed more width than a portrait page has,
// which forced long words to break mid-word.
const PDF_W = 1240; // ~150 dpi A4 portrait
const PDF_H = 1754;
const PDF_MARGIN = 64;
const PDF_PAGE = [595.28, 841.89]; // points, A4 portrait
const PDF_FONT = '"Microsoft YaHei", "PingFang SC", "Hiragino Sans GB", sans-serif';
const PDF_LINE = 22;
const PDF_PAD = 6;
const PDF_SIZE = 16; // ~7.7pt — small, so four pairs fit with room to spare
const PDF_COLS = 4;

// Latin runs stay whole, CJK breaks anywhere, and closing punctuation never
// starts a line — it hangs at the end of the previous one instead. A single word
// wider than the cell is split by character so it can never run into its
// neighbour's meaning.
const NO_LINE_START = /^[，。、；：！？）》」』】%…]/;

function wrapLines(ctx, text, maxW) {
	const tokens = [];
	let buf = '';
	for (const ch of String(text)) {
		if (ch === ' ') {
			if (buf) tokens.push(buf);
			buf = '';
			tokens.push(' ');
		} else if (/[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(ch)) {
			if (buf) tokens.push(buf);
			buf = '';
			tokens.push(ch);
		} else buf += ch;
	}
	if (buf) tokens.push(buf);

	const lines = [];
	let line = '';
	for (const t of tokens) {
		const overflow = line && ctx.measureText(line + t).width > maxW;
		if (overflow && !NO_LINE_START.test(t)) {
			lines.push(line.replace(/\s+$/, ''));
			line = t === ' ' ? '' : t;
		} else line += t;
	}
	if (line.trim()) lines.push(line.replace(/\s+$/, ''));

	// safety net: hard-break anything still wider than the cell
	const out = [];
	for (const ln of lines) {
		if (ctx.measureText(ln).width <= maxW) {
			out.push(ln);
			continue;
		}
		let cur = '';
		for (const ch of ln) {
			if (cur && ctx.measureText(cur + ch).width > maxW) {
				out.push(cur);
				cur = ch;
			} else cur += ch;
		}
		if (cur) out.push(cur);
	}
	return out.length ? out : [''];
}

// Four word/meaning pairs per row. Within a pair the word sits in a fixed-width
// sub-column and the meaning in the next, so every word lines up vertically and
// every meaning does too — that is what keeps a dense sheet readable. No rules:
// the earlier grid lines made the page look like a form, so layout relies on
// fixed columns and whitespace only.
async function renderPdfPages(list) {
	const CW = PDF_W - PDF_MARGIN * 2;
	const pairW = CW / PDF_COLS;
	const wordW = Math.round(pairW * 0.52);
	const defW = Math.round(pairW) - wordW;
	const canvases = [];
	let canvas = null;
	let ctx = null;
	let y = 0;

	const newPage = () => {
		canvas = document.createElement('canvas');
		canvas.width = PDF_W;
		canvas.height = PDF_H;
		ctx = canvas.getContext('2d');
		ctx.fillStyle = '#fff';
		ctx.fillRect(0, 0, PDF_W, PDF_H);
		ctx.textBaseline = 'top';
		y = PDF_MARGIN;
	};

	newPage();
	for (let start = 0; start < list.length; start += PDF_COLS) {
		const slice = list.slice(start, start + PDF_COLS);
		let lines = 1;
		const cells = slice.map((w) => {
			ctx.font = `600 ${PDF_SIZE}px ${PDF_FONT}`;
			const wl = wrapLines(ctx, w.word, wordW - 10);
			ctx.font = `${PDF_SIZE}px ${PDF_FONT}`;
			const dl = wrapLines(ctx, w.def || '', defW - 10);
			lines = Math.max(lines, wl.length, dl.length);
			return { wl, dl };
		});
		const rowH = lines * PDF_LINE + PDF_PAD * 2;
		if (y + rowH > PDF_H - PDF_MARGIN) {
			canvases.push(canvas);
			newPage();
		}

		cells.forEach((c, i) => {
			const x = PDF_MARGIN + i * pairW;
			ctx.font = `600 ${PDF_SIZE}px ${PDF_FONT}`;
			ctx.fillStyle = '#111';
			c.wl.forEach((ln, k) => ctx.fillText(ln, x + 4, y + PDF_PAD + k * PDF_LINE));
			ctx.font = `${PDF_SIZE}px ${PDF_FONT}`;
			ctx.fillStyle = '#444';
			c.dl.forEach((ln, k) => ctx.fillText(ln, x + wordW + 4, y + PDF_PAD + k * PDF_LINE));
		});

		y += rowH;
	}
	canvases.push(canvas);

	const pages = [];
	for (const c of canvases) {
		const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.85));
		pages.push({
			jpeg: new Uint8Array(await blob.arrayBuffer()),
			width: c.width,
			height: c.height,
		});
	}
	return pages;
}

// A real .pdf file the browser downloads — no print dialog, no dependency.
async function exportPdf() {
	const list = exportList();
	if (!list) return;
	const stamp = todayStamp();
	toast('正在生成 PDF…');
	try {
		const pages = await renderPdfPages(list);
		const blob = new Blob([buildPdf(pages, PDF_PAGE)], { type: 'application/pdf' });
		offerDownload(blob, `单词本-${stamp}.pdf`);
		toast(`PDF 已生成（${pages.length} 页）· 没自动下载就点下方链接`);
	} catch (e) {
		alert('生成 PDF 失败：' + e.message);
	}
}

// Kept for selectable text: the browser's print dialog → "另存为 PDF".
function printList() {
	const list = exportList();
	if (!list) return;
	$('print-body').innerHTML = wordRowsHtml(list);
	window.print();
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
	// Progress is measured against the current pool. `ds.length` counts every
	// rating ever made, so after swapping word lists it exceeds the pool and the
	// percentage reads 300% — the two numbers answer different questions.
	let done = 0;
	let known = 0;
	let unknown = 0;
	let ignored = 0;
	let peeked = 0;
	for (const w of words) {
		const d = decisionOf(state.decisions, w.word);
		if (!d) continue;
		done++;
		if (d.s === 'known') known++;
		else if (d.s === 'unknown') unknown++;
		else if (d.s === 'ignored') ignored++;
		if (d.r) peeked++;
	}
	const gaps = collected().length; // every gap, including ones outside this pool
	const outside = ds.length - done; // ratings whose word is not in this pool
	const midnight = new Date();
	midnight.setHours(0, 0, 0, 0);
	const today = ds.filter((d) => d.t >= midnight.getTime()).length;

	$('progress').textContent = total
		? `已筛查 ${done.toLocaleString()} / ${total.toLocaleString()} · ` +
		  `生词 ${gaps.toLocaleString()} · 今日 ${today.toLocaleString()}`
		: '还没有词表 —— 导入一份就可以开始。';
	$('tab-collected').textContent = `生词本（${gaps}）`;

	$('pool-info').textContent = total
		? `${total.toLocaleString()} 个词` +
		  (pool && pool.name ? ` · 来自 ${pool.name}` : '') +
		  (words.some((w) => w.def) ? '' : ' · 无释义') +
		  (poolWhere === 'local' ? '' : ' · 未永久保存（关掉页面会丢失）')
		: '还没有导入词表。支持纯文本或 CSV/TSV，每行一个词。';

	const rows = [
		['词库', `${total.toLocaleString()} 个词`],
		['已筛查', `${done.toLocaleString()}${total ? `（${pct(done, total)}%）` : ''}`],
		['认识', known.toLocaleString()],
		['不认识', unknown.toLocaleString()],
		['跳过', ignored.toLocaleString()],
		['先看释义后作答', peeked.toLocaleString()],
	];
	if (outside > 0) {
		rows.push(['词库外的记录', `${outside.toLocaleString()}（换过词表后仍保留）`]);
	}
	if (state.round) {
		const screened = state.round.words.filter((w) => decisionOf(state.round.done, w)).length;
		rows.push([
			'当前轮次',
			`第 ${state.round.n} 轮（已重筛 ${screened} / ${state.round.words.length}）`,
		]);
	}

	$('stats').innerHTML = rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('');
	renderRounds();
}

function renderRounds() {
	const log = (state.roundLog || []).slice().reverse();
	$('rounds').innerHTML = log.length
		? '<tr><th>轮次</th><th>本轮词数</th><th>已重筛</th><th>仍不认识</th><th>时间</th></tr>' +
		  log
				.map(
					(e) =>
						`<tr><td>第 ${e.n} 轮</td><td>${e.total.toLocaleString()}</td>` +
						`<td>${e.screened.toLocaleString()}</td><td>${e.left.toLocaleString()}</td>` +
						`<td>${new Date(e.at).toLocaleString('zh-CN', { hour12: false })}</td></tr>`
				)
				.join('')
		: '<tr><td>还没有完成过一轮复查。</td></tr>';
}

function exportState() {
	const blob = new Blob([JSON.stringify(state)], { type: 'application/json' });
	// Revoking the object URL right after click() aborts the download in Firefox
	// and some Safari versions, so go through the shared helper instead.
	offerDownload(blob, `word-screener-backup-${todayStamp()}.json`, 'save-slot-data');
	toast(`备份已生成 · ${Object.keys(state.decisions).length.toLocaleString()} 条记录`);
}

function importState(file) {
	return readTextFile(file)
		.then((text) => {
			let raw;
			try {
				raw = JSON.parse(text.replace(/^\uFEFF/, ''));
			} catch (e) {
				alert('导入失败：这不是一个有效的 JSON 文件。');
				return;
			}
			const s = sanitizeState(raw);
			if (!s) {
				alert('导入失败：这份文件不像是本工具导出的备份（缺少可用的 decisions）。');
				return;
			}
			state = s;
			// Undo history belongs to the state that was just replaced.
			undoStack.length = 0;
			seenMeaning.clear();
			saveState();
			renderAll();
			nextWord();
			toast(`已导入备份 · ${Object.keys(s.decisions).length.toLocaleString()} 条记录`);
		})
		.catch(() => alert(`读取“${file.name}”失败 —— 文件可能已损坏或被其它程序占用。`));
}

function resetState() {
	if (!confirm('要清空全部答题进度吗？建议先导出备份！')) return;
	state = { decisions: {} };
	// Otherwise Z would bring back a rating that was just erased.
	undoStack.length = 0;
	seenMeaning.clear();
	saveState();
	renderAll();
	nextWord();
}

// ---------- rendering / navigation ----------

function renderCard() {
	const empty = words.length === 0;
	const done = !empty && !current;
	const round = state.round;

	$('round-banner').hidden = !round;
	if (round) {
		$('round-banner').textContent =
			`第 ${round.n} 轮 · 还剩 ${roundLeft(round)} / ${round.words.length} 个词`;
	}

	$('empty').hidden = !empty;
	$('word').hidden = empty;
	$('done-extra').hidden = !done;
	$('done-extra').innerHTML = '';

	if (!empty) {
		if (!done) {
			$('word').textContent = current.word;
		} else if (round) {
			const s = roundSummary(round.words, state.decisions);
			$('word').textContent = `第 ${round.n} 轮完成`;
			$('done-extra').innerHTML =
				`<p class="done-sub">本轮 ${round.words.length} 个词：${s.known} 个已认识，` +
				`${s.still} 个仍不认识。</p>` +
				(s.still
					? `<div class="done-actions">` +
					  `<button data-action="start-round">继续第 ${round.n + 1} 轮（${s.still} 个词）</button>` +
					  `<button data-action="end-round">到此为止</button></div>`
					: `<p class="done-sub">🎉 没有不认识的词了！</p>` +
					  `<div class="done-actions"><button data-action="end-round">结束筛查</button></div>`);
		} else {
			const gap = collected().length;
			$('word').textContent = '🎉 全部筛查完了！';
			$('done-extra').innerHTML = gap
				? `<p class="done-sub">生词本里有 ${gap} 个不认识的词 —— 可以只针对它们再筛一轮。</p>` +
				  `<div class="done-actions">` +
				  `<button data-action="start-round">开始第 ${nextRoundNumber()} 轮筛查（${gap} 个词）</button></div>`
				: `<p class="done-sub">没有不认识的词了。</p>`;
		}
	}
	$('definition').hidden = true;
	$('definition').innerHTML = '';
	$('controls').hidden = empty || done;
	$('secondary').hidden = empty || done;
	for (const b of ['btn-known', 'btn-unknown', 'btn-reveal', 'btn-ignore']) $(b).disabled = empty || done;
	$('btn-end-round').hidden = !round;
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
$('btn-word').addEventListener('click', exportWord);
$('btn-pdf').addEventListener('click', exportPdf);
$('btn-print').addEventListener('click', printList);
$('btn-transfer-all').addEventListener('click', markAllTransferred);
$('btn-round').addEventListener('click', startRound);
$('btn-end-round').addEventListener('click', endRound);
$('done-extra').addEventListener('click', (e) => {
	const b = e.target.closest('button[data-action]');
	if (!b) return;
	if (b.dataset.action === 'start-round') startRound();
	else if (b.dataset.action === 'end-round') endRound();
});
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
	// Holding a key repeats keydown; without this, leaning on J or N answers
	// dozens of words in a second and every one of them is already saved.
	if (e.repeat) return;
	const el = document.activeElement;
	if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;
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
