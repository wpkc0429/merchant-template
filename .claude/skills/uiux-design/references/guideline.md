# UIUX guideline: Material 3 and Apple HIG blended (decision D33)

Audience: the owner, reviewers and the design-edit AI. Target: a mobile-first zh-TW storefront (flower and gift shops) plus the merchant admin, a build-less static site with CSS variables as tokens. Date of research: 2026-11-29.

## 1. Verification status of the sources

| Source | Result | Status |
|---|---|---|
| Apple HIG (typography, color, layout, buttons, accessibility, motion, materials, dark-mode, tab-bars, text-fields, alerts, sheets, lists-and-tables, searching, loading, onboarding, ratings-and-reviews, apple-pay, writing), read through the site's content endpoint | read | verified |
| Material 3 token source code (`material-web` v0_192: type scale, motion, shape, elevation, state layers, colour role names) and its colour theming doc | read | verified |
| m3.material.io pages (JavaScript rendered) | not readable | unverified |
| Material window size classes 600 / 840 / 1200 dp | via Android developer guides in search summaries | semi-verified |
| Material 48 dp target, contrast ratios | not read from a Material page | unverified (well known figures) |
| HIG empty-states page | endpoint returned nothing | unverified; the rule is derived from the tab-bars and loading pages |
| CJK / Chinese typography | neither system has a dedicated section | not found: every zh-TW value in this guideline is a PROPOSAL |

URLs: HIG `https://developer.apple.com/design/human-interface-guidelines/<page>`; Material tokens `https://github.com/material-components/material-web/tree/main/tokens/versions/v0_192`; theming `https://github.com/material-components/material-web/blob/main/docs/theming/color.md`; window classes `https://developer.android.com/develop/adaptive-apps/guides/build-adaptive-navigation`. Everything here is a paraphrase.

## 2. Side by side

| Topic | Material 3 | Apple HIG | Status |
|---|---|---|---|
| Touch target | 48 dp convention (40 dp visual button) | 44x44 pt default; 28x28 pt absolute minimum; about 12 pt around bordered controls, 24 pt around borderless | HIG verified; Material unverified |
| Type | 15 roles: display 57/45/36, headline 32/28/24, title 22/16/14, body 16/14/12, label 14/12/11 px | Dynamic Type default: Large Title 34, Title1 28, Title2 22, Title3 20, Headline 17 semibold, Body 17, Callout 16, Subhead 15, Footnote 13, Caption 12/11; support 200 % enlargement | both verified |
| Spacing | 4 dp base, multiples of 8; margins 16 / 24 dp | no fixed grid; safe areas, alignment, grouping, whitespace | HIG verified (no numbers); Material margins semi-verified |
| Colour | named roles (primary, secondary, tertiary, error, each with on-* and container; surface family; outline) generated from tonal palettes | semantic colours that follow light, dark and increased contrast; not by colour alone; AA 4.5:1 under 17 pt, 3:1 for large or bold | verified |
| Depth | 6 elevation levels (0, 1, 3, 6, 8, 12 dp); tonal surfaces | materials split content from controls; dark mode base and elevated backgrounds | verified |
| Shape | corner steps 0, 4, 8, 12, 16, 28, full | follows system components, no table | Material verified |
| Motion | 50 to 1000 ms durations; standard (0.2,0,0,1), decelerate (0.05,0.7,0.1,1), accelerate (0.3,0,0.8,0.15) | purposeful, short, not on frequent actions, cancellable, Reduce Motion gives fades | both verified |
| Navigation | bottom bar (compact), rail (medium), drawer (expanded) | tab bar for sections, one-word labels, no hidden or disabled tabs, explain empty sections; sidebar for complex apps | HIG verified; Material semi-verified |
| Dark mode | same roles, dark tonal values | follow the system, no in-app switch, check both modes and increased contrast, not a plain inversion | verified |
| Errors | error role, inline text | specific alert titles, no "Error", validate email on leaving the field, no alert for information | HIG verified |
| Loading | progress indicators | show placeholders at once, progress only after a second or two, let people do other things | HIG verified |
| State layers | hover 8 %, focus 12 %, pressed 12 %, dragged 16 % | custom buttons must show a pressed state | verified |
| Checkout | none | primary payment method first, never a disabled-looking button; prompt after the tap | HIG verified |
| Dialogs, sheets | dialog, bottom sheet | alerts rarely, at most three buttons, sheets for simple tasks | HIG verified |

## 3. The blend (owner decisions, approved 2026-11-29)

| # | Decision | Rule |
|---|---|---|
| 1 | Blend route | Material structure (roles, state layers, motion tokens, fixed scale) with HIG restraint (whitespace, one primary action, quiet depth). Storefront leans HIG in look, admin leans Material in density. Merchants change role values, fonts and the radius step, never the structural rules. |
| 2 | Touch target | 44 px default, 48 px primary actions, 40 px allowed only for dense admin rows whose whole row (at least 44 px hit area) is the target. |
| 3 | Contrast | WCAG AA is hard: 4.5:1 text, 3:1 large text, icons and borders. |
| 4 | Dark mode | Admin now. Storefront: tokens defined and reserved, not required. |
| 5 | Checks | Start cheap (token and contrast script, wider CSS scan); browser measurement later. Both need a locked-core change, so they are PROPOSALS (section 5), not part of this change. |

## 4. Rules that both systems agree on

Targets at least 44 px with spacing; AA contrast in both colour schemes; not colour alone; body 16 px and nothing under 12 px; rem sizing that survives 200 % zoom; roles not colour names; follow the system colour scheme; motion short, purposeful, reducible; custom controls show hover, focus-visible, pressed, disabled; placeholders before spinners; specific error text; gestures have buttons; confirm only irreversible actions. These are the MUST list of `SKILL.md`.

## 5. Automatic checks (the first two rows are implemented by D34; the rest are PROPOSALS and need a locked-core change)

Adding or changing anything under `scripts/` or `admin/scripts/` is a human-reviewed core change (D4, D10). D33 added no script and changed no guard; D34 added `scripts/check-uiux.mjs` and `scripts/uiux.config.json` (row 1 as a failing check with an allowlist, a narrower version of row 2 as warnings: touch targets, font sizes under 12 px, font weight below 400, raw colours outside `:root`; the contrast check also fails when `--ink` / `--paper` (admin `--card`) disappear or more than 2 pairs lose their token, and it only reads plain `:root` and the one top-level dark block (it does not see `@layer`, `@supports`, other `@media`, `[data-theme]` or other selectors, `body {}` or class redefinitions, or direct element colours); a missing `prefers-reduced-motion` block and a missing `:focus-visible` rule are not checked yet).

| Check | Cost | What it would do |
|---|---|---|
| Token and contrast script (new, pure Node, no dependency) | low | read the colour variables of `public/styles.css` and `admin/design/tokens.css` (light and dark), compute WCAG ratios for a pair table (text roles on surfaces, on-primary on primary, accent, error, ok, warn), fail below 4.5 (text) or 3 (UI); also run on a merchant's accent and brand colours |
| Wider CSS scan (extend the existing css scan of the admin guard and a storefront equivalent) | low | refuse font sizes under 12 px, raw colours outside `:root`, a missing `prefers-reduced-motion` block, a missing `:focus-visible` rule |
| Browser measurement (extend the real-browser tests / `design-capture`) | medium | measure target boxes, horizontal scroll at 375 px, 200 % zoom clipping, layout shift, per fixed view and colour scheme |
| Not automatable | n/a | tone of voice, when to confirm, validation timing: stay in the checklist and the review |

First measurement while writing this guideline (computed, not a guard result): in the default storefront palette `--muted-3` (#8e8e93), `--muted-4` (#8a8a8e) and `--muted-5` (#86868b) on `--paper` (#fafafa) are 3.12, 3.29 and 3.47:1, which failed AA as text. Follow-up (D33 update): retuned to #727277, #707075 and #6f6f74 (4.58, 4.72, 4.79:1 on #fafafa).

## 6. Limits

Dark values in the tokens reference were computed pair by pair but have not been seen on a device. Material component sizes (button 40 dp, text field 56 dp), the 48 dp target and the contrast figures were not read from Material pages. zh-TW values need a check on iOS Safari and Android Chrome with Traditional Chinese fonts.
