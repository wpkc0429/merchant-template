# Token proposal (not applied)

Nothing here is copied into `public/styles.css` or `admin/design/tokens.css`: it is the target vocabulary. A design session may add these tokens to the design layer it is editing, keeping the existing names working (new role names are aliases of the old variables, never a rename; a rename of an admin token the core reads, such as `--ink`, `--card`, `--brand-primary`, `--error`, `--accent`, `--r-sm`, `--r-lg`, `--f-sans`, would break the core dialogs' theming, D14).

Legend: [Q] taken from a standard (Material token source, HIG page, WCAG); [P] our proposal.

## Colour roles (values are for the default neutral palette; merchants change values, not the pairing rules)

| Role | Alias of | Light | Dark (reserved on storefront) | Allowed as text on surface |
|---|---|---|---|---|
| `--c-surface` | `--paper` | #fafafa | #121214 | background |
| `--c-surface-container` | `--card` | #ffffff | #1c1c1f | background |
| `--c-on-surface` | `--ink` | #1c1c1e (16.30) | #f2f2f4 (16.74) | yes |
| `--c-on-surface-soft` | `--ink-soft` | #3a3a3c (10.87) | #d1d1d6 (12.30) | yes |
| `--c-on-surface-muted` | `--muted` | #636366 (5.74) | #a1a1a6 (7.27) | yes, the lightest allowed text |
| `--c-accent` | `--accent` | #2f5d8a (6.59) | #8fb8e0 (9.00) | yes |
| `--c-error` | `--error` | #b3261e (6.26) | #ff8a80 (8.20) | yes |
| `--c-success` | (new) `--ok` | #2e7d4f (4.83) | #7fd6a0 (10.72) | yes |
| `--c-warning` | (new) `--warn` | #8a6a1f (4.83) | #e0bd6a (10.39) | yes |
| `--c-primary` / `--c-on-primary` | `--brand-primary` | #1c1c1e on #ffffff (17.01) | #f2f2f4 on #121214 (16.74) | button text pair |
| `--c-outline` | `--line-3` and up | solid #8a8a8e (3.29 on #fafafa; the old `--muted-4` value, kept here as the 3:1 outline example) when a 3:1 control border is needed | rgba(242,242,244,.38) | border only |

Ratios in brackets are computed against `--c-surface` of the same scheme (WCAG relative luminance). Values below 4.5:1 are NOT text colours: the default storefront `--muted-3`, `--muted-4`, `--muted-5` were 3.12, 3.29 and 3.47:1 on #fafafa and are now #727277, #707075 and #6f6f74 (4.58, 4.72, 4.79:1; decision D33 update), so they are text colours on #fafafa and white; on #ececee (band, map) they are 4.06, 4.17 and 4.24:1 and are NOT text there. Dark values are [P] and were checked pair by pair on paper, not on a device. The dark block goes inside `@media (prefers-color-scheme: dark)` on the admin; on the storefront it is defined but kept out of the active stylesheet until the owner turns storefront dark mode on (there is no in-page theme switch).

## Type scale (rem; px at 16 px root) [Q numbers, P selection]

| Token | Size | Source |
|---|---|---|
| `--fs-xs` | .75rem (12) | Material label 12, HIG caption 12: the floor |
| `--fs-sm` | .875rem (14) | Material body-medium 14, HIG subhead 15 |
| `--fs-base` | 1rem (16) | Material body-large 16, HIG body 17: body floor |
| `--fs-md` | 1.125rem (18) | [P] small heading, card title |
| `--fs-lg` | 1.375rem (22) | Material title-large 22, HIG title2 22 |
| `--fs-xl` | 1.75rem (28) | Material headline-medium 28, HIG title1 28 |
| `--fs-2xl` | 2.25rem (36) | Material display-small 36 |

## zh-TW typography [P] (neither system covers CJK; verify on iOS Safari and Android Chrome)

`--lh-body: 1.7; --lh-cjk-head: 1.4; --lh-tight: 1.25` (Latin-only headings); `--ls-body: 0`; `--measure: 38em` (about 35 to 40 full-width characters); `line-break: strict`; `font-variant-numeric: tabular-nums` on prices and counts; weights 400, 500, 700 only; system stack (`PingFang TC`, `Microsoft JhengHei`, `Noto Sans TC` already in `--f-sans`).

## Spacing, shape, depth, motion, state, target

```css
:root {
  /* spacing: 4px base [Q concept, P numbers] */
  --sp-1: .25rem; --sp-2: .5rem; --sp-3: .75rem; --sp-4: 1rem;
  --sp-5: 1.5rem; --sp-6: 2rem; --sp-7: 3rem; --sp-8: 4rem;
  /* gutter: keep the existing --gutter; Material compact margin is 16, medium 24 [semi-verified] */

  /* shape: keep the existing steps and add full [P]; Material has 4/8/12/16/28/full [Q] */
  --r-full: 9999px;

  /* depth: two storefront levels, no frosted glass (no blur: CSP and cost) [P]; admin uses tonal surfaces */
  --elev-1: 0 1px 2px rgba(0, 0, 0, .08);
  --elev-2: 0 2px 8px rgba(0, 0, 0, .10);   /* snackbar, menu */
  --elev-3: 0 8px 24px rgba(0, 0, 0, .14);  /* dialog, bottom sheet */

  /* motion [Q: Material duration and easing tokens, subset] */
  --dur-fast: 100ms; --dur-base: 200ms; --dur-slow: 300ms; --dur-page: 400ms;
  --ease-standard: cubic-bezier(0.2, 0, 0, 1);
  --ease-decelerate: cubic-bezier(0.05, 0.7, 0.1, 1);
  --ease-accelerate: cubic-bezier(0.3, 0, 0.8, 0.15);

  /* interaction state layers [Q: Material state tokens] */
  --state-hover: .08; --state-focus: .12; --state-pressed: .12;

  /* targets [Q: HIG 44; Material 48 unverified; decision D33] */
  --tap-min: 44px; --tap-primary: 48px; --tap-dense: 40px; --tap-gap: 8px;
}
@media (prefers-reduced-motion: reduce) {
  :root { --dur-fast: 0ms; --dur-base: 0ms; --dur-slow: 0ms; --dur-page: 0ms; }
}
```

Existing facts to keep: the storefront already has `:focus-visible` (public/styles.css) and a `prefers-reduced-motion` block; the admin base has both too (locked `admin/styles.css`); the storefront tab bar is 44 px plus padding and the buy bar button is 48 px, which already match this proposal.
