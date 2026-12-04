"""Builds words.csv: English lemmas with native-speaker prevalence (pknown)
and SUBTLEX-US Zipf frequency (zipf).

Single source, downloaded automatically on first run:
  English_Word_Prevalences.xlsx from https://osf.io/g4xrt/
  (Brysbaert, Mandera, McCormick, & Keuleers, 2019: "Word prevalence norms
  for 62,000 English lemmas", Behavior Research Methods 51, 467-479.)
  Licensed CC BY-NC-SA 4.0; the file already contains the SUBTLEX-US Zipf
  frequencies as FreqZipfUS, so no other dataset is needed.

Requires pandas + openpyxl. Usage: python3 build_dataset.py
"""

import os
import urllib.request

import pandas as pd

SOURCE = "English_Word_Prevalences.xlsx"
SOURCE_URL = "https://osf.io/download/nbu9e/"

if not os.path.exists(SOURCE):
    print(f"downloading {SOURCE} from {SOURCE_URL} ...")
    urllib.request.urlretrieve(SOURCE_URL, SOURCE)

df = pd.read_excel(SOURCE, sheet_name="Prevalence")
df["word"] = df["Word"].astype(str).str.lower()
# the source lists TRUE/true and FALSE/false as separate items; after
# lowercasing keep the variant with the larger sample
df = df.sort_values("Nobs", ascending=False).drop_duplicates("word")
df = df.sort_values("FreqZipfUS", ascending=False)

out = pd.DataFrame(
    {
        "word": df["word"],
        "pknown": df["Pknown"].round(4),
        "zipf": df["FreqZipfUS"].round(3),
    }
)
out.to_csv("words.csv", index=False)
print(f"{len(out)} rows written to words.csv")
