# fonts/: the curated heading-font allow-list

Locked core (a human maintains it; an AI session or the AI edit service never edits anything in this directory).

`fonts/packs.json` is the ONLY list of font files a shop may use. The brand base `DESIGN.md` (`fonts.heading`) can only name an `id` from this list, or `"system"`. Body text is always the system font. Nothing here is fetched, generated or referenced from another origin: the CSP allows only the shop's own `assets/` files, and a patch cannot carry a binary file, so only a human can put a woff2 in place.

The template ships nine subset packs (below) but selects none: every shop uses system fonts (`fonts.heading: "system"`) until a human chooses a pack id in `DESIGN.md` and writes its `@font-face` (steps in "Adding a pack").

## Schema (`fonts/packs.json`, checked by `node scripts/check-design-md.mjs`)

```json
{
  "version": 1,
  "packs": [
    {
      "id": "serif-tc",
      "family": "Heading Serif",
      "role": "heading",
      "subsetVersion": "h1",
      "license": { "id": "OFL-1.1", "file": "fonts/licenses/<full licence text file>" },
      "files": {
        "storefront": "public/assets/fonts/<name>.woff2",
        "admin": "admin/design/assets/fonts/<name>.woff2"
      },
      "bytes": 123456,
      "sha256": "<64 lowercase hex of the woff2>"
    }
  ]
}
```

- `id`: `[a-z][a-z0-9-]{1,31}`, not `system`. `family`: a plain ASCII alias used as the CSS family name (not the upstream name).
- `role` is always `heading`: only headings may use a font file, and only a SUBSET of the glyphs (the heading characters), never a full CJK font.
- `license.id` is one of `OFL-1.1`, `Apache-2.0`, `CC0-1.0`; the full licence text must be committed under `fonts/licenses/`.
- The two `files` are identical copies (each site can read only its own paths under the strict CSP), at most 512 KiB each (the admin single-file limit). `bytes` and `sha256` are the measured values; the guard fails when an installed file differs.
- At most 8 packs.

## Adding a pack (human only)

1. Subset the upstream font to the heading characters, to woff2 (for example `pyftsubset <font> --text-file=<chars.txt> --flavor=woff2 --layout-features='*' --output-file=<name>.woff2`). Check the size (512 KiB or less) and the licence.
2. Copy the licence text to `fonts/licenses/`, the woff2 to both paths above, and add the entry (with `bytes` and `sha256`).
3. Write the `@font-face` once per site, in `public/styles.css` and in `admin/design/theme.css` (or `tokens.css`), exactly in this form (relative to the stylesheet):

   ```css
   @font-face { font-family: "Heading Serif"; src: url("assets/fonts/<name>.woff2") format("woff2"); font-display: swap; }
   ```

   The guard rejects any `@font-face` whose family is not in the list, whose `src` is not exactly that one file for that site, that uses `local()` or a remote URL, or that lacks `font-display: swap` or `optional`.
4. A shop chooses it by setting `fonts.heading` to the id in `DESIGN.md` and `--f-display` to `"<family>", <system stack>` in BOTH `public/styles.css` and `admin/design/tokens.css` (the guard checks both; the exact stack is in the error message). Characters outside the subset fall back to the system font.

`sync-core` copies `README.md`, `packs.json` and `licenses/` to every shop (`fonts/tools/` is a template-only path in `templateOnlyPaths`: not synced, not copied by `new-merchant`), but the woff2 files live under the design paths (`public/assets/`, `admin/design/assets/`), which a sync never overwrites: a pack added after a shop was created needs the files copied by a human.

## Shipped packs (subset version h4 for `sans-tc-900`, h3 for the other CJK packs, h2 for mono-500, all woff2 subsets, all SIL OFL 1.1)

| id | family alias (CSS) | upstream | weight | bytes (each copy) | sha256 |
| --- | --- | --- | --- | --- | --- |
| `serif-tc-500` | `Heading Serif` | Noto Serif TC 2.003 (variable font instanced at wght 500) | 500 | 513,640 | `68188573d25803cc87c688553f56c6ff51fe4444ba57522b1d79b88f6fed2c40` |
| `serif-tc-700` | `Heading Serif Bold` | Noto Serif TC 2.003 (instanced at wght 700) | 700 | 523,584 | `1e067cc7c55bd5de1f1d639fdd27c66f6da70fdafa65de0f6fd08cf2473b0175` |
| `round-tc` | `Heading Round` | jf open-huninn 2.1 | 400 (single weight) | 469,080 | `e2a5cc2580b2d7b0e93db507c7c996ebe8f271bf919bfce8fe831b6490b69996` |
| `sans-tc-900` | `Heading Sans Black` | Noto Sans TC 2.004 (variable font instanced at wght 900) | 900 | 379,096 | `f83ce5066e82562202004fe00978c192cfe27f70f2849e453dafaf57062fac7c` |
| `mono-500` | `Heading Mono` | JetBrains Mono 2.211 (instanced at wght 500), Latin and punctuation only | 500 | 20,736 | `a8ab061e9b4c5e414c8ca534a3350ab830a2515cb14b3bc07cf8f3074f9a3988` |
| `goround-tc-500` | `Heading GoRound` | Chiron GoRound TC (variable font instanced at wght 500, outlines on a 500-unit grid) | 500 | 513,144 | `ffd0c1a080a20bdd37b5fff8400f8a7ae6982ec4348e51d061dd442d4cd81d5b` |
| `hei-hk-600` | `Heading Hei` | Chiron Hei HK (instanced at wght 600; Hong Kong glyph forms) | 600 | 454,008 | `7c5d434828467c82efc95cd5c3cd81b0bde5d1b9df9a734171e9443fd914f6b3` |
| `sung-hk-600` | `Heading Sung` | Chiron Sung HK (instanced at wght 600, outlines on a 500-unit grid; Hong Kong glyph forms) | 600 | 504,152 | `1ae579351c4161e76a62d12243cffe3a99a123d8b2f2a584b7fec89a1f996323` |
| `kai-tc-700` | `Heading Kai` | LXGW WenKai TC Bold (outlines on a 500-unit grid; its own shorter character list) | 700 | 521,344 | `0225eece3119d772eebcdd4ef03311907118ce208066873a2b5565b86230fad0` |

Each woff2 exists twice (`public/assets/fonts/` and `admin/design/assets/fonts/`), so the repo carries 2 x 3,898,784 = 7,797,568 bytes of fonts. Against the 524,288-byte guard the files use 98.0% (`serif-tc-500`), 99.9% (`serif-tc-700`), 89.5% (`round-tc`), 72.3% (`sans-tc-900`) 4.0% (`mono-500`), 97.9% (`goround-tc-500`) 86.6% (`hei-hk-600`), 96.2% (`sung-hk-600`) and 99.4% (`kai-tc-700`): only 704 bytes are left on the bold serif (and about 10 KiB on the medium serif), so adding characters to those two means dropping others. Headings only; body text is the system font.

Original (NOT committed) sizes: `NotoSerifTC[wght].ttf` 16,851,596 bytes; `jf-openhuninn-2.1.ttf` 4,911,464 bytes; `NotoSansTC[wght].ttf` 11,941,968 bytes; `JetBrainsMono[wght].ttf` 187,208 bytes.

`mono-500` has no hanzi: it is for codes, amounts, dates and table figures (every figure has the same width). Hanzi in a heading set in `Heading Mono` fall back to the system font, so pair it with a CJK heading font or use it for Latin and figures only.

### Provenance (originals downloaded 2026-12-10, owner-approved, kept outside the repo)

- Noto Serif TC: `https://github.com/google/fonts/tree/main/ofl/notoseriftc` (Google Fonts, commit 8b0a1d0f5983c89bc2b93f1b5fb55f9e252744b5 for that directory; Google Fonts records the upstream as `notofonts/noto-cjk` commit 985fa52c81c1d6692ccdd82bc3656e8fb932fd89). File `NotoSerifTC[wght].ttf`, name-table version 2.003, sha256 `0077e18f57c6908f4a000969880940bdb0dad057c0e8d98b49dc364c3d1b09c6`. Licence text file `OFL.txt` (sha256 `5e0da210fb04058a8c0087985d2d456b931c2579811a49655721d3cf0c36b6d6`) is committed as `fonts/licenses/OFL-NotoSerifTC.txt`.
- jf open-huninn: `https://github.com/justfont/open-huninn-font/releases/download/v2.1/jf-openhuninn-2.1.ttf` (release v2.1, 2024-09-19), sha256 `9d5bf4932d31fe94c18cd8cfddc98bc1b14ce10f4e354c682179db290a99c825`. Licence file `LICENSE` of the same repo (sha256 `5df6de36ba2fe26119ac161edbed97c62a9da3c1493f6930b9d9af7f5c93004b`) is committed as `fonts/licenses/OFL-jf-open-huninn.txt`.
- Which repo is canonical for "jf open-huninn": `justfont/open-huninn-font` is the repo that publishes the font under that name (the name the owner approved); its newest release is v2.1. Fontsource and Google-style packaging use the separate, later `justfont/Huninn` repo (releases v1.001, v1.003), a rebuild named "Huninn" with its own OFL.txt. They are different sources and glyph sets; this template uses `open-huninn-font` v2.1 only.

- Noto Sans TC (added 2026-12-11, owner-approved extension of the pack): `https://github.com/google/fonts/tree/main/ofl/notosanstc` (google/fonts commit 3be1884c48c3e45b52ecc725676a08f87776373e for that directory; its `upstream_info.md` records `notofonts/noto-cjk` commit 523d033d6cb47f4a80c58a35753646f5c3608a78). File `NotoSansTC[wght].ttf`, name-table version 2.004, sha256 `864727d210d54f2537bbe23b3a839436c3992af72de9322af5270897246bd44f`. Licence `OFL.txt` (sha256 `1c05c68c34f9708415aada51f17e1b0092d2cea709bf4a94cd38114f9e73d7d9`) is committed as `fonts/licenses/OFL-NotoSansTC.txt`.
- JetBrains Mono (added 2026-12-11): `https://github.com/google/fonts/tree/main/ofl/jetbrainsmono` (google/fonts commit 5b2a790a0441798066e4271b1052c4aa2237eeee). File `JetBrainsMono[wght].ttf`, version 2.211, sha256 `48715a42ec242c21e9f02692891e147d022299a52e48d5e413e1a942193ffeda`. Licence `OFL.txt` (sha256 `b2fe5e8987594e9ffd1d2ca52a2f5d73eb8335243893c5d6254b5ad69269591d`) is committed as `fonts/licenses/OFL-JetBrainsMono.txt`.
- Chiron GoRound TC (added 2026-12-22, owner-approved): `https://github.com/google/fonts/tree/main/ofl/chirongoroundtc` (google/fonts commit c57a8e82945a6b983ee21e35c1c5360fa71c7fd7 for that directory; upstream `chiron-fonts/chiron-go-round-tc` commit 803fb2f0423d5ce9683859cdaa19942896abaf74). File `ChironGoRoundTC[wght].ttf`, 51,170,304 bytes, sha256 `47cd5ff5153799d4c0d05bcc64da849e13b8eb842e46728a66bf2d52c480231f`. Licence `OFL.txt` is committed as `fonts/licenses/OFL-ChironGoRoundTC.txt`.
- Chiron Hei HK (added 2026-12-22, owner-approved): `https://github.com/google/fonts/tree/main/ofl/chironheihk` (google/fonts commit 830b6bdd818c766b3e9fa2fb54416a01dedcab37; upstream `chiron-fonts/chiron-hei-hk` commit 5d80c2cecb7d0d702c23b4caa71e524b030d99d5). File `ChironHeiHK[wght].ttf`, 31,144,580 bytes, sha256 `0d788ded72dc88f478818182179af4c7cd143df0bf86557d29729ab132333930`. Licence `OFL.txt` is committed as `fonts/licenses/OFL-ChironHeiHK.txt`.
- Chiron Sung HK (added 2026-12-22, owner-approved): `https://github.com/google/fonts/tree/main/ofl/chironsunghk` (google/fonts commit ebe67020b048d790a70bb69beb5a69fafda96121). File `ChironSungHK[wght].ttf`, 50,652,520 bytes, sha256 `c88d5db947f4aad3399105d2c1c808a64580ab65e8cb26e58bb81cd96843d130`. Licence `OFL.txt` is committed as `fonts/licenses/OFL-ChironSungHK.txt`.
- LXGW WenKai TC (added 2026-12-22, owner-approved): `https://github.com/google/fonts/tree/main/ofl/lxgwwenkaitc` (google/fonts commit 1eebfb52bde9bff564f1502304a08d7f5057038e). File `LXGWWenKaiTC-Bold.ttf`, 12,881,104 bytes, sha256 `5c9feadfd928f3ae3860e7d001ad3d0d0c55b0157fff08cd4d51b51aca677f23`. Licence `OFL.txt` is committed as `fonts/licenses/OFL-LXGWWenKaiTC.txt`.

### Licence and naming (OFL 1.1 obligations)

- The fonts are not sold on their own: a pack is bundled inside a website template and only as a subset. Each pack's full OFL text is under `fonts/licenses/` and must stay with any redistribution; the copyright and licence records are kept in the woff2 name table (name ids 0, 7, 8, 9, 13, 14).
- Noto Serif TC: copyright "(c) 2017-2024 Adobe (http://www.adobe.com/)", "Noto is a trademark of Google Inc."; the OFL header declares NO Reserved Font Name ("no RFN"). The subset is nevertheless renamed (below) to avoid any confusion with the original.
- jf open-huninn: the licence file combines three notices. Kosugi Maru (c) 2010 MOTOYA CO.,LTD. (the Hanzi part is derived from it and the licence file says under Apache-2.0); Varela Round (c) 2011-2016 The Varela Round Project Authors with Reserved Font Names "Varela" and "Varela Round" (Latin part); jf open huninn (c) 2020-2024 redistributed by justfont Co., LTD., with Reserved Font Names "open huninn" and "huninn", under the SIL OFL. A subset is a Modified Version, so none of the reserved names may be used as a font name. The subset therefore uses the internal names `Heading Round` / `HeadingRound-Regular` (name ids 1, 3, 4, 6; ids 16, 17 and others dropped) and the file name `heading-round-400.woff2`; the original copyright/trademark/licence/designer records stay. `packs.json` records the licence id as `OFL-1.1` (the allowed ids are fixed by the guard); the shipped text file also carries the Apache-2.0 reference for the Kosugi Maru derivation, and the full Apache License 2.0 text is committed as `fonts/licenses/Apache-2.0.txt` (sha256 `cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30`, the canonical text); keep both with any redistribution. Humans: do not describe the subset as "jf open-huninn" or "huninn" in product names or CSS; the family alias is `Heading Round`.
- Noto Sans TC: copyright "(c) 2014-2021 Adobe (http://www.adobe.com/), with Reserved Font Name 'Source'", "Source is a trademark of Adobe". The subset is a Modified Version, so it may not be named "Source": it is `Heading Sans Black` / `HeadingSansBlack-Black` (file `heading-sans-900.woff2`); the copyright, trademark and licence records stay.
- JetBrains Mono: copyright "2020 The JetBrains Mono Project Authors", "JetBrains Mono is a trademark of JetBrains s.r.o."; the OFL header declares no Reserved Font Name. The subset is still renamed `Heading Mono` / `HeadingMono-Medium` (file `heading-mono-500.woff2`) to avoid confusion with the original and its trademark.
- Chiron GoRound TC and Chiron Hei HK: copyright "2025 The Chiron GoRound TC Project Authors" and "2025 The Chiron Hei HK Project Authors"; the OFL headers declare no Reserved Font Name. The subsets are still renamed `Heading GoRound` / `HeadingGoRound-Medium` and `Heading Hei` / `HeadingHei-SemiBold`. Both keep only the layout features a horizontal heading needs (`kern liga ccmp locl mark mkmk`), and the outlines of `goround-tc-500` are scaled from 1000 to 500 units per em so that the file fits the 512 KiB guard.
- Chiron Sung HK and LXGW WenKai TC: copyright "2025 The Chiron Sung HK Project Authors" and "2024 The LXGW WenKai Project Authors"; the OFL headers declare no Reserved Font Name. The subsets are still renamed `Heading Sung` / `HeadingSung-SemiBold` and `Heading Kai` / `HeadingKai-Bold`, keep the same six layout features and use a 500-unit grid.
- `kai-tc-700` holds fewer characters than the other packs: brush outlines are heavy, so it takes `fonts/tools/heading-chars-kai.txt` (1,481 of the shared hanzi, every one the theme library shows, then the most frequent ones in the Chinese texts of the platform and template repositories) plus its extras. A brand name with an unusual character needs a check before this pack is chosen.
- Noto subset names: `Heading Serif` / `HeadingSerif-Medium` / `HeadingSerif-Bold`; the second pack uses the CSS alias `Heading Serif Bold` because each pack needs its own family alias.

### Character set (a deliberate subset, NOT the MOE 4,808)

2,112 hanzi + Latin/punctuation (the 2,100 ranked hanzi plus 12 Taiwan shop and address characters added in h2: 餐 址 週 閱 薦 賀 玫 瑰 蘭 烘 焙 冊). The 512 KiB per-file limit of the guard cannot hold the 4,808 MOE characters (a test subset of the 5,401 Big5 level-1 hanzi was 1.2 MB per weight), and the MOE list was not available from an official source in this session. The list `fonts/tools/heading-chars.txt` is derived by `fonts/tools/build-charlist.py` from Unicode `Unihan.zip` (candidates: Big5 level-1 hanzi that are in level I of the 3,500 common characters of the 2013 General Standard Chinese Characters table; ranked by Unihan kHanyuPinlu usage count; plus the fixed extras 灣臺惠贈線咖啡糕). Frequency data is mainland-corpus based, so some common Taiwan characters can be missing; the h2 additions above were found that way, and others may still be. Each CJK pack also carries a few extra characters of its own (`fonts/tools/pack-extra-chars.json`, subset version h3, see below). Also in each file: ASCII, Latin-1, general punctuation (dashes, curly quotes, ellipsis, the hyphenation point U+2027), CJK symbols and punctuation U+3000-303F (including corner brackets), full-width forms U+FF01-FF5E, Bopomofo U+3105-3129 and tone marks. OpenType layout features are kept (`*`), hinting is dropped. Characters outside the set fall back to the system font; check a heading's text with the check below before choosing a pack. 4,808 characters would need a split into two unicode-range files, which the guard (one file per pack, 512 KiB) does not allow today: a core change.

Subset version h3 (2026-12-17) adds per-pack extras listed in `fonts/tools/pack-extra-chars.json`: the hanzi and symbols (the katakana middle dot U+30FB, the arrow U+2192, the minus sign U+2212) that the nine theme-library themes set in their heading face but h2 lacked, plus the shop words 卡 and 鈕. The shared list `heading-chars.txt` is unchanged and no h2 character was removed (checked by comparing the cmaps). Extra counts per pack: `serif-tc-500` 27, `serif-tc-700` 33, `round-tc` 7, `sans-tc-900` 17. The glyph shapes of the added characters now come from the pack instead of the system font, so a heading that used them looks different on a shop that selects the pack. Rebuilt from the same upstream files recorded below (sha256 verified before use). A site that already selected a pack must copy the new woff2 files by hand (both `public/assets/fonts/` and `admin/design/assets/fonts/`), otherwise `check-design-md` fails because `bytes` and `sha256` in `packs.json` no longer match; `sync-core` syncs `packs.json` but never overwrites the woff2 files.

Subset version h4 (2026-12-24, owner-approved) touches `sans-tc-900` only: two more extras, 剪 and 瀏, which a barber theme of the theme library sets in its headings. Rebuilt from the same upstream file (sha256 verified). Compared with h3: no character removed, and every outline and advance width of the characters both versions hold is identical. The same manual copy applies to a site that already selected this pack.

### Using a pack

1. `@font-face` exactly as in "Adding a pack" (`font-display: swap`; the guard accepts only `swap` or `optional`). Because the file is self-hosted and first paint uses the fallback, `swap` avoids invisible headings. Also set `font-weight` in the face (500, 700 or 400) to match the pack.
2. Fallback stack (the guard prints the exact string): `"<family alias>", system-ui, -apple-system, "Segoe UI", "PingFang TC", "Microsoft JhengHei", "Noto Sans TC", sans-serif`; characters outside the subset use PingFang TC (macOS/iOS) or Microsoft JhengHei (Windows).
3. Weight: use the matching weight only (500/700 for the serif packs, 400 for the round pack); the browser must not synthesise bold.

### Rebuilding (human maintainer)

Download the originals (Noto Serif TC, jf open-huninn, Noto Sans TC, JetBrains Mono) into their own new directories outside the repo (never inside it), then, with `pip install fonttools brotli` (maintainer machine only):

```
python -I fonts/tools/subset-fonts.py --noto <dir1>/NotoSerifTC[wght].ttf --huninn <dir2>/jf-openhuninn-2.1.ttf --sans <dir3>/NotoSansTC[wght].ttf --mono <dir4>/JetBrainsMono[wght].ttf --goround <dir5>/ChironGoRoundTC[wght].ttf --hei <dir6>/ChironHeiHK[wght].ttf --sung <dir7>/ChironSungHK[wght].ttf --kai <dir8>/LXGWWenKaiTC-Bold.ttf --out <new empty dir>
```

then copy the nine woff2 files to both asset paths and update `bytes` and `sha256` in `packs.json` (the script prints them). Keep each file at 512 KiB (524,288 bytes) or less.

Reproducibility: the woff2 output is NOT bit-reproducible. The same inputs and script can give different bytes and sha256 on another machine or fonttools/brotli build, so `packs.json` records the sha256 of the committed files, not of a rebuild; the glyph set, not the hash, is what a rebuild must preserve. The files in this repo were built with fonttools 4.69.1 (Python 3.12, brotli 1.2.1). The serif subsets are static instances, so the tool drops the `STAT` table (its name ids 257/272/276 referred to name records the subset removes). `heading-chars.txt` was extended by hand with the 12 h2 characters; `EXTRA_TW` in `build-charlist.py` appends them after the ranking cut, so a regeneration keeps them.
