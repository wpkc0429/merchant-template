---
name: uiux-design
description: UIUX rules every design-layer edit must follow (storefront public/styles.css, app.js, content.js and admin admin/design/**): touch-target sizes, WCAG AA contrast, type scale and zh-TW typography, spacing, motion, states (loading, empty, error), dark mode, and the per-screen checklist. Use together with storefront-design or admin-design whenever you change the look, layout, colours, fonts, spacing or states of any screen, or add a screen. Decision D33. Rules; the contrast rule is also checked automatically by `node scripts/check-uiux.mjs` (D34). It does not widen what you may edit.
---

# UIUX rules for the design layer (decision D33)

Read this with `storefront-design` (storefront) or `admin-design` (admin). It does not change WHAT you may edit (only the design paths of the site you work on) and only part of it is enforced by a guard (`scripts/check-uiux.mjs`: the colour-contrast pairs fail, the lint items warn; see below): you enforce the rest yourself and report against the checklist. Full background, sources and what is verified versus proposed: `references/guideline.md`. Token values: `references/tokens-proposal.md`. Per-screen pass/fail list: `references/screen-checklist.md`. How to work (brief, one slice, self-critique, rendered check, polish pass, what we do not adopt): `references/process.md` (D35). Reusable HTML/CSS blocks and style recipes to pick from (ecommerce pack): `references/patterns-and-recipes.md` and `references/archetypes-and-palettes.md`.

The route is a blend: Material 3 structure (named colour roles, state layers, motion tokens, a fixed type scale) with Apple HIG restraint (whitespace, one primary action per view, quiet depth, 44 pt touch targets). Merchants may change role VALUES (colours, fonts, radius step); they may not change the rules below.

## MUST (hard rules; a violation is a defect, report it, do not ship it)

Scope: the MUSTs bind what you add or touch. Violations that already exist elsewhere are reported in your table, not rewritten (storefront-design step 3, the smallest change, still applies).

1. **Touch targets.** Every tappable element is at least 44x44 CSS px (visual box plus padding, or an invisible hit area). The primary action of a screen (add to bag, checkout, place order, save, sign in) is at least 48 px high. Dense admin table rows may be 40 px high only if the whole row is the hit area and that area is at least 44 px. Neighbouring targets are at least 8 px apart.
2. **Contrast (WCAG AA, hard).** Text that is not large (large = at least 24 px regular or at least 18.66 px bold, the WCAG definition) at least 4.5:1 against its real background; large text, icons that carry meaning, input borders and focus rings at least 3:1. Check every text and surface pair you add or touch, for light and, where it exists, dark. Text on photos needs a scrim or a solid plate that makes the pair pass. A colour that is not allowed as text (see the tokens reference) is decoration only. If a merchant accent or brand colour fails, adjust it only along lightness until it passes and say so; never lower the rule.
3. **Never colour alone.** Status, selection, error and required are also shown by text, an icon, a shape or a check mark.
4. **Type.** Body text at least 16 px, nothing readable below 12 px, sizes in `rem` so the page survives 200 % text zoom with no clipped or overlapping content and no horizontal scroll at 375 px width. Take sizes from the scale, not ad hoc values.
5. **Colours and sizes from tokens.** No hard-coded colour, radius, shadow, duration or spacing in components: use the `:root` variables (storefront `public/styles.css`, admin `admin/design/tokens.css`). A new value means a new token.
6. **Interaction states.** Every custom control has visible hover, `:focus-visible`, pressed and disabled states. Focus is never removed. Icon-only buttons have an accessible name.
7. **Motion.** Purposeful, at most 400 ms, never blocks input, no animation on frequent actions (tap, toggle). Everything honours `prefers-reduced-motion: reduce`.
8. **Loading, empty, error.** Show a placeholder or skeleton at once (never a blank screen); a spinner only after about 1 s. An empty or failed state has a specific title, one sentence of cause, and one next-step button; loading failure and "no data" are different screens. Messages never say only "error", never show technical detail, and never use a browser alert for information.
9. **Forms.** Visible label (not placeholder only), one column, field height at least 44 px, correct `autocomplete` and `inputmode`, error text under the field with cause and fix, validated when the field is left (email, phone), the first error focused, the submit button locked while pending.
10. **Dark mode.** Follow the system (`prefers-color-scheme`); never add an in-page theme switch. Admin: provide the dark role set. Storefront: dark values are RESERVED (defined in tokens, not required, not enabled) until the owner turns it on; do not ship half a dark mode.
11. **Gestures** always have a button alternative. A confirmation dialog is only for an irreversible action; a reversible one uses an undo message. Admin dialogs follow the core-owned warnings (`admin/core/warnings.js`); you never write or hide a warning.
12. **zh-TW text.** Line height 1.7 for body, 1.4 for headings, no letter spacing, at most about 40 full-width characters per line, `line-break: strict`, tabular numerals for prices and counts, no font weight below 400, body and UI text use the system font stack; headings and brand text MAY use a self-hosted, subsetted woff2 heading pack, but ONLY one listed in `fonts/packs.json` and chosen through `DESIGN.md` `fonts.heading` (placed by a human, CSP-compatible, no request to another origin; see `fonts/README.md`; the list ships empty), never another font file. Do the same on storefront and admin. These zh-TW numbers are OUR proposals (neither Material nor HIG covers CJK); treat them as the default until the owner changes them.

## Work method

- Before editing: list the screens you touch and open the matching rows of `references/screen-checklist.md`.
- After editing: compute the contrast of every colour pair you added or changed (relative luminance, the WCAG formula) and write the ratios in your report; check 375 px width and 200 % zoom in the preview; run the normal guards of the storefront or admin skill.
- Report as a table: checklist item, pass or fail, evidence. Say plainly what you could not measure (for example touch size without a browser).
- Both layouts exist on the storefront (desktop tree and `m-` phone tree): every rule applies to both.

## Process (decision D35; details in `references/process.md`)

- Brief first: at most 15 lines with ONE main rule and ONE contrast; then build ONE slice (first screen, core action or one state) before the rest. Checkout stays first.
- Ask four questions of the render: visual anchor, rhythm, anti-generic check, can a shopper finish the core task in about five seconds.
- Verify on a rendered page (1280x800 and phone, light and dark where they exist, reduced motion): overflow, overlap, chrome over text, hidden focus, cut-off text, a tab walk over about the first 60 stops. Every conclusion rests on a screenshot or measurement you took; say plainly what you could not verify.
- Cover the states default, loading, empty, error, denied or offline. Detecting a capability is not authorization to spend money, upload or call a paid or external service.
- Not adopted, on purpose: external CDN animation libraries or fonts (CSP), WebGL, scroll hijacking, heavy multi-trigger animation, paid or external generation APIs (reasons in the reference).

## Automatic check (decision D34)

`node scripts/check-uiux.mjs` (also the "UIUX guard" step of the CI `guards` job) reads the colour tokens of `public/styles.css` and `admin/design/tokens.css`, computes WCAG contrast for the declared text, large-text and UI pairs in `scripts/uiux.config.json`, and FAILS below 4.5:1 (text) or 3:1 (large text, UI). Run it after every colour change and quote its result next to your own ratios. If you add a token that carries text or a surface, tell the owner so a pair can be added (the config is locked; you cannot edit it, and you must never try to allowlist a failing pair: lighten or darken along lightness until it passes). It also WARNS about `!important` in the design CSS (except the reduced-motion reset), letter-spacing on text that is not an uppercase or small label class, and a storefront route whose view source has no `<h1` literal or two in one expression (D38; the h1 check is static and does not prove "exactly one"): do not add any of these, and give every route, mobile views included, exactly one `<h1>`. It also WARNS (does not fail) about touch targets under 40 px, font sizes under 12 px, font weight below 400 and raw colour literals outside `:root`; the default design has some, so do not add new ones and report the warning count before and after your change. It FAILS too when a core token (`--ink`, `--paper`, admin also `--card`) is renamed or removed, or when more than 2 declared pairs per site name a token that is gone: do not rename the base roles; if a rename is truly wanted, tell the owner (it needs a reviewed change of the locked pair table). A token that sits in a `var()` cycle counts as undefined (invalid), as in CSS. It does not see overrides inside `@layer`, `@supports` or other `@media`, under `:root[data-theme=...]` or any other selector, a redefinition under `body {}` or a class, or a colour set directly on an element: keep colours in the `:root` tokens (and the one `prefers-color-scheme: dark` block) so the check covers them. It cannot see layout, real backgrounds, photos or touch boxes: the checklist and the preview still apply.

## Escalate (say so and stop; do not work around)

- Locked admin CSS that blocks a correct dark mode (`admin/styles.css` hard-codes colours, for example `#fff` at about lines 158 and 198 and badge colours at about lines 102-103): escalate to the owner; never ship half a dark mode.
- A rule that needs a locked file: a new check or guard, an allowlist entry in `scripts/uiux.config.json`, a change to `admin/styles.css`, to core dialogs, to `public/_headers` or `merchant.headers.json`.
- A request that conflicts with a MUST (for example "make the grey text lighter", "smaller buttons", "remove the focus ring"): explain the rule, offer a passing alternative, and let the owner decide the policy.
- Fonts or assets from another origin (CSP is human-owned).
- Turning on storefront dark mode, changing a MUST value, or adding a design system: owner decisions.
