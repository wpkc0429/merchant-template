# Style archetypes and palettes (ecommerce pack)

Five starting points for a shop's look, each mapped onto the per-shop brand base `DESIGN.md` (palette, radius, button, knobs, fonts). Reference material only: it changes nothing by itself. Use it to turn a vague wish ("warm", "Japanese", "premium") into a concrete proposal the owner can pick, then write the choice into `DESIGN.md` through a bundle request. Blocks to build the pages from: `patterns-and-recipes.md`. Ecommerce only.

## How to use

1. Ask for facts, not adjectives: what is sold, who buys, what the product photos look like (white cut-out, lifestyle, dark studio), one to three sites the owner likes, and what to avoid. Offer two or three archetypes that fit, with the trade-off in one line each.
2. Never change what you do not own: `accent` and `brand-primary` come from 品牌設定 and are read-only mirrors in `DESIGN.md` (the archetype's accent hue below is only a suggestion for the owner to set there). Fonts: `fonts.body` is `system`; `fonts.heading` is `system` unless a pack is listed in `fonts/packs.json`; the suggestions below name a TYPE of heading font, never a file.
3. Each archetype lists the neutral roles (`paper`, `card`, `ink`, `ink-soft`, `muted`) and a line of DERIVED tokens that must move with them: the storefront `--muted-2` to `--muted-5` and `--clay`, and the admin `--ok` and `--warn` (the default values of these fail `check-uiux.mjs` once the paper changes: for example the default `--muted-3` is 4.3 to 4.4:1 on the quiet-editorial paper, and the default `--ok`/`--warn` are 4.499 and 4.4995 on the handmade-warm paper). Apply the whole set, not only the five roles. Each archetype below was applied in a temporary copy of the template (palette, radius, `--btn-r` and the `DESIGN.md` block together) and `node scripts/check-uiux.mjs` and `node scripts/check-design-md.mjs` both passed. `error` stays as in the default base (it passes on every paper listed). If you change any value, recompute along lightness only and run both guards again; the guard result, not this page, decides.
4. Changing `DESIGN.md` palette, radius, button or fonts means changing the matching `:root` tokens in both sites in the same bundle (`node scripts/check-design-md.mjs` keeps them equal), and the `scripts/uiux.config.json` pairs are measured against the shop's tokens, so run `node scripts/check-uiux.mjs` after the change. Do not add an archetype wholesale: take only what the shop needs.

## The dials (DESIGN.md `knobs`, 1 to 10; reference only, not machine-checked)

| Dial | 1 to 3 | 4 to 6 | 7 to 10 |
|---|---|---|---|
| `variance` (how far the layout departs from a regular grid) | Equal columns, centred or left stack, one image ratio | Mixed: one large tile among smaller ones, two image ratios, an offset hero | Asymmetric hero, overlapping rhythm of large and small, varied section widths (still no overlap of text on text) |
| `motion` (how much moves) | State colour changes only (hover, focus, pressed) | Add fades and small slides of at most 200 ms on menus, drawers, toasts | Add staggered fades on first load, at most 400 ms each; still nothing on frequent actions, still off under reduced motion |
| `density` (information per screen) | Few products per view, large gaps (`--sp-6` and up between groups) | Normal catalogue: 2 columns on a phone, 4 on desktop | 6 or more per desktop row, compact cards, shorter gaps (never below the 8 px target gap) |

Higher dials never relax a MUST: target sizes, contrast, 16 px body, the reduced-motion rule and the one-`<h1>` rule hold at every setting.

## A. quiet-editorial (calm, premium, lots of air)

For: furniture, ceramics, fashion with strong photography. Warm-neutral paper, deep warm ink, thin lines, no shadow, almost no colour besides the accent.

| Role | Value | Ratio |
|---|---|---|
| `paper` | #f6f3ee | |
| `card` | #ffffff | |
| `ink` | #1d1a17 | 15.65:1 on paper |
| `ink-soft` | #3d3832 | 10.48:1 on paper |
| `muted` | #665f56 | 5.69:1 on paper, 6.29:1 on card |

Derived with the palette (all at least 4.7:1 on that paper and card, `muted` at least 4.5:1 on the guard map colour): `muted-2` #6e675f, `muted-3` #6f6960, `muted-4` #716a62, `muted-5` #726b63, `clay` #686157, admin `ok` #2d7a4d, `warn` #87681e.

Shape: `radius` sm 4, md 8, lg 12 (small, near-square); `button` `soft` or `square`, `solid`; hairline borders, no shadow. Dials: variance 7, motion 2, density 3. Accent suggestion: a deep, desaturated hue (for example the default blue family or a muted green); `accent` on paper must stay at least 4.5:1 (default #2f5d8a gives 6.21:1). Heading type: a high-contrast serif pack if the shop has one, otherwise system with size and spacing doing the work. Photos: white cut-outs sit on `card` white, not on the tinted paper (no white box on tint); lifestyle photos at 4:5 or 3:4. Recipe: R1 Editorial. Do: large type, one image per idea, long measure for the story. Don't: three equal feature cards, gradients, shadows, icon rows.

## B. warm-living (soft, everyday, Japanese-leaning calm)

For: homeware, stationery, food, skincare. Cream paper, soft corners, quiet tone.

| Role | Value | Ratio |
|---|---|---|
| `paper` | #f5f2ea | |
| `card` | #fdfcf8 | |
| `ink` | #26231e | 13.99:1 on paper |
| `ink-soft` | #46423a | 8.94:1 on paper |
| `muted` | #6a655a | 5.18:1 on paper, 5.65:1 on card |

Derived with the palette (all at least 4.7:1 on that paper and card, `muted` at least 4.5:1 on the guard map colour): `muted-2` #6c675d, `muted-3` #6d685e, `muted-4` #6f6a60, `muted-5` #706b61, `clay` #666156, admin `ok` #2d794d, `warn` #87671e.

Shape: `radius` sm 8, md 14, lg 20; `button` `soft`, `solid`; borders 1 px hairline, an elevation level only on a floating layer (the `--elev-*` tokens come from `tokens-proposal.md`; the default stylesheet does not have them). Dials: variance 4, motion 3, density 4. Accent suggestion: a muted earth tone or sage dark enough for text (check 4.5:1 on paper; #2f5d8a is 6.15:1). Heading type: a rounded or gentle humanist pack if listed, else system. Photos: lifestyle and room photos at 4:5; keep the card surface close to the photo background. Recipe: R2 Calm living. Do: short sentences of real fact, even rhythm. Don't: all-caps labels, many badges, pastel gradients.

## C. urban-crisp (cool, precise, tool-like)

For: electronics, accessories, sneakers, anything spec-led. Cool near-white, 1 px lines, tabular numbers, strong hierarchy of size.

| Role | Value | Ratio |
|---|---|---|
| `paper` | #f4f6f8 | |
| `card` | #ffffff | |
| `ink` | #14181d | 16.45:1 on paper |
| `ink-soft` | #2f3640 | 11.25:1 on paper |
| `muted` | #586270 | 5.71:1 on paper, 6.18:1 on card |

Derived with the palette (all at least 4.7:1 on that paper and card, `muted` at least 4.5:1 on the guard map colour): `muted-2` #616a78, `muted-3` #636c79, `muted-4` #646d7b, `muted-5` #656f7c, `clay` #576477, admin `ok` #2e7c4f, `warn` #89691f.

Shape: `radius` sm 4, md 6, lg 8; `button` `square` or `soft`, `solid`; 1 px solid lines, no shadow. Dials: variance 5, motion 4, density 7. Accent suggestion: a single saturated hue used only for the primary action and the current location (check 4.5:1 on paper). Heading type: a geometric sans pack if listed, else system with tighter size steps (no negative letter spacing). Photos: cut-outs on `card`; dark studio shots may use a `--band`-style dark plate with a thin line. Recipe: R3 Crisp catalogue. Do: put specs and shipping next to the price. Don't: neon glow, glass blur, dark UI chosen only to look techy.

## D. handmade-warm (human, crafted, story-led)

For: workshops, bakers, florists, small makers. Warm paper, brown-black ink, rounder shapes, captions that name the maker.

| Role | Value | Ratio |
|---|---|---|
| `paper` | #f8f1e7 | |
| `card` | #fffaf2 | |
| `ink` | #2a1f17 | 14.33:1 on paper |
| `ink-soft` | #4a3b2f | 9.57:1 on paper |
| `muted` | #6d5a48 | 5.84:1 on paper, 6.30:1 on card |

Derived with the palette (all at least 4.7:1 on that paper and card, `muted` at least 4.5:1 on the guard map colour): `muted-2` #776453, `muted-3` #786554, `muted-4` #796756, `muted-5` #7a6857, `clay` #735d4b, admin `ok` #2d794d, `warn` #86671e.

Shape: `radius` sm 8, md 16, lg 24; `button` `pill`, `solid`; hairlines in a warm tint (use the existing `--line` tokens, which are ink at low alpha). Dials: variance 5, motion 3, density 4. Accent suggestion: a deep terracotta or deep green dark enough for text on paper (the common warm-orange tone usually FAILS 4.5:1 as text: darken it along lightness, or use it only for non-text fills that carry a text label). Heading type: a friendly serif or script-free display pack if listed, else system. Photos: lifestyle and process shots at 4:5 and 1:1; honest imperfect light is fine. Recipe: R4 Handmade. Do: name the maker, material, and lead time. Don't: stock smiles, invented reviews, fake scarcity.

## E. lively-market (bright, dense, promotional)

For: groceries, gifts, many-product shops. White paper, grey card, bold type, higher density; the energy comes from layout and one strong accent, not from many colours.

| Role | Value | Ratio |
|---|---|---|
| `paper` | #ffffff | |
| `card` | #f5f5f7 | |
| `ink` | #16161a | 18.04:1 on paper |
| `ink-soft` | #34343a | 12.37:1 on paper |
| `muted` | #5c5c66 | 6.61:1 on paper, 6.07:1 on card |

Derived with the palette (all at least 4.7:1 on that paper and card, `muted` at least 4.5:1 on the guard map colour): `muted-2` #686872, `muted-3` #6a6a74, `muted-4` #6b6b75, `muted-5` #6d6d76, `clay` #5a6376, admin `ok` #2d7b4e, `warn` #88691f.

Shape: `radius` sm 6, md 10, lg 14; `button` `pill`, `solid`; hairline borders. Dials: variance 4, motion 4, density 8. Accent suggestion: one saturated hue for the primary action and price drops only; sale prices also carry a text cue ("was" / "now"), never colour alone. Heading type: system, heavy weights only if the system font supports them (never below weight 400). Photos: cut-outs on `card`. Recipe: R5 Lively market. Do: real prices, dates and quantities in promo text. Don't: countdown timers, stacked badges, auto-playing carousels.

## Choosing by photo type (the most common mismatch)

| Product photos | Surface behind them | Crop | Avoid |
|---|---|---|---|
| White cut-out on pure white | `card` / white | 1:1 or 4:5, contain | Placing on a tinted paper (a hard white box appears) |
| Lifestyle or room scene | A surface close to the photo's dominant tone, or none | 4:5, 3:4 or 16:9, cover | Text over the photo without a plate |
| Dark studio shot | A plate or band of the same darkness, thin line | 4:5, cover | A pure-white card around a dark photo |
| No photos yet | `--placeholder` colour with the shop name in text | Fixed ratio | Fake stock images |

## Contrast and palette derivation rules (so a colour change does not go muddy)

- Derive a tint by changing lightness within the same hue; do not mix grey into a coloured paper, and do not darken a warm colour by adding black alone (it turns muddy): keep the hue, lower lightness, and slightly raise saturation, then re-measure.
- A text colour is allowed only at 4.5:1 or more on the surface it sits on (3:1 for large text and meaningful icons). `muted` is the lightest allowed text and only on `paper` and `card`; on `--band` use `ink-soft`.
- An input border or focus ring needs 3:1 against its neighbour (the `--outline` token in `patterns-and-recipes.md`); a hairline between sections is decoration and may be lighter.
- Dark values are reserved on the storefront (`SKILL.md` rule 10): do not ship an archetype's dark set until the owner turns storefront dark mode on.

## A starting `DESIGN.md` for an archetype (quiet-editorial shown)

```json
{
  "version": 1,
  "palette": {
    "paper": "#f6f3ee", "card": "#ffffff", "ink": "#1d1a17", "ink-soft": "#3d3832", "muted": "#665f56",
    "accent": "#2f5d8a", "brand-primary": "#1c1c1e",
    "error": "#b3261e", "ok": "#2d7a4d", "warn": "#87681e"
  },
  "fonts": { "heading": "system", "body": "system" },
  "radius": { "sm": 4, "md": 8, "lg": 12 },
  "button": { "shape": "soft", "style": "solid" },
  "knobs": { "variance": 7, "motion": 2, "density": 3 }
}
```

The `accent` and `brand-primary` values above are the default mirrors: in a real shop they are whatever 品牌設定 holds (read-only here, never edited through `DESIGN.md`). `ok` and `warn` are the derived values from archetype A. `error` is the default and passes on every archetype paper. Write the prose sections of `DESIGN.md` (atmosphere, colour roles 60/30/10, do and don't, a five-line agent summary) in the shop's own words after the owner picks a direction.
