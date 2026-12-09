# Word Screener

A simple web-app to find words missing in your English vocabulary. It's intended
for users who are non-native English speakers but already have a good
understanding of the language.

**This fork no longer ships a word pool.** The app starts empty and you import
your own word list — see [Importing a word list](#importing-a-word-list).

## Intro

### How it works

The website shows you one word at a time and asks you to rate it as either
"Don't know" or "Know". Whenever a word is marked as "Don't know", it is
collected into a list of unknown words.

What you do with this list is up to you. The intended use-case (how I do it) is
transferring these words into a flashcard app (e.g., Anki). The website allows
you to mark words in the unknown list as "transferred", which will remove them
from the list of unknown words.

### Rounds: screening your gaps again

Words you rate "Don't know" collect in the 生词本, and from there they can be
screened again: **开始第 2 轮筛查** draws only the words you missed. Every round
works on what is still unknown — words you now rate "Know" leave the list, so
round after round the list shrinks until there is nothing left you don't know.

Rounds are strictly sequential: the whole pool has to be screened once before
round 2 can start, and each round has to be finished before the next one opens.
Until then the 生词本 says what is still missing instead of offering a button.

- Within a round, 「跳过」 keeps the word for the next round instead of resolving it.
- Progress mid-round survives a reload; a round can also be ended early with 「结束本轮」
  — its unrated words simply carry into the next round.
- Importing a different word list closes the running round (it is recorded on the
  Data tab): its words belong to the previous list and could never be drawn again.
- Each finished round is logged on the Data tab (轮次记录): words screened, and how
  many are still unknown.
- Rounds live in the same local storage as everything else and are part of the
  exported backup.

### Importing a word list

Open the page, then either click **Import word list** or drop a file anywhere on
it. The list is stored in your browser and survives a reload. You can swap it at
any time from the **Data** tab; progress you already made is kept and reapplied
to any words that appear in the new list as well.

Supported input — UTF-8, one entry per line; blank lines and lines starting with
`#` are ignored. A file saved by Excel as GB18030/GBK (the Windows default) is
detected and decoded too, instead of arriving as replacement characters:

| Input | Meaning |
| --- | --- |
| `abandon` | just the word |
| `abandon,放弃；抛弃` | word + meaning |
| `word,meaning` | any column order, provided the first line names the columns |
| `abandon,2.3` | still accepted — the number is ignored |

Comma, semicolon and tab are all detected. Extra columns are dropped, so a list
carrying frequencies, prevalence or raw counts imports fine and only the word and
its meaning are kept. Lines that clearly aren't words — pasted sentences, stray
numbers — are skipped and counted in the import summary.

A word listed more than once is folded into a single entry: the first spelling
wins and the later meanings are appended, because lists built from exam
vocabularies typically repeat a word once per part of speech or sense
(`bump v. 颠簸` / `bump v. 撞上`). A repeated part-of-speech tag is written once
and senses already present are not repeated, so the result reads
`v. 颠簸；撞上` rather than three near-identical lines.

The meaning column is optional but easy to add: name it `meaning`, `definition`,
`释义`, `词义`, `中文` or similar. Without a header the parser guesses — it skips
the word cell and anything numeric, then prefers the longest remaining cell and
any cell containing Chinese over a Latin one, so a part-of-speech column like
`n.` doesn't get picked instead of the translation. Space-separated lists work
too: in `abandon 放弃` and `give up 放弃` the shift into Chinese marks where the
translation starts, while `ice cream` stays a single entry.

### Exporting the collected words

The Collected tab exports the unknown words three ways. All of them show only the
word and its meaning — no title, no date, no numbering, no header row — laid out
as **four pairs per row** on portrait A4, in small type, because the export is
meant to be read or printed rather than filed. Every word keeps its own meaning
in the same cell, so nothing can drift out of alignment; rows are padded to four
pairs so the grid stays rectangular.

| Button | What you get |
| --- | --- |
| 导出 Word | a real `.docx` (OOXML), opened and edited natively by Word, WPS, LibreOffice, Google Docs — and by document previewers |
| 导出 PDF | a real `.pdf` file, downloaded directly — no print dialog |
| 打印 | the browser's print dialog → "Save as PDF" / 「另存为 PDF」, for text you can select and copy |

All three are dependency-free. The Word export builds a genuine OOXML package in
`logic.js` — a ZIP of three XML parts written by hand — so the page still needs no
library and no network. (An earlier version wrote an HTML file named `.doc`: Word
sniffs that, but previews, Google Docs and Pages show it as garbage.)

The PDF export draws each page to a canvas, so Chinese uses the system font
instead of an embedded one (embedding a CJK font would cost megabytes), and wraps
the resulting JPEGs in a minimal PDF assembled by `buildPdf()` — xref offsets and
all. The trade-off: the text is an image, readable and printable but not
selectable, which is what the 打印 button is for. Line breaking keeps Latin runs
whole and never lets closing punctuation start a line.

### Data storage

Both your ratings and the imported word list are stored in your browser's local
storage on your device. You can export and import your progress, which is needed
when you switch devices and is highly recommended as a backup. The word list
itself is not part of that backup — keep the original file around.

If the browser refuses to store the list — storage blocked (private mode, a
sandboxed preview) or genuinely full — the import no longer fails. The list is
kept in `sessionStorage` and then in memory only, the app says which one is in
effect, and the Data tab shows 「未永久保存」. Screening works either way; you just
have to re-import after closing the tab.

## Technical details

You can stop reading here if you are not interested in the technical details.

### Draw order

Words are drawn uniformly at random, without replacement: each time you rate a
word it is removed from the running, and the next one is picked with equal
probability from whatever is left. Nothing else influences the order — not how
often the word occurs in real text, not what you have answered so far.

This is deliberate. The point of the tool is a complete inventory of your gaps,
so every word has to get the same chance of showing up; weighting the draw would
bias that inventory toward one slice of the vocabulary. Words marked "Skip" are
removed from the running too, so they will not come back.

The consequence is that a large list takes a long time to screen, and rare words
show up as often as common ones. If that is not what you want, keep the list
small.

### Meanings

"Show meaning" shows the meaning from the imported word list — the app makes no
network requests at all, so it works offline and what you see is exactly what
your list says. If the list has no meaning column, the panel says so instead of
leaving you with a blank card. Words whose meaning was revealed before deciding
are flagged in the stored rating; the Collected tab shows the meaning next to
each word and marks those too. Do with that information whatever you want.

### Storage format

Ratings live under the localStorage key `word-screener-v1` as a single JSON
object:

```json
{
  "decisions": {
    "apron": { "s": "unknown", "t": 1783876909129, "r": 1 },
    "moisture": { "s": "known", "t": 1783876912456 },
    "aardvark": { "s": "unknown", "t": 1783876915789, "tr": 1 }
  }
}
```

`s` is the rating (`known` / `unknown` / `ignored`), `t` the timestamp, `r`
marks that the meaning was revealed before deciding, and `tr` marks an unknown
word as transferred. The export/import feature on the Data tab reads and writes
exactly this object.

The imported pool lives under `word-screener-pool-v1`:

```json
{
  "name": "my-words.csv",
  "at": 1783876909129,
  "entries": [
    { "word": "apron", "def": "围裙" },
    { "word": "arbour" }
  ]
}
```

`def` is omitted when the list supplied no meaning. Meanings are the bulk of the
stored JSON: if a large list would blow the localStorage quota, the import keeps
the words and drops the meanings (with a warning) rather than failing outright.
Pools saved by an older build may still carry `zipf` fields; they are ignored.
Ratings for words that are no longer in the pool are kept: they still show up in
the Collected tab, and reappear in screening if you import that word again.

## Development

Everything is plain HTML/JS with no dependencies; `index.html` is generated from
`template.html` and the scripts in `src/`:

```sh
node build.js # template.html + src/*.js -> index.html
node test.js  # unit tests for parsing and the draw logic
```

Edit `src/` and `template.html`, never `index.html` — the build overwrites it.

`src/logic.js` holds the pure parts (list parsing, uniform draw) and is shared by
the page and the test suite. `src/app.js` is the UI.

## License

- **Code**: [MIT](LICENSE).
- **Data**: this fork bundles no word data. If you import a list derived from
  the [word prevalence norms][word-prevalence-norms] by Brysbaert, Mandera,
  McCormick & Keuleers (2019) — the dataset the upstream project used, available
  at [osf.io/g4xrt][osf] — note that it is licensed
  [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/):
  attribution required, **no commercial use**, share-alike. That restriction
  applies to the data you import, not to the code in this repository.

[word-prevalence-norms]: https://doi.org/10.3758/s13428-018-1077-9
[osf]: https://osf.io/g4xrt/
