# Design process: brief, one slice, self-critique, rendered check (decision D35)

Method for design-layer work, in our own words. It adds a way of working to the rules in `SKILL.md`; it never loosens a MUST and never widens what you may edit. A source of ideas is named in `docs/DECISIONS.md` D35 only; nothing here is copied code or text.

## 1. Brief first, then ONE slice

Before you change anything, write a brief of at most 15 lines in your report:

- who the shopper is and what the screen is for (one sentence);
- ONE main rule that the whole look follows (for example "one accent, used only for the primary action");
- ONE deliberate contrast (for example "large quiet product photo against small dense price text");
- which tokens you will change and which you will leave alone;
- what you will NOT touch (locked core, checkout, copy keys).

Then build one slice first: the first screen, or the core action (find, add to bag, reach checkout), or one state (empty bag). Check it against section 3, show it, and only then extend to the rest. "Show it" adds no extra approval stop: report it at the normal stop point of the storefront-design or admin-design flow, then continue as that flow allows. A whole-site redesign in one pass hides mistakes; one slice makes a mistake cheap. Commerce checkout stays first: a change that makes the path to checkout longer, slower or less clear is rejected whatever it looks like.

## 2. Four self-critique questions

Ask them of the rendered slice (not of the code) and write one line of answer for each:

1. **Visual anchor.** Where does the eye land first, and is that the thing the shopper needs (product, price, primary action)? If two things compete, demote one.
2. **Rhythm.** Do spacing and size change in a pattern from the scale (tight inside a group, loose between groups), or is everything evenly spaced and equally loud?
3. **Anti-generic ("AI tell") check.** Walk the list in section 4. Anything that could sit unchanged on any other shop's page is a candidate to change or cut.
4. **Five-second task.** Could a first-time shopper finish the core task (find a product, add it, start checkout) in about five seconds, without reading help text? If you cannot show this from the render, say it is unverified.

## 3. Rendered-frame screening (verify against what you actually saw)

Take the checks on a rendered page, not from the source. Frames: desktop 1280x800 and a phone width (375 px); light and, where dark values exist, dark (the storefront has no dark values yet: they are reserved, so storefront screening is light-only until the owner enables dark); once with `prefers-reduced-motion: reduce`. Look for:

- horizontal overflow (page wider than the viewport) and clipped or cut-off text, including at 200 % text zoom;
- text overlapping text, or fixed chrome (header, tab bar, banner, sticky bar) covering content or the focused element;
- hidden or invisible focus: tab through roughly the first 60 stops and confirm each shows a visible ring and is not trapped or lost behind chrome;
- the state of the primary action at every size (reachable, at least 48 px high, not covered).

Rules for the report:

- Every conclusion rests on a screenshot or a measurement you actually took (a computed size, a ratio, a scroll width). Name it.
- Say plainly what you could not verify (no browser, one theme only, no real data, a state you could not reach). "Not verified" is an acceptable answer; an invented pass is not.
- Run `node scripts/check-uiux.mjs` and quote it beside your own numbers. A green guard means the declared token table passes, not that the page does.

## 4. Anti-generic list for merchant storefronts

Treat each item as a prompt to look again, not as a ban on a plain design:

- Fake or placeholder data on a finished screen: lorem ipsum, "Product 1", stock-looking names, invented reviews or counts. Use the shop's real catalogue and copy keys.
- Purple or blue glow gradients, neon shadows and glass blur used as decoration with no job.
- The same equal card repeated everywhere (equal size, equal weight, equal radius). Vary scale where the content differs in importance.
- Everything centred. Left-aligned text with a clear edge reads faster in zh-TW and in price lists.
- The default-font look: the system stack with no hierarchy. Body is always the system font; build hierarchy from size, weight (400 and up), spacing and colour roles. Headings may use a heading pack only if one is listed in `fonts/packs.json` and chosen in `DESIGN.md` `fonts.heading`; do not ask for any other named web font.
- Decoration that does not carry meaning: icons beside every line, emoji as bullets, stacked badges.
- A brand colour used everywhere, so nothing is the one important thing.

## 5. States and motion

For every screen or control you touch, confirm each of these exists and looks intended: default, loading (placeholder at once, spinner only after about 1 s), empty, error (what happened, one sentence of cause, one next step), and denied or offline (what is blocked and what the shopper can still do). Reduced motion is a requirement: with `prefers-reduced-motion: reduce` nothing slides, scales or loops, and the state change is still understandable without the motion.

Capability is not authorization. That a browser, a script or an API CAN do something (upload a photo, call a service, generate an image, send a message, spend money) is never a reason to do it. Anything that uploads data, calls a paid or external service, or costs money needs an explicit owner decision; the design layer does not add one.

## 6. Polish pass (after the slice is correct, before you report)

Run this once the slice passes sections 2 and 3, and fix what it finds. It checks craft, not function: it never loosens a MUST and never widens what you may edit (design paths only; a finding in a locked file is reported, not fixed). Report findings in `file:line` form, one per line, grouped by the headings below, for example `public/styles.css:412 .hero h1 wraps to a one-word last line: add text-wrap: balance`. A group with no finding says "none found"; a check you could not run says "not verified" (no invented passes). Make only the fixes that stay inside the smallest change you were asked for; list the rest as suggestions.

1. **Headings and text wrapping.** No one-word last line (orphan) in any heading or short paragraph at 375 px and 1280 px: `text-wrap: balance` on headings, `text-wrap: pretty` on short paragraphs (progressive enhancement: ignored where unsupported, so check the render); never fix it with a hard `<br>` or non-breaking spaces in zh-TW. A number and its unit stay together (`white-space: nowrap` on a price or "30 ml"); prices and counts use tabular numerals; truncated text uses the real ellipsis character, not three dots, and its full text stays reachable.
2. **Radius and border language.** One radius system: every radius is `--r-sm`, `--r-md`, `--r-lg`, `--btn-r` or `--r-full` (only after you add it from `tokens-proposal.md`; the default stylesheet has none); a nested shape has a smaller radius than its parent; one border treatment (hairline token or none) per surface type; shadows only from the depth tokens; no component mixes pill and square corners with its siblings. Search the design CSS for `border-radius:` values that are not a token and for raw colours outside `:root`.
3. **Spacing rhythm.** Spacing values come from the scale; space inside a group is clearly tighter than space between groups (about 1 : 2 or more); section gaps are not all equal; the same kind of element has the same gap everywhere; nothing is off by a pixel against its neighbour at the grid edge.
4. **Forms and interaction details.** Do not disable the submit button before the user tries: lock it only while the request is pending, and say what is missing when it is pressed. Do not block or rewrite keystrokes; give feedback as the user types or on leaving the field. Every error names the cause and the fix and sits under its field. Visible hover, focus-visible, pressed and disabled states on every control, with the focus ring never clipped by `overflow: hidden`. Shareable state (filter, sort, search, selected variant) is reflected in the URL hash where the storefront already does so; links are real links and buttons are real buttons. A sticky bar does not cover the focused field.
5. **Copy, de-AI.** Cut empty filler ("Welcome to our store", "Discover the magic of", "elevate your", "seamless", "curated just for you"), decorative pill labels that say nothing, exclamation marks, emoji bullets, and sentences that could sit on any shop. Prefer the shop's real facts: material, size, origin, lead time, price, shipping. A heading says what the thing is; a button says what happens (verb plus object). Check zh-TW punctuation (full-width inside Chinese sentences) and one term per thing across screens.
6. **Imagery fit.** A product photo has no hard white box on a tinted surface (use a surface that matches the photo background, or a thin border), a fixed aspect ratio with `object-fit`, a placeholder colour, and `width` and `height` set. Text over a photo has a scrim or plate that passes 4.5:1.
7. **Close out.** Re-run `node scripts/check-uiux.mjs` (the warning count must not rise) and the normal guards, then list: findings fixed, findings left (with `file:line`), and anything not verified.

## 7. What we deliberately do NOT adopt, and why

| Not adopted | Why |
| --- | --- |
| External CDN animation libraries, web fonts or any asset from another origin | The content security policy is strict and human-owned: no external hosts, CDNs or fonts. Everything is local; body is the system font and headings use only a self-hosted pack from `fonts/packs.json`. |
| WebGL or canvas 3D scenes | Heavy, hard to make accessible, bad on low-end phones, and it competes with the checkout path. |
| Smooth-scroll hijacking (replacing native scrolling) | Breaks native scroll, keyboard, find-in-page and reduced motion; adds a script to a locked core page. |
| Heavy multi-trigger or scroll-scrubbed animation | Motion is at most 400 ms, never blocks input, and never runs on frequent actions (MUST 7). |
| Paid or external generation APIs (images, copy, video) | No paid or external API in the design layer (section 5); costs and data leaving the shop are owner decisions. |
| Redesigning the whole site in one pass | Checkout comes first and the core is locked; we work in slices (section 1). |

If a request needs one of these, stop and tell the owner (see Escalate in `SKILL.md`).
