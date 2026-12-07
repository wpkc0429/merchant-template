# Design blocks and recipes (ecommerce pack)

A small library of pure HTML and CSS blocks to pick from, so a session does not invent every section from nothing. Reference material only: nothing here is applied to the template, and it widens nothing you may edit (design paths only). Pick blocks, adapt the markup into the `app.js` view strings (always through `esc()`), paste the CSS into `public/styles.css`, and let the shop's `DESIGN.md` tokens decide the look. Style archetypes that choose WHICH blocks and token values: `archetypes-and-palettes.md`. Ecommerce only; other site types are not covered here.

Why blocks: the same block under two different `DESIGN.md` token sets looks like two different shops, and a block that already passes the rules lifts the floor. A block is a starting point: change proportions and copy to the shop's real content. Do not paste a block unchanged on every page (anti-generic list, `process.md` section 4).

## Rules every block follows (check these again when you adapt one)

- Colours come from `:root` tokens only. The blocks use `--paper`, `--ink`, `--ink-soft`, `--muted`, `--accent`, `--band`, `--line-4`, `--placeholder`, `--error`. Text pairs used: ink, ink-soft and muted on paper (5.7:1 or more with the default palette); ink-soft (not muted) on `--band`; paper on ink and paper on accent for buttons (6.5:1 or more). Never put text on a photo without a plate; these blocks put text beside or under the image, never over it.
- Sizes from the scale. The blocks assume the small token set below (taken from `tokens-proposal.md`); add it to `:root` once, with the same names, and do not repeat values inside components. Tokens such as `--sp-*`, `--fs-*`, `--r-full`, `--outline`, `--tap-*` and the `--elev-*` depth levels exist only in this prerequisite block or in `tokens-proposal.md`, NOT in the default stylesheet: add each one before you use it.
- Class names: never name a BEM modifier after a palette role (`paper`, `card`, `ink`, `ink-soft`, `muted`, `accent`, `brand-primary`, `error`, `ok`, `warn`) followed by a pseudo-class or a colon-like pattern (for example `.b-btn--accent:hover`): the brand-base guard `check-design-md.mjs` text-scans for `--<role>:` and reads that selector as a declaration of a governed token. Name modifiers by purpose (`--cta`, `--quiet`).
- Targets: every link, button, summary and field is at least 44 px high (`--tap-min`); the one primary action per block is 48 px (`--tap-primary`); neighbours are at least 8 px apart (`--sp-2`).
- Focus ring: 3:1 against its neighbour; `--outline` is a solid 3:1 border colour for input borders.
- No `!important`, no `letter-spacing`, no blur, no external asset, no inline script, no `<style>` element. Motion is limited to colour and opacity changes of 200 ms or less and is switched off by the reduced-motion rule below.
- One `<h1>` per route (the guard counts literals): the hero block carries it, every other block uses `<h2>`.
- Class names start with `b-` so they cannot collide with the existing CSS. Both layouts exist on the storefront (desktop tree and `m-` tree): put the block in the tree(s) the screen uses; the CSS below is mobile first and works in both widths, but the markup goes into each tree separately.
- Images: always `width`, `height` (or `aspect-ratio`), `alt` (empty only when decorative), `loading="lazy"` except the first (LCP) image, and a `--placeholder` background so a missing image still looks intended.
- Verify the render (375 and 1280 px, 200 % zoom, tab walk) and run `node scripts/check-uiux.mjs`: a block that looks right in this file is not proof for your page.

## Prerequisite tokens and base (add once to the design CSS)

```css
:root {
  --sp-1: .25rem; --sp-2: .5rem; --sp-3: .75rem; --sp-4: 1rem;
  --sp-5: 1.5rem; --sp-6: 2rem; --sp-7: 3rem; --sp-8: 4rem;
  --fs-sm: .875rem; --fs-base: 1rem; --fs-md: 1.125rem; --fs-lg: 1.375rem; --fs-xl: 1.75rem; --fs-2xl: 2.25rem;
  --lh-body: 1.7; --lh-head: 1.4; --measure: 38em;
  --tap-min: 44px; --tap-primary: 48px;
  --r-full: 9999px;
  --outline: #7c7c81; /* solid border colour: at least 3:1 on the default paper, card and band (3.6 to 4.0) and on the five archetype papers (3.6 to 4.2); re-derive along lightness for another paper or band */
  --dur-fast: 150ms;
}
@media (prefers-reduced-motion: reduce) { :root { --dur-fast: 0ms; } }

.b-wrap { max-width: var(--shell); margin-inline: auto; padding-inline: var(--sp-4); }
.b-section { padding-block: var(--sp-7); }
.b-section--band { background: var(--band); }
.b-h { margin: 0 0 var(--sp-4); font-size: var(--fs-xl); line-height: var(--lh-head); text-wrap: balance; }
.b-p { margin: 0 0 var(--sp-4); max-width: var(--measure); line-height: var(--lh-body); color: var(--ink-soft); text-wrap: pretty; }
.b-btn {
  display: inline-flex; align-items: center; justify-content: center;
  min-height: var(--tap-primary); padding-inline: var(--sp-5);
  border-radius: var(--btn-r); border: 1px solid var(--ink);
  background: var(--ink); color: var(--paper); font: inherit; font-weight: 500; text-decoration: none;
  transition: background-color var(--dur-fast), color var(--dur-fast);
}
.b-btn:hover { background: var(--ink-soft); }
.b-btn:active { background: var(--ink); }
.b-btn:disabled { background: var(--band); color: var(--muted); border-color: var(--line-4); }
.b-btn--cta { background: var(--accent); border-color: var(--accent); }
.b-btn--cta:hover { background: var(--ink); border-color: var(--ink); }
.b-link { display: inline-flex; align-items: center; min-height: var(--tap-min); color: var(--ink); text-underline-offset: .2em; }
.b-btn:focus-visible, .b-link:focus-visible, .b-card:focus-visible, .b-wall__tile:focus-visible, .b-faq summary:focus-visible, .b-field input:focus-visible {
  outline: 3px solid var(--accent); outline-offset: 2px;
}
.b-img { display: block; width: 100%; height: auto; background: var(--placeholder); object-fit: cover; }
@media (min-width: 720px) { .b-wrap { padding-inline: var(--gutter); } .b-section { padding-block: var(--sp-8); } .b-h { font-size: var(--fs-2xl); } }
```

If the shop's accent is replaced, `--accent` text and the paper-on-accent pair must still pass: `check-uiux.mjs` covers the declared pairs; compute any new ones.

## Block 1. Asymmetric hero (home; carries the one `<h1>`)

Use when: the shop has one strong product or scene photo and wants a confident first screen. Variance 5 to 8. Text sits beside the photo (never over it), left-aligned, one primary action.

```html
<section class="b-section b-hero">
  <div class="b-wrap b-hero__grid">
    <div class="b-hero__copy">
      <h1 class="b-h b-hero__title">{{title: what the shop sells, in its own words}}</h1>
      <p class="b-p">{{one sentence of real fact: material, origin, lead time}}</p>
      <a class="b-btn" href="#/shop">{{verb + object, e.g. See the new arrivals}}</a>
    </div>
    <img class="b-img b-hero__img" src="{{image}}" width="1200" height="1500" alt="{{what is in the photo}}">
  </div>
</section>
```
```css
.b-hero__grid { display: grid; gap: var(--sp-5); align-items: end; }
.b-hero__img { aspect-ratio: 4 / 5; border-radius: var(--r-lg); }
.b-hero__title { font-size: var(--fs-2xl); }
@media (min-width: 720px) {
  .b-hero__grid { grid-template-columns: 5fr 7fr; gap: var(--sp-7); }
  .b-hero__copy { padding-bottom: var(--sp-6); }
  .b-hero__img { aspect-ratio: 5 / 6; }
}
```
Checks: hero at most 80 % of the viewport at 375x667 so the next section peeks in (screen-checklist, Home); the image is the LCP image (not lazy); title at most about two lines at 375 px.

## Block 2. Minimal product card (list and featured rows)

Use when: the product photo is the content. Whole card is one link, fixed image ratio, no hover bounce, price in tabular numerals. Do not stack badges.

```html
<a class="b-card" href="#/product/{{slug}}">
  <img class="b-img b-card__img" src="{{thumb}}" width="600" height="750" alt="" loading="lazy">
  <span class="b-card__name">{{name}}</span>
  <span class="b-card__price">{{money(price)}}</span>
</a>
```
```css
.b-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: var(--sp-4) var(--sp-3); }
@media (min-width: 720px) { .b-grid { grid-template-columns: repeat(4, 1fr); gap: var(--sp-6) var(--sp-4); } }
.b-card { display: block; min-height: var(--tap-min); color: var(--ink); text-decoration: none; }
.b-card__img { aspect-ratio: 4 / 5; border-radius: var(--r-md); }
.b-card__name {
  display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
  margin-top: var(--sp-2); font-size: var(--fs-base); line-height: var(--lh-head);
}
.b-card__price { display: block; margin-top: var(--sp-1); color: var(--ink-soft); font-variant-numeric: tabular-nums; }
.b-card:hover .b-card__name { text-decoration: underline; text-underline-offset: .2em; }
```
Checks: the image is decorative (`alt=""`) because the name is the link text; if the name can be cut at two lines, keep the full name reachable (`title` is not enough; the product page has it). The card is a link, so a favourite control must not nest inside it unless the existing `<span data-act="fav">` pattern is used (repo CLAUDE.md).

## Block 3. Featured category wall (home)

Use when: the shop has three to five clear categories. One large tile and smaller ones break the equal-card habit. The label sits on a solid plate under or beside the image, so no text is over a photo.

```html
<section class="b-section">
  <div class="b-wrap">
    <h2 class="b-h">{{section title}}</h2>
    <div class="b-wall">
      <a class="b-wall__tile b-wall__tile--lead" href="#/shop/{{slug}}">
        <img class="b-img" src="{{image}}" width="900" height="1100" alt="" loading="lazy">
        <span class="b-wall__label">{{category name}}</span>
      </a>
      <!-- repeat: 2 to 4 more b-wall__tile -->
    </div>
  </div>
</section>
```
```css
.b-wall { display: grid; grid-template-columns: 1fr 1fr; gap: var(--sp-3); }
.b-wall__tile { display: flex; flex-direction: column; min-height: var(--tap-min); color: var(--ink); text-decoration: none; background: var(--band); border-radius: var(--r-md); overflow: hidden; }
.b-wall__tile .b-img { aspect-ratio: 1 / 1; }
.b-wall__tile--lead { grid-column: 1 / -1; }
.b-wall__tile--lead .b-img { aspect-ratio: 16 / 10; }
.b-wall__label { padding: var(--sp-3) var(--sp-4); min-height: var(--tap-min); display: flex; align-items: center; font-weight: 500; }
@media (min-width: 720px) {
  .b-wall { grid-template-columns: repeat(4, 1fr); grid-auto-rows: auto; }
  .b-wall__tile--lead { grid-column: span 2; grid-row: span 2; }
  .b-wall__tile--lead .b-img { aspect-ratio: auto; flex: 1; min-height: 0; }
}
```
Text on the band is ink (not muted). Hide categories with no products (repo CLAUDE.md).

## Block 4. Spec table (product page)

Use when: the product has measurable facts (size, material, weight, care). Hairlines, no zebra stripes, label column muted-but-passing. It is a real `<table>` so a screen reader reads pairs.

```html
<table class="b-spec">
  <caption class="b-spec__cap">{{Specifications}}</caption>
  <tbody>
    <tr><th scope="row">{{label}}</th><td>{{value}}</td></tr>
  </tbody>
</table>
```
```css
.b-spec { width: 100%; border-collapse: collapse; font-size: var(--fs-base); }
.b-spec__cap { text-align: left; font-size: var(--fs-md); font-weight: 500; padding-bottom: var(--sp-3); }
.b-spec th, .b-spec td { padding: var(--sp-3) 0; border-top: 1px solid var(--line-4); text-align: left; vertical-align: top; line-height: var(--lh-body); }
.b-spec th { width: 36%; padding-right: var(--sp-4); color: var(--muted); font-weight: 400; }
.b-spec td { color: var(--ink); font-variant-numeric: tabular-nums; }
.b-spec tr:last-child th, .b-spec tr:last-child td { border-bottom: 1px solid var(--line-4); }
```
Keep a number and its unit together (`white-space: nowrap` in the value text). Missing data: omit the row; never show an empty value.

## Block 5. Brand story block (home teaser or story page)

Use when: the shop has a real story (maker, origin, method). Large quiet text on a readable measure, an optional image with a caption; no stock-photo faces. Expressive area: free to be bold in type and whitespace, but the call to action stays one.

```html
<section class="b-section b-section--band">
  <div class="b-wrap b-story">
    <div class="b-story__text">
      <h2 class="b-h">{{one claim that is true and specific}}</h2>
      <p class="b-p">{{two or three short paragraphs of real facts}}</p>
      <a class="b-link" href="#/story">{{Read how we make it}}</a>
    </div>
    <figure class="b-story__fig">
      <img class="b-img" src="{{image}}" width="900" height="1125" alt="{{what the photo shows}}" loading="lazy">
      <figcaption class="b-story__cap">{{caption: place, date or person}}</figcaption>
    </figure>
  </div>
</section>
```
```css
.b-story { display: grid; gap: var(--sp-5); align-items: center; }
.b-story__fig { margin: 0; }
.b-story__fig .b-img { aspect-ratio: 4 / 5; border-radius: var(--r-lg); }
.b-story__cap { margin-top: var(--sp-2); font-size: var(--fs-sm); color: var(--ink-soft); }
@media (min-width: 720px) { .b-story { grid-template-columns: 6fr 5fr; gap: var(--sp-8); } .b-story__fig { order: -1; } }
```
Text on the band uses ink and ink-soft only (muted is about 5.2:1 on the default band and 4.97 on the warm-living one: allowed, but keep it for small notes).

## Block 6. FAQ (shipping, returns, care)

Use when: the shop has recurring questions. Native `<details>`: no script, keyboard and screen reader work, 44 px summary, the open state is shown by a text sign, not colour alone.

```html
<section class="b-section">
  <div class="b-wrap b-faq">
    <h2 class="b-h">{{Questions we get most}}</h2>
    <details><summary>{{question}}</summary><p class="b-p">{{answer: concrete, with numbers}}</p></details>
    <!-- repeat -->
  </div>
</section>
```
```css
.b-faq { max-width: 46rem; }
.b-faq details { border-top: 1px solid var(--line-4); }
.b-faq details + details { margin-top: var(--sp-2); } /* closed summaries are neighbouring targets: keep them 8 px apart */
.b-faq details:last-of-type { border-bottom: 1px solid var(--line-4); }
.b-faq summary {
  display: flex; align-items: center; justify-content: space-between; gap: var(--sp-4);
  min-height: var(--tap-min); padding-block: var(--sp-3); cursor: pointer; list-style: none; font-weight: 500;
}
.b-faq summary::-webkit-details-marker { display: none; }
.b-faq summary::after { content: "+"; font-size: var(--fs-lg); line-height: 1; }
.b-faq details[open] summary::after { content: "\2212"; }
.b-faq .b-p { padding-bottom: var(--sp-3); margin: 0; }
```

## Block 7. Buy box (product page, next to the price)

Use when: the shopper decides. Baymard-style: price, the choice, shipping and arrival visible right at the button, one 48 px primary action, stock stated in words. The existing buy bar and option chips keep their behaviour (`data-act`, `data-k`); this block is the visual shape only.

```html
<div class="b-buy">
  <p class="b-buy__price">{{money(price)}}</p>
  <p class="b-buy__note">{{Ships in 2 working days. Free shipping over {{threshold}}.}}</p>
  <!-- option chips and quantity from the existing view go here -->
  <button class="b-btn b-btn--cta b-buy__cta" type="button" data-act="addCurrent">{{Add to bag}}</button>
  <p class="b-buy__stock">{{In stock | Only 3 left | Sold out}}</p>
</div>
```
```css
.b-buy { display: grid; gap: var(--sp-3); }
.b-buy__price { margin: 0; font-size: var(--fs-xl); font-variant-numeric: tabular-nums; }
.b-buy__note, .b-buy__stock { margin: 0; font-size: var(--fs-sm); color: var(--ink-soft); line-height: var(--lh-body); }
.b-buy__cta { width: 100%; }
```
Checks: option chips are at least 44 px with a check mark or outline for the chosen one; tapping the button with no option chosen explains what is missing (it is not disabled in advance); shipping facts come from the shop's real data, never invented.

## Block 8. Service strip (shipping, returns, payment, one line each)

Use when: reassurance is real and short. Text only, no decorative icons; not a row of three equal marketing cards.

```html
<ul class="b-strip">
  <li><strong>{{Shipping}}</strong> {{fact}}</li>
  <li><strong>{{Returns}}</strong> {{fact}}</li>
  <li><strong>{{Payment}}</strong> {{fact}}</li>
</ul>
```
```css
.b-strip { list-style: none; margin: 0; padding: var(--sp-4) var(--sp-4); display: grid; gap: var(--sp-3); background: var(--band); border-radius: var(--r-md); color: var(--ink-soft); line-height: var(--lh-body); }
.b-strip strong { color: var(--ink); font-weight: 500; margin-right: var(--sp-2); }
@media (min-width: 720px) { .b-strip { grid-template-columns: repeat(3, 1fr); gap: var(--sp-5); padding: var(--sp-5); } }
```

## Block 9. Email sign-up (footer or home)

Use when: the shop sends something real. Visible label, 44 px field with a 3:1 border, error under the field with cause and fix, submit locked only while pending. Wiring as the template already does it (`public/app.js`, newsletter): the field carries `data-k` and `data-act="input:email"` (the input handler falls through for it, the value lives in `state.email`), the form carries `data-submit="subscribe"` (the delegated submit handler calls `actions.subscribe`, and the core cancels the native submit), and the message is the existing `role="status"` line fed by `state.emailMsg`. A new form needs its own action added to `actions` and its own `state` keys: that is a design-layer change in `app.js`, not something this block does.

```html
<form class="b-signup" data-submit="subscribe" novalidate>
  <div class="b-field">
    <label for="b-email">{{Email}}</label>
    <input id="b-email" name="email" type="email" inputmode="email" autocomplete="email" data-k="email" data-act="input:email" value="{{esc(state.email)}}">
    <p class="b-field__err" role="status">{{esc(state.emailMsg): cause and fix, empty when fine}}</p>
  </div>
  <button class="b-btn" type="submit">{{Subscribe to monthly notes}}</button>
</form>
```
```css
.b-signup { display: grid; gap: var(--sp-3); max-width: 28rem; }
.b-field { display: grid; gap: var(--sp-1); }
.b-field label { font-size: var(--fs-sm); color: var(--ink-soft); }
.b-field input { min-height: var(--tap-min); padding-inline: var(--sp-3); border: 1px solid var(--outline); border-radius: var(--r-sm); background: var(--paper); color: var(--ink); font: inherit; }
.b-field__err { margin: 0; color: var(--error); font-size: var(--fs-sm); }
.b-field__err:empty { display: none; }
@media (min-width: 720px) { .b-signup { grid-template-columns: 1fr auto; align-items: end; max-width: 36rem; } .b-field { grid-column: 1; } }
```
An error also needs text (not colour alone): the message text is the cue; add an icon only if it carries meaning.

## Recipes: which blocks, in which order (pick one per archetype)

A recipe is a page plan for the expressive screens; the conversion screens (list, product, bag, checkout) stay plain in every recipe. Combine with the archetype's tokens (`archetypes-and-palettes.md`).

| Recipe | Archetype | Home order | Product page | Notes |
|---|---|---|---|---|
| R1 Editorial | quiet-editorial | Hero (asymmetric) -> Story -> Category wall (3) -> Product row (4 cards) -> Service strip | Photo, Buy box, Spec table, FAQ | Generous space, one accent, headings may use the pack |
| R2 Calm living | warm-living | Hero -> Product row -> Story -> FAQ | Photo, Buy box, Spec table | Soft radius, photos on a matching surface |
| R3 Crisp catalogue | urban-crisp | Hero (compact) -> Category wall (4) -> Product grid -> Service strip | Buy box first, Spec table, FAQ | 1 px lines, no shadow, tabular numbers prominent |
| R4 Handmade | handmade-warm | Story first -> Hero -> Product row -> Sign-up | Photo, Buy box, Story snippet, Spec table | Real maker facts only; captions with place or person |
| R5 Lively market | lively-market | Hero (compact) -> Product grid (6 to 8) -> Category wall -> Service strip -> Sign-up | Buy box, Spec table | Dense; promo text is a real fact (price, deadline), never a vague badge |

Per-page rule for all recipes: expressive area (home, story) takes the archetype's variance; transactional area (list, product, bag, checkout) is the same quiet, clear layout in every recipe: one primary action, price and shipping visible, no motion beyond state colour.

## Adding a block to this library

A new block needs: use-when line, HTML with placeholders, CSS using only tokens (add a token first if a value is missing), the contrast pairs it uses with ratios, the target sizes, and the checks it needs on a render. Keep it pure HTML and CSS: no script, no font, no image asset, no external URL.
