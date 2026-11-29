# Per-screen checklist (pass or fail)

Use the General rows on every screen, then the screen's own row. A row is machine- or screenshot-checkable; "needs a browser" means you cannot prove it from source alone, so say so in your report instead of claiming a pass.

## General (G1 to G7), every screen, light and (where it exists) dark

- G1 Every tappable element at least 44x44 CSS px (primary actions at least 48 px high); neighbours at least 8 px apart. Needs a browser to measure.
- G2 Text contrast at least 4.5:1; large text (at least 24 px regular or 18.66 px bold), meaningful icons, input borders and focus rings at least 3:1. Computable from the colour values.
- G3 Body at least 16 px, any text at least 12 px; no horizontal scroll at 375 px; nothing clipped at 200 % text size.
- G4 Layout shift at most 0.1: images have width and height or an aspect ratio; the first (LCP) image is not lazy.
- G5 Chinese paragraphs at most about 40 characters per line (`max-width` at most 40em), line height 1.7 for body (the SKILL.md rule 12 value).
- G6 Every control reachable by keyboard with a visible focus ring (3:1 against its neighbour); icon-only buttons have `aria-label`.
- G7 Under `prefers-reduced-motion: reduce` there is no movement; no single animation longer than 400 ms.

## Storefront (both the desktop tree and the `m-` phone tree)

| Screen | Pass conditions |
|---|---|
| Home / hero | Text over an image passes 4.5:1 (scrim or plate); exactly one solid primary call to action; hero height at most 80 % of the viewport so the first product area peeks in at 375x667; hero image has dimensions; tab bar at most 5 items, labels at most 4 characters |
| Product list / card | Two columns on a phone, three or four from 600 px, gap at least 12 px; whole card is one target of at least 44 px; fixed image ratio; price at least 16 px; name at most 2 lines with the full name reachable; filter and sort controls at least 44 px; loading skeleton has the final height; missing image shows the placeholder colour |
| Product page | Main image in the first screen; add-to-bag always reachable (buy bar) and at least 48 px high; option chips at least 44 px and the chosen one marked by more than colour (check mark or outline); an unchosen option does not hide the button: tapping it explains what is missing; stock and shipping notes at least 14 px; sold-out options disabled and labelled |
| Search | Search entry is prominent; the box keeps focus and caret while typing (`data-k`); filters at least 44 px; the active scope is visible and clearable; empty result names the query and offers clear-filters; the fallback note is visible when shown |
| Bag | Quantity buttons at least 44 px, 8 px apart; removal is undoable (message stays at least 4 s, proposal); subtotal, shipping, total aligned with a visible hierarchy; empty bag has a reason and a button back to products; checkout button at least 48 px and always reachable |
| Checkout | One column; every field has a visible label; field height at least 44 px (48 suggested); correct `autocomplete` and `inputmode` (phone tel, postcode numeric); email and phone validated on leaving the field; error under the field with cause and fix, 4.5:1, with an icon; submit locked while pending and shows progress; the last or most used payment method preselected; total including shipping visible throughout; at most 3 steps |
| Order status | State shown by text, icon and colour together; each stage has a date and time; a contact entry of at least 44 px; load failure has a retry button; no browser alert |
| Account (sign in, register, reset) | Visible labels; password has a show/hide toggle of at least 44 px; errors say the cause (never just "error"); primary button at least 48 px; no modal on load; no rating request in first visit or checkout |
| Empty and error states | Each has a specific title, one sentence of cause, one next-step button; loading failure differs from no data; never only an icon; no technical detail; offline or API failure shows a placeholder with a quiet notice |

## Admin

| Screen | Pass conditions |
|---|---|
| List / table | On a phone: cards, or a horizontal scroll with a frozen first column; row hit area at least 44 px (40 px only in dense mode with the whole row clickable); sort and filter controls at least 44 px; bulk-action bar fixed; empty table explained; numbers right-aligned with tabular numerals; total count shown with paging |
| Form | One column, label above the field; required not by colour alone; fixed save bar (`--savebar-h`) with an unsaved-changes note; leaving with unsaved edits asks first; errors in place and the first error focused; field height at least 44 px |
| Dialog | Specific title; at most 3 buttons; the destructive button names the action ("Delete product"), not "OK"; Esc and a close button work; focus stays inside and returns after closing; only irreversible actions use a confirmation; the fixed core warning is never defined, reworded or hidden by the design; built from ordinary elements and ARIA (the guard bans `<dialog>` and popover) |
| Dashboard | At most 4 key cards in the first screen; each has title, value (at least 24 px) and comparison period; charts not by colour alone (labels or patterns), 3:1; skeleton while loading; empty data explained; date range control at least 44 px |
| Design history (AI edit) | Keep the core-owned structure; any restyling only through tokens; pager buttons at least 44 px (existing `.dh-area .pager .btn`) |

## Report format

`item | pass / fail / not measured | evidence` (computed ratio, selector and value, or "needs a browser"). A fail is fixed before delivery or listed as an escalation.
