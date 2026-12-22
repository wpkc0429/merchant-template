#!/usr/bin/env python3
"""Repeatable subsetting of the curated heading font packs (human maintainer tool).

Usage (the sources are untrusted downloads: keep them in their own directories, run with -I):
  python -I fonts/tools/subset-fonts.py --noto <NotoSerifTC[wght].ttf> --huninn <jf-openhuninn-2.1.ttf> --out <empty dir>
  python -I fonts/tools/subset-fonts.py --sans <NotoSansTC[wght].ttf> --mono <JetBrainsMono[wght].ttf> --out <empty dir>
  python -I fonts/tools/subset-fonts.py --goround <ChironGoRoundTC[wght].ttf> --hei <ChironHeiHK[wght].ttf> --out <empty dir>
  python -I fonts/tools/subset-fonts.py --sung <ChironSungHK[wght].ttf> --kai <LXGWWenKaiTC-Bold.ttf> --out <empty dir>
  (each source is optional; only the packs whose source is given are built)
Needs: pip install fonttools brotli   (not a dependency of the template; only this tool uses it)

Character set: hanzi from heading-chars.txt (see build-charlist.py for how it is derived), plus the per-pack extras of
pack-extra-chars.json, plus ASCII, Latin-1,
general and CJK punctuation, full-width forms and Bopomofo.
Subsets are modified versions under OFL 1.1: the internal font names are replaced (Reserved Font Names, see README)
while the copyright / licence / designer name records are kept.
"""
import argparse, hashlib, io, json, os, sys
from fontTools.ttLib import TTFont
from fontTools.ttLib.scaleUpem import scale_upem
from fontTools.varLib import instancer
from fontTools import subset

def charset(pack=None):
    here = os.path.dirname(os.path.abspath(__file__))
    own = os.path.join(here, "heading-chars-kai.txt")  # the brush outlines are heavy: a shorter list keeps this pack under the guard
    hanzi = open(own if pack == "kai-tc-700" else os.path.join(here, "heading-chars.txt"), encoding="utf-8").read().strip()
    cs = set(map(ord, hanzi))
    cs |= set(range(0x20, 0x7F)) | set(range(0xA0, 0x100))
    cs |= {0x2013, 0x2014, 0x2027, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2026, 0x2030, 0x2032, 0x2033, 0x20AC, 0x2103}
    cs |= set(range(0x3000, 0x3040))   # CJK symbols and punctuation (includes the zh-TW corner brackets)
    cs |= set(range(0xFF01, 0xFF5F))   # full-width forms
    cs |= set(range(0x3105, 0x312A)) | {0x02C7, 0x02C9, 0x02CA, 0x02CB, 0x02D9}   # Bopomofo and tone marks
    if pack:   # per-pack extras (subset version h3), see pack-extra-chars.json
        extra = json.load(open(os.path.join(here, "pack-extra-chars.json"), encoding="utf-8"))["packs"].get(pack, "")
        cs |= set(map(ord, extra))
    return sorted(cs)

def rename(font, family, style, ps):
    name = font["name"]
    keep = {0, 5, 7, 8, 9, 10, 11, 12, 13, 14, 15}  # copyright, version, trademark, designer, licence records stay
    name.names = [r for r in name.names if r.nameID in keep]
    full = f"{family} {style}".strip()
    for pid, eid, lid in ((3, 1, 0x409), (1, 0, 0)):
        name.setName(family, 1, pid, eid, lid); name.setName(style, 2, pid, eid, lid)
        name.setName(f"{ps};subset", 3, pid, eid, lid); name.setName(full, 4, pid, eid, lid); name.setName(ps, 6, pid, eid, lid)

def make(src, out, family, style, ps, weight=None, pack=None, features=("*",), upem=None):
    f = TTFont(src)
    if "fvar" in f:
        f = instancer.instantiateVariableFont(f, {"wght": weight}, inplace=False)
        f["OS/2"].usWeightClass = weight
    opt = subset.Options()
    opt.layout_features = list(features); opt.flavor = "woff2"; opt.hinting = False
    opt.notdef_outline = True; opt.name_IDs = ["*"]; opt.name_legacy = True; opt.name_languages = ["*"]
    opt.drop_tables += ["DSIG", "STAT"]  # STAT: the static instance needs none, and its name ids (257/272/276) are not in the kept name table
    s = subset.Subsetter(opt); s.populate(unicodes=charset(pack)); s.subset(f)
    if upem:  # coarser grid (1000 to 500 units: 0.1 px at 60 px): the rounded outlines have many points and must fit the 512 KiB guard
        scale_upem(f, upem)
    rename(f, family, style, ps)
    f.flavor = "woff2"; f.save(out)
    b = open(out, "rb").read()
    print(f"{out}\t{len(b)}\t{hashlib.sha256(b).hexdigest()}")

if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--noto"); ap.add_argument("--huninn"); ap.add_argument("--sans"); ap.add_argument("--mono"); ap.add_argument("--goround"); ap.add_argument("--hei"); ap.add_argument("--sung"); ap.add_argument("--kai"); ap.add_argument("--out", required=True)
    a = ap.parse_args(); os.makedirs(a.out, exist_ok=True)
    if not (a.noto or a.huninn or a.sans or a.mono or a.goround or a.hei or a.sung or a.kai): ap.error("give at least one source font")
    if a.noto:
        make(a.noto, os.path.join(a.out, "heading-serif-500.woff2"), "Heading Serif", "Medium", "HeadingSerif-Medium", 500, "serif-tc-500")
        make(a.noto, os.path.join(a.out, "heading-serif-700.woff2"), "Heading Serif", "Bold", "HeadingSerif-Bold", 700, "serif-tc-700")
    if a.huninn:
        make(a.huninn, os.path.join(a.out, "heading-round-400.woff2"), "Heading Round", "Regular", "HeadingRound-Regular", None, "round-tc")
    if a.sans:  # heavy display sans: Noto Sans TC instanced at wght 900 (renamed: the OFL header reserves "Source")
        make(a.sans, os.path.join(a.out, "heading-sans-900.woff2"), "Heading Sans Black", "Black", "HeadingSansBlack-Black", 900, "sans-tc-900")
    if a.mono:  # monospace figures for codes, amounts and tables: JetBrains Mono at wght 500 (Latin only; hanzi fall back)
        make(a.mono, os.path.join(a.out, "heading-mono-500.woff2"), "Heading Mono", "Medium", "HeadingMono-Medium", 500)
    TEXT_FEATURES = ("kern", "liga", "ccmp", "locl", "mark", "mkmk")  # horizontal headings only: no vertical, historical or stylistic alternates
    if a.goround:  # rounded sans at a medium weight: Chiron GoRound TC at wght 500
        make(a.goround, os.path.join(a.out, "heading-goround-500.woff2"), "Heading GoRound", "Medium", "HeadingGoRound-Medium", 500, "goround-tc-500", TEXT_FEATURES, 500)
    if a.hei:  # plain sans at a semibold weight: Chiron Hei HK at wght 600
        make(a.hei, os.path.join(a.out, "heading-hei-600.woff2"), "Heading Hei", "SemiBold", "HeadingHei-SemiBold", 600, "hei-hk-600", TEXT_FEATURES)
    if a.sung:  # serif at a semibold weight: Chiron Sung HK at wght 600
        make(a.sung, os.path.join(a.out, "heading-sung-600.woff2"), "Heading Sung", "SemiBold", "HeadingSung-SemiBold", 600, "sung-hk-600", TEXT_FEATURES, 500)
    if a.kai:  # handwritten regular script, bold: LXGW WenKai TC Bold
        make(a.kai, os.path.join(a.out, "heading-kai-700.woff2"), "Heading Kai", "Bold", "HeadingKai-Bold", None, "kai-tc-700", TEXT_FEATURES, 500)
