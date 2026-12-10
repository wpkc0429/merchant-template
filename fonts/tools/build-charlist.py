#!/usr/bin/env python3
"""Regenerates fonts/tools/heading-chars.txt (the hanzi of the heading packs). Maintainer tool, optional.

  python -I fonts/tools/build-charlist.py --unihan <Unihan.zip from unicode.org> --count 2100 --out fonts/tools/heading-chars.txt

Rule (deterministic). Candidates: the 5,401 "frequently used" hanzi of Big5 level 1 (decoded with Python's own big5
codec) whose own code or simplified variant is in level I (index 1..3500) of the Unihan kTGH property (2013 General
Standard Chinese Characters table, the 3,500 most common characters; the index itself is NOT a frequency order).
Ranking: the count of Unihan kHanyuPinlu (a usage frequency, summed over the character and its simplified variants),
highest first; ties and unlisted characters keep Big5 order. EXTRA characters (Taiwan place names that these
mainland-based sources under-rank) are always kept. The first --count characters are kept. The 512 KiB limit per
pack file does not fit all 4,808 / 5,401 characters.
"""
import argparse, re, zipfile

EXTRA = "灣臺惠贈線咖啡糕"  # Taiwan place names and a few shop words that the frequency sources under-rank
# Taiwan must-have shop and address words (added in template v0.14.3, appended AFTER the --count cut so they never push
# a ranked character out): 餐 址 週 閱 薦 賀 玫 瑰 蘭 烘 焙 冊
EXTRA_TW = "\u9910\u5740\u9031\u95b1\u85a6\u8cc0\u73ab\u7470\u862d\u70d8\u7119\u518a"

ap = argparse.ArgumentParser()
ap.add_argument("--unihan", required=True)
ap.add_argument("--count", type=int, required=True)
ap.add_argument("--out", required=True)
a = ap.parse_args()

big5 = []
for hi in range(0xA4, 0xC7):
    for lo in list(range(0x40, 0x7F)) + list(range(0xA1, 0xFF)):
        if hi == 0xC6 and lo > 0x7E:
            continue
        try:
            big5.append(ord(bytes([hi, lo]).decode("big5")))
        except UnicodeDecodeError:
            pass
assert len(big5) == 5401

tgh, sv, pl = {}, {}, {}
z = zipfile.ZipFile(a.unihan)
for n in z.namelist():
    for line in z.read(n).decode("utf-8").splitlines():
        p = line.split("\t")
        if len(p) != 3:
            continue
        c = int(p[0][2:], 16)
        if p[1] == "kTGH":
            tgh[c] = int(p[2].split(":")[1])
        elif p[1] == "kSimplifiedVariant":
            sv[c] = [int(x[2:], 16) for x in p[2].split()]
        elif p[1] == "kHanyuPinlu":
            pl[c] = sum(int(x) for x in re.findall(r"\((\d+)\)", p[2]))

def forms(c):
    return [c] + sv.get(c, [])

cand = [c for c in big5 if any(tgh.get(x, 10**6) <= 3500 for x in forms(c))]
def score(c):
    return sum(pl.get(x, 0) for x in forms(c))
order = sorted(cand, key=lambda c: -score(c))  # stable sort: ties keep Big5 order
keep = list(dict.fromkeys([ord(e) for e in EXTRA] + order))[: a.count]
keep += [c for c in map(ord, EXTRA_TW) if c not in keep]
with open(a.out, "w", encoding="utf-8", newline="\n") as f:
    f.write("".join(map(chr, sorted(keep))) + "\n")
print(len(cand), "candidates;", len(keep), "kept; lowest kept score", score(keep[-1]))
