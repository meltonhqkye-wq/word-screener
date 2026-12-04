# Word Screener

![Landing page](.github/screenshot.png)

<https://bastian.github.io/Word-Screener>

A simple web-app to find words missing in your English vocabulary. It's intended
for users who are non-native English speakers but already have a good
understanding of the language.

## Intro

### How it works

The website shows you one word at a time and asks you to rate it as either
"Don't know" or "Know". Whenever a word is marked as "Don't know", it is
collected into a list of unknown words.

What you do with this list is up to you. The intended use-case (how I do it) is
transferring these words into a flashcard app (e.g., Anki). The website allows
you to mark words in the unknown list as "transferred", which will remove them
from the list of unknown words.

### What words are included?

The pool contains words that at least 90% of native speakers know, which comes
out to 31,011 lemmas (words).

Words are shown in a random order that favors frequent words and adapts to your
level: the more words you rate, the more the selection focuses on the frequency
range where your gaps are.

For those who are interested in more details, the process of how the word pool
is built and in which order words are shown is described at the end of this
README.

### Data storage

Your ratings are stored in your browser's local storage on your device. You can
export (download) and import your progress, which is needed when you switch
devices and is highly recommended as a backup.

For your convenience, the website is hosted at
<https://bastian.github.io/Word-Screener>, but you can also just download the
self-contained `index.html` file and open it locally in your browser.

## Technical details

You can stop reading here if you are not interested in the technical details.

### Data source

The word pool is built from the [word prevalence norms for 62,000 English
lemmas][word-prevalence-norms] by Brysbaert, Mandera, McCormick & Keuleers
(2019). In a crowdsourced study with over 220,000 participants, they measured
**word prevalence** for ~62,000 English lemmas: the share of native speakers who
know a word (`pknown`). The published dataset also includes each word's **Zipf
frequency** from the SUBTLEX-US subtitle corpus:
`zipf = log10(occurrences per billion words)`, so Zipf 4 means roughly 10
occurrences per million words (everyday vocabulary) and Zipf 2 means 0.1 per
million (rare).

`build_dataset.py` downloads the dataset from
[osf.io/g4xrt](https://osf.io/g4xrt/), lowercases the lemmas (deduplicating case
variants like _TRUE_/_true_), keeps the word/pknown/zipf columns, and writes the
full 61,853-lemma list to `words.csv` (including words below the prevalence
cutoff).

`build.js` then embeds only words with `pknown >= 0.90` into `index.html`, minus
a small curated exclusion list ([`excluded-words.txt`](excluded-words.txt):
tokenization artifacts, misspellings, person names, non-genericized brands). The
result is a single self-contained HTML file that works offline.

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

The per-band statistics driving the draw are shown on the Data tab.

### Meaning lookup

"Show meaning" fetches English definitions from the free
[dictionaryapi.dev](https://dictionaryapi.dev). If the lookup fails or the word
is missing there, the panel still offers dict.cc and Wiktionary links. Words
whose meaning was revealed before deciding are flagged in the stored rating. Do
with that information whatever you want.

### Storage format

All progress lives under the localStorage key `word-screener-v1` as a single
JSON object:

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

## Development

Everything is plain HTML/JS with no dependencies; `index.html` is generated from
`template.html`, the scripts in `src/`, and `words.csv`:

```sh
node build.js # words.csv + template.html + src/*.js -> index.html
node test.js  # unit tests for the draw logic
```

To regenerate `words.csv` from the original dataset:

```sh
python3 build_dataset.py # needs Python with pandas + openpyxl
```

Adjust `PKNOWN_MIN` in `build.js` if you want a stricter or looser pool.

## License

- **Code**: [MIT](LICENSE).
- **Data** (`words.csv` and the dataset embedded in `index.html`): adapted from
  [Word prevalence norms for 62,000 English lemmas][word-prevalence-norms] by
  Marc Brysbaert, Paweł Mandera, Samantha F. McCormick & Emmanuel Keuleers,
  retrieved from [osf.io/g4xrt](https://osf.io/g4xrt/), licensed
  [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/).
  Changes: lowercased and case-deduplicated, reduced to the word/Pknown/Zipf
  columns, sorted by frequency; the copy embedded in `index.html` is
  additionally filtered to Pknown ≥ 0.90. The adapted data is likewise CC
  BY-NC-SA 4.0.

[word-prevalence-norms]: https://doi.org/10.3758/s13428-018-1077-9
