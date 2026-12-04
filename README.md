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

### Importing a word list

Open the page, then either click **Import word list** or drop a file anywhere on
it. The list is stored in your browser and survives a reload. You can swap it at
any time from the **Data** tab; progress you already made is kept and reapplied
to any words that appear in the new list as well.

Supported input — UTF-8, one entry per line; blank lines and lines starting with
`#` are ignored:

| Input | Meaning |
| --- | --- |
| `abandon` | just the word |
| `abandon,2.3` or `abandon 2.3` | word + [Zipf](#draw-order) frequency |
| `abandon,0.95,2.3` | word, prevalence, Zipf (the layout of the original `words.csv`) |
| `word,zipf,meaning` | any column order, provided the first line names the columns |

Comma, semicolon and tab are all detected. A trailing number is only read as a
frequency when it looks like a Zipf score (1–8), so a column of prevalence
values or raw counts is not mistaken for one. Duplicate words are dropped
(case-insensitively, first spelling wins), and lines that clearly aren't words —
pasted sentences, stray numbers — are skipped and counted in the import summary.

Words without frequency data are all treated as Zipf 4, which makes the draw
order random rather than frequency-aware. The Data tab says so when that is the
case.

### Data storage

Both your ratings and the imported word list are stored in your browser's local
storage on your device. You can export and import your progress, which is needed
when you switch devices and is highly recommended as a backup. The word list
itself is not part of that backup — keep the original file around.

## Technical details

You can stop reading here if you are not interested in the technical details.

### Draw order

Words are drawn randomly and without replacement, with probability proportional
to `frequency^1.25 × P(unknown)`. Without the exponent this is the expected
value of showing a word: how often you will encounter it in real life, times how
likely it is to be a gap in your vocabulary. The exponent adds a deliberate
extra bias toward frequent words: it finds the most valuable (high-frequency)
gaps noticeably sooner, at the cost of somewhat fewer total finds per session.

`P(unknown)` is estimated from your own ratings. The pool is split into eight
frequency bands (half-Zipf steps, from < 2.0 to >= 5.0), and for each band the
tool tracks the share of screened words you marked "Don't know". The estimate is
smoothed with a prior worth 20 ratings per band that assumes a typical
intermediate learner (almost everything above Zipf 4.5 known, almost everything
below Zipf 2.5 unknown), so the draw behaves sensibly before it knows anything
about you. After ~20 ratings in a band, your data dominates. Ignored words are
excluded, and "revealed the meaning, then rated Know" counts as known.

The result is self-calibrating: a beginner keeps seeing frequent words, because
those are their most valuable gaps, while an advanced user's ratings quickly
push the frequent bands' estimates toward zero and the draws migrate into the
mid- and low-frequency zones where their gaps actually live. No band is ever
abandoned entirely: the estimates stay above zero.

The per-band statistics driving the draw are shown on the Data tab. If the
imported list carries no frequencies at all, every word lands in one band with
the same weight, so the draw degrades gracefully to uniform random order.

Zipf is a log scale: `zipf = log10(occurrences per billion words)`, so Zipf 4
means roughly 10 occurrences per million words (everyday vocabulary) and Zipf 2
means 0.1 per million (rare).

### Meaning lookup

"Show meaning" fetches English definitions from the free
[dictionaryapi.dev](https://dictionaryapi.dev). If the lookup fails or the word
is missing there, the panel still offers dict.cc and Wiktionary links. Words
whose meaning was revealed before deciding are flagged in the stored rating. Do
with that information whatever you want.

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
  "entries": [{ "word": "apron", "zipf": 2.1 }, { "word": "arbour", "zipf": null }]
}
```

`zipf: null` means the word had no frequency data and falls back to Zipf 4.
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

`src/logic.js` holds the pure parts (list parsing, band estimation, weighted
draw) and is shared by the page and the test suite. `src/app.js` is the UI.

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
