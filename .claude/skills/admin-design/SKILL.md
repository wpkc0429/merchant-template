---
name: admin-design
description: Operating manual for editing a merchant's ADMIN back-office DESIGN layer (admin/design/**: tokens.css, theme.css, copy.js, routes.js, views/, parts/, assets/) in this build-less admin app, using only the whitelisted ctx in admin/lib/public-api.json. Use when a merchant or developer asks to change the look, wording, layout, navigation, colours, logo or screens of the admin/back office (orders, products, categories, shipping, members, reports, team, login). Includes the branch-edit-check-preview-stop workflow, exact guard commands, common guard failures, and the rule to stop and escalate when a request needs a locked core change or a new ctx function. Not for the public storefront (use storefront-design), not for platform API work, not for onboarding a merchant.
---

# Admin design layer

You change how the back office LOOKS and READS. You cannot change what its buttons DO, who may use them, or how data is fetched: those are in the locked core and reach your code only through `ctx`. The complete operating manual is `admin/docs/DESIGN-LAYER.md` (single source of truth, written to be given to an agent verbatim). Read its sections 1 to 3 completely before editing; this skill is the short operating procedure around it.

All commands below run from `admin/` unless stated. From the repo root the equivalent scope entry is `node scripts/check-scope.mjs admin --base <ref>`. A **bundle** request (admin + storefront design layer together, branch `design/bundle-<id>`) is checked from the repo root with `node scripts/check-scope.mjs bundle --base <ref>` (both sites' design paths plus `sharedDesignPaths`, both site guards run); a plain admin session must not touch `public/**` or `DESIGN.md`. `DESIGN.md` is the brand base both sites share: `node scripts/check-design-md.mjs` (also run by every scope check) fails when `tokens.css` palette, `--r-*`, `--btn-r` or `--f-*` differ from it. Brand colours (`--accent`, `--brand-primary`) come from 品牌設定; fonts only from `fonts/packs.json` (empty by default).

## What you may edit (only these)

`admin/design/**`: `tokens.css` (CSS variables), `theme.css` (free CSS, loaded last), `copy.js` (all wording, data only, known keys only), `routes.js` (route id to view file, data only), `views/*.js` (one screen per file, `export default function (root, ctx)`), `parts/*.js` (shared pieces), `assets/` (images, icons; a woff2 only for a heading pack from `fonts/packs.json`, placed by a human). File limits and allowed types: DESIGN-LAYER.md section 2.

## Locked (never edit)

Everything else under `admin/` (`app.js`, `index.html`, `config*.js`, `styles.css`, `lib/`, `core/`, `ui/`, `vendor/`, `design-defaults/`, `scripts/`, `docs/`, `e2e/`), the storefront (`public/`, root `scripts/`), repo-root files. `lib/public-api.json` and `scripts/core.manifest.json` are core: never touch, never run `check-design.mjs --update`, `scripts/sync-core.mjs` or `scripts/new-merchant.mjs`. `template.json` (`sites.admin.designPaths`) lists exactly what you may edit.

## How to build or change a screen

- Use only `ctx` (names listed in `admin/lib/public-api.json`; semantics in DESIGN-LAYER.md section 4): `ctx.ui` to build DOM (`h(tag, attrs, ...children)` escapes text), `ctx.data` for reads, `ctx.actions` for writes (content editing: the core form builder `ctx.ui.contentForm` / `contentField`, `ctx.data.getContentDocument`, `ctx.actions.saveContentDocument` ...; see DESIGN-LAYER.md; the schema can only be dry-run by the design, `registerContentSchema()` is a core action behind a human confirmation: never try to bypass it), `ctx.t` / `ctx.can` / `ctx.format` / `ctx.logic` / `ctx.enums` / `ctx.auth` / `ctx.nav`.
- Import only other files under `design/` by relative path (the core's import map also makes any import outside `design/` fail at run time, D19). No `fetch`, storage, `window`/`document`, `innerHTML`, `eval`, external URLs (full list in section 6). The scan compares canonical values, so a banned name spelled with escapes, a string key (`ev["view"]`, `el["onclick"] = fn`), parentheses or `?.` is refused like the plain spelling (D17); no `dialog` / popover / `inert`, synthetic events or `.click()`, DOM traversal out of your own element, and no redeclaring or enumerating `ctx` (D12). The core dialogs live in closed shadow roots you cannot restyle, and the API client, token and core modules are sealed (D18, D19): never try to reach them. Sealing is not isolation; do not rely on it as permission to experiment.
- After an `await`, check `ctx.alive()`. Show errors with `ctx.ui.toast(ctx.errorMessage(e, {...}), "error")`.
- Irreversible actions already show the core's confirmation, and its **warning text is FIXED in the core** (`core/warnings.js`): a dialog is your editable `confirm.<id>.title`, `confirm.<id>.text` (a lead-in, may be empty) and button labels, plus the core's warning that is always rendered (`data-testid="confirm-warning"`). You cannot define, reword or remove the warning: `confirm.*.warning` keys and the old `confirm.*.message` keys of irreversible confirms are ignored (the guard prints a rename note), and CSS that hides or shrinks the dialog or the warning fails with `css/hides-dialog`. Styling it (colour, weight) is fine. Never build a replacement confirmation. Wanting a different warning is an escalation (a human core change).
- **`admin/styles.css` is LOCKED.** Customise only through `design/tokens.css` (variables) and `design/theme.css` (free CSS loaded last). If the look you need cannot be done with those, escalate; do not look for another way to change `styles.css`.
- **Strict CSP** (a deployment requirement: nginx sends `script-src 'self' 'sha256-<hash of the import map text in index.html>'; style-src 'self'; ...`: the hash is the ONLY extra token, it belongs to the core's import map (decision D19), and you never touch it): no inline scripts or styles, no external fonts/images/scripts, no `eval`. Fonts: body and UI text always use the system font stack; headings and brand text MAY use a self-hosted, subsetted woff2 heading pack (files under `design/assets/fonts/`), but only one listed in `fonts/packs.json` and chosen through `DESIGN.md` `fonts.heading` (a human places the file and its hash; the list ships empty; CSP-compatible, no font request to another origin; see `fonts/README.md`). Never add, generate, fetch or rename a font file yourself.
- **Settings screens are the core's (D31).** `/settings`, `/settings/payments`, `/settings/publish-hook` are drawn by the core and cannot be mapped, restyled beyond the tokens, or fed data: there is no `ctx` function for ECPay credentials, the publish hook or shop settings, on purpose (secrets never pass through design code). Never ask a merchant for real ECPay credentials or a hook URL, never write them anywhere. A shell that hard-codes the navigation must list the `settings` item (`ctx.nav.items`, copy key `nav.settings`). The only new function is `ctx.actions.adjustMemberPoints(memberId, {delta, reason})` (see `design-defaults/views/member-detail.js` for the pattern: parse the delta yourself, the core validates, confirms every time and never sends twice).
- Wording: change entries in `design/copy.js` (known keys only; fewer placeholders allowed, never new ones; max 600 chars). A new wording key is a core change.
- Permissions: a screen you cannot reach for a person is the core's decision; `ctx.can` only decides what to offer.
- Required form fields stay required because the core action validates them. Hiding a required field makes the form unsaveable; do not remove title, slug or SKU fields.

Worked examples (colour change, rename a label, hide a field, reorder nav, restyle, table view, dashboard widget): DESIGN-LAYER.md section 9 and `references/examples.md`.

## Workflow

1. Read the request. Needs a core change or a `ctx` function that does not exist? Go to **Escalate** now.
2. `BASE=$(git rev-parse HEAD)`; branch `design/admin-<short-request-name>` (the `design/admin-` prefix selects the scope check in CI). Never work on `main`.
3. Smallest change first: tokens, then `copy.js`, then `theme.css`, then a view.
4. Run the gate after every meaningful edit (and always before presenting):
   ```bash
   cd admin
   node scripts/check-design.mjs --base "$BASE"      # exit 0 ok / 1 violations / 2 usage error
   cd .. && node scripts/check-scope.mjs admin --base "$BASE"   # same gate plus a repo-wide scope check
   ```
   Fix every reported line, re-run. Without `--base` the scope check is skipped, so use it. Exit 2 means nothing was judged (bad ref, unreadable checkout).
5. Preview (details in `references/workflow.md`): `node scripts/serve.mjs --proxy <throwaway API>` and open `http://localhost:3001`. Look for `[design]` console warnings (a refused entry or a fallback to the built-in screen). Check 390 px and 1280 px, no horizontal scroll, and sign in as an owner and as a staff member when navigation or permissions are involved.
6. **Stop.** Report the changed files, a plain-language summary, the guard output, how to preview, and any limits. Wait for the merchant's approval. You never merge, push, deploy, or open a PR yourself.

## The design history screens (v0.5.0)

`views/design-history.js` (/design) and `views/design-request.js` (/design/:id), with `parts/design-history-parts.js` and the nav item "設計歷史", are ordinary design-layer screens: restyle or rearrange them freely (details and rules: `docs/DESIGN-LAYER.md` section 4, "The design history screens"). Keep the two regions ("what the service claims (not verified by the platform)" and "platform record") labelled and apart, render every prompt, name and path as text, keep buttons behind `can()`, and never draw your own approve or reject: `ctx.actions.openDesignReview` is the only way and its dialog is core. Likewise the owner's confirm of an escalated `needs_confirmation` request is `ctx.actions.openEscalationConfirm(id)` (core-drawn dialog; never draw your own), and asking the AI for a change happens on the **core-owned page `#/design/new`** (no route id, no ctx function, no copy key: link to it with a plain `<a href="#/design/new">` for the owner only, never send text to the service yourself). `ctx.data.watchDesignRequest(id, {onChange, alive})` keeps a request screen fresh (no timers of your own). A preview host sets `ctx.route.state.readOnly`: leave actions out there. A merchant design that predates v0.5.0 adopts these screens by copying the two views, the part, the routes `design` and `designRequest`, the `dh.*` and `nav.design` copy keys and the theme.css block from `admin/design-defaults/`.

## UIUX rules (D33)

Touch targets, WCAG AA contrast, type scale, zh-TW typography, dark role set, states and the per-screen checklist (list, form, dialog, dashboard) are in `.claude/skills/uiux-design`. Read it before changing tokens, theme or any view, and report against its checklist. `node scripts/check-uiux.mjs` (run from the repo root; D34/D38) enforces the contrast pairs and warns about the lint items, the rest you check yourself; the core-owned dialogs and `admin/styles.css` stay out of reach.

## Escalate (say so and stop; never work around)

- Adding a function or action to `ctx`, a new copy key, or any other locked-core change: that is a human-reviewed core change (`.claude/skills/core-change`). Only a human runs `check-design.mjs --update`; you never do.
- A new data field, a new action or any behaviour change (a new button that does something new, a different state rule, different validation, new permission logic): needs a new `ctx` function, which is a core change for a human (`core/`, `lib/public-api.json`, `check-design.mjs --update`, DESIGN-LAYER.md).
- Anything outside `admin/design/**`, a new route or URL, a new dependency or build step, an external script/font/image URL, tracking.
- Showing data the person lacks permission for.
- Anything that would weaken a confirmation, the guard, or the CSP.

Reply: what is needed, why it is core, the smallest proposal for a developer, and what you can do within the design layer now. Template in `references/workflow.md`. Nothing is edited when you escalate.

## Files

- `references/workflow.md` - branch, preview, role checks, hand-off report, escalation template, reset to defaults
- `references/guard-failures.md` - real guard messages and the fix for each
- `references/examples.md` - extra worked examples and escalation cases beyond DESIGN-LAYER.md

Single sources of truth, read them rather than relying on memory: `admin/docs/DESIGN-LAYER.md`, `admin/lib/public-api.json`, `admin/CLAUDE.md`, `admin/README.md`, `admin/docs/AI-EDIT-SERVICE-NOTES.md`, `docs/DECISIONS.md`, `admin/scripts/check-design.mjs` (header documents flags and exit codes).
