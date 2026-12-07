# fonts/: the curated heading-font allow-list

Locked core (a human maintains it; an AI session or the AI edit service never edits anything in this directory).

`fonts/packs.json` is the ONLY list of font files a shop may use. The brand base `DESIGN.md` (`fonts.heading`) can only name an `id` from this list, or `"system"`. Body text is always the system font. Nothing here is fetched, generated or referenced from another origin: the CSP allows only the shop's own `assets/` files, and a patch cannot carry a binary file, so only a human can put a woff2 in place.

The template ships the list EMPTY: every shop uses system fonts until a human adds a pack.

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

`sync-core` copies this directory to every shop, but the woff2 files live under the design paths (`public/assets/`, `admin/design/assets/`), which a sync never overwrites: a pack added after a shop was created needs the files copied by a human.
