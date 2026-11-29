# Checklists: intake, sites, verification, go-live, rollback

Tick items in a run log (a scratch file outside the repos, no secrets). Mark each item A (agent), H (human operator), O (owner).

## Intake (step 0)

- [ ] Shop display name; owner email (kept out of files); the storefront is always headless, created from the merchant template (ADR 0001: there is no platform-hosted option; applications arrive through the public endpoint and are reviewed in the platform admin view "開店申請"; the website form itself is not built yet, see the platform repo `docs/deploy/platform-website-api-notes.md`). If the shop comes from an application, approving it already performed step 2 (shop under review, owner account); copy the one-time `setup_url` at approval, it is never shown again.
- [ ] Hostnames decided: storefront (`shop.example.com`), the merchant's admin (`admin.shop.example.com`), whether images share the platform image domain.
- [ ] ECPay: merchant has an account; stage credentials first; the owner enters them on `/settings/payments` in the admin (template v0.6.0+, never an agent; the screen shows only "set / not set" for HashKey and HashIV and the read-only environment with the production blockers).
- [ ] Target API: local throwaway, staging or production; who holds the platform token and through which route (platform admin domain behind Access).
- [ ] Catalogue source (list of products, SKUs, prices as integers, stock, images in JPEG/PNG/WebP), shipping methods and fees, tiers (name, min points, discount percent).
- [ ] Branch plan: storefront and admin work happens on a branch; nothing is pushed to `main` without the operator.

## Storefront site from the template (step 11)

A human (or the agent with the operator's go-ahead) creates the merchant repo from the template checkout: `node scripts/new-merchant.mjs <dir> --name "<Shop name>" --slug <slug> [--api-base <url>] [--publishable-key <pk_...>] [--site-url <storefront origin>] [--admin-origin <admin origin>]`. It sets the brand in the storefront and admin metadata and copy, writes `config.js` when the values are given, re-locks the hash manifests and makes the initial commit (no remote, no push). Then, in the new repo:

- [ ] Replace brand content only in the design layer: `public/content.js` (copy), `public/assets/**`, `public/styles.css`, `public/index.html` (title, og tags with the merchant's absolute URLs).
- [ ] Connect to the platform: `public/config.js` holds `apiBase` and `publishableKey`. It is LOCKED against AI edits and hash-protected, but merchant-owned: `new-merchant.mjs --api-base --publishable-key` writes it, or a HUMAN edits it and then runs `node scripts/check-layers.mjs --update`. In the template `isTemplate` is true and the guard demands placeholders; in a merchant repo `template.json` has `isTemplate: false`, only the manifest hash matters, and leftover `REPLACE_WITH_*` values are a warning. `sync-core.mjs` never overwrites it. For local work use the gitignored `public/config.local.js` (copy `public/config.local.js.example`; loaded only on localhost) with `Object.assign(window.SHOP_CONFIG, { apiBase, publishableKey })`.
- [ ] Preview locally: `python3 -m http.server 8080 --directory public` (the `--directory public` is required). Backend: the platform's `make openapi-mock` (port 4010, no DB) or a throwaway API.
- [ ] Import the catalogue: copy `catalog/catalog.sample.json` to `catalog/catalog.json`, replace the sample data, run `node scripts/import-catalog.mjs catalog/catalog.json --dry-run`, then without `--dry-run` (env `IMPORT_API_BASE`, `IMPORT_ADMIN_EMAIL`, `IMPORT_ADMIN_PASSWORD`, `IMPORT_SHOP_ID`, `IMPORT_ORIGIN`; it never deletes; the sample data is placeholder data and must not reach a real shop).
- [ ] Guards: `node scripts/check-layers.mjs --check` and `node scripts/check-scope.mjs storefront --base <ref>`.
- [ ] H: Cloudflare Workers Git integration, custom domain; `wrangler.jsonc` `assets.directory` stays `./public`.

## Admin site (step 12)

Agent: the admin ships inside the same repo (`admin/`), static, no build.

- [ ] Design only in `admin/design/**` (see the repo's `admin-design` skill). Do not edit the locked core.
- [ ] Local run: `cd admin && node scripts/serve.mjs --proxy http://127.0.0.1:8080` and gitignored `admin/config.local.js` (copy `admin/config.local.js.example`: `window.ADMIN_CONFIG.apiBase = location.origin;`).
- [ ] Guards from `admin/`: `node scripts/check-design.mjs --base <ref>`, `node scripts/check-layers.mjs`, `node scripts/test-guard.mjs`; from the repo root `node scripts/check-scope.mjs admin --base <ref>`.
- [ ] H: static hosting on the local port the tunnel points at (`admin/deploy/`: nginx config with the strict CSP, Dockerfile, ingress example); tunnel, Access, DNS (`cloudflare-steps.md`); admin origin registered `purpose:"admin"` (cookbook 5) and added to R2 CORS.
- [ ] `merchant.headers.json` holds the real `apiOrigin` and `imageOrigin` (no `replace-with-*`), `node scripts/render-headers.mjs` was run and `node scripts/check-layers.mjs --check` passes (D20; human step)
- [ ] **Strict CSP is a deployment requirement (decided 2026-11-25), not optional**: admin = `admin/deploy/nginx.conf.template` (on by default; set `ADMIN_IMG_ORIGIN` and `ADMIN_UPLOAD_ORIGIN`; `ADMIN_UPLOAD_ORIGIN` must also cover the host of the platform's signed design-review screenshot URLs, i.e. the object-storage account endpoint, or screenshots fail to load: D14); storefront = `public/_headers` (Cloudflare reads it from `public/`, already in the merchant repo, locked; confirm the response header `content-security-policy` on the live storefront and admin with `curl -sI`). An AI-edit preview environment must serve the same policy.
- [ ] The admin must handle `#/set-password/{token}` and `#/accept-invite/{token}` at its root (the template does).

## Verification (step 15)

Content store. **BUILT (first slice): schema registration and page creation.** Reference: `docs/content-schema.md`.

- [ ] The schema to register: the shop's own `public/content.schema.json` (the template ships one aligned with `public/content.js`; run `node scripts/check-content-schema.mjs --lint` after any edit). The platform's starter `docs/content-schema/starter.content.schema.json` is the same content. **Registration stays a human step**: a human with `content.manage` uses the admin screen "內容結構" (dry run, then the confirmation dialog) or the dry-run script. After registering: the declared documents exist as empty drafts; fill and publish them in the admin (content screens), then check the storefront (it falls back to the defaults of `content.js` for anything unpublished) and the preview link from the editor screen (`?content_preview=<token>`, valid about 10 minutes).
- [ ] H (shop owner or platform admin, node `content.manage`) runs `PUT /api/v1/admin/shops/{id}/content/schema?dry_run=true`, reads the report (`ok` / `needs_attention` / `orphaned`, `removed_paths`), then the same call without `dry_run`. If it answers 409 `removals_require_confirmation`, review the paths and repeat with `confirm_removals=true` only if intended. 422 details name the offending JSON Pointer.
- [ ] `GET /api/v1/admin/shops/{id}/content/schema` returns version 1; `.../versions` lists it. (There is no `content_schema_registered` setup-status flag.)
- [ ] The auto-created `home` page holds an empty placeholder: if the schema has a `home` type it shows `needs_attention`; save it once with real content (`PUT /pages/{id}`), then publish. Create other pages with `POST /pages` (`type_key` from the schema, not `global`), `PUT`, `POST /pages/{id}/publish`; verify with `GET /api/v1/render/page?path=/<slug>` and the publishable key.
- [ ] Staff roles get no `content.*` permissions by default and editors get view and edit only (never publish or manage); grant publish deliberately.
- [ ] **PLANNED, not built (skip):** key-based content documents and `GET /api/v1/shop/content`, revisions and restore, the preview token endpoint, the publish hook (deploy-hook URL on an allowlisted host), and the template's `ShopCommerce.content` / admin content screens. Until then the merchant's copy is still read from `public/content.js` by the storefront.

Platform side (agent, against local/throwaway stack unless the operator authorises production reads):

- [ ] `make openapi` (contract checks; no infra) and `make test` pass if the platform code was touched (it should not be).
- [ ] `GET .../setup-status`: `owner_assigned`, `owner_password_set`, `shipping_method_active`, `payment_credentials_set`, `publishable_key_active` all true (`home_published` reflects the CMS home page: it is true only after a content schema is registered and the home page is saved and published).
- [ ] Storefront read-back with the key: `curl -s -H "X-Publishable-Key: $PK" "$API/api/v1/shop/products"`, `/categories`, `/shipping-methods` return the expected catalogue; images present.
- [ ] CORS: from the browser at the storefront origin the three calls above succeed. If `curl` works but the browser fails, the origin is not registered (or has the wrong purpose).
- [ ] Guest checkout end to end on stage: place an order, follow the ECPay stage redirect, confirm the payment webhook turns the order paid (`ECPAY_RETURN_URL` reachable), check the order in the admin. (`cd e2e && node commerce-path.mjs` is the platform regression chain: it needs a throwaway stack with `make seed-demo` data and tests the demo shop, not the new merchant; run it only if platform code changed, never against production or the main database.)
- [ ] Customer email: with SMTP configured the order and payment emails arrive; without it nothing is sent (expected).

Admin side (runbook section 6, all five are required):

- [ ] `curl -i https://api.example.com/api/v1/admin/me` returns 404.
- [ ] Incognito open of `https://admin.shop.example.com/` goes to the Access login; `curl -i https://admin.shop.example.com/api/v1/admin/me` without cookie is stopped by Access (302/403).
- [ ] After the one-time PIN the admin login works for the owner; `__Secure-admin_refresh` is HttpOnly and localStorage holds no token.
- [ ] From the merchant admin domain, a `fetch` to `/api/v1/admin/shops/{another shop id}/me` returns 403.
- [ ] From the same session, `/api/v1/admin/accounts` returns 403 (and 200 for the platform owner on the platform admin domain).
- [ ] `GET https://admin.shop.example.com/api/v1/admin/branding` returns 200 with the shop name; on an unregistered domain 404.
- [ ] Owner flows: password link works once and a reused link is 404; owner can open orders, products, upload an image (R2 CORS), invite a staff member (link shown once, `delivery:"manual"`).
- [ ] Design guards green on the exact commit being published.

## Go-live (step 16, human)

- [ ] Operator approves, in writing in the conversation, each of: switching `ECPAY_CHECKOUT_URL` to the production URL (platform-wide: affects every shop), the owner entering production MerchantID/HashKey/HashIV, the production push of the storefront.
- [ ] Shop `status` set to 1 (`PUT .../shops/{id}` `{"status":1}`) if it was held at 2.
- [ ] Stage publishable key revoked if a separate stage key was used; production key present in the storefront.
- [ ] One low-value real payment, then refund/cancel by the merchant per their process.
- [ ] Hand-over note to the owner: where to log in, how staff are invited (links are manual), who to call. No secrets in it.

## Rollback

Reversible, in order of least damage:

1. Storefront: revert the merchant repo commit (an approved push is needed to redeploy), or remove the custom domain in Workers.
2. Block access: remove the admin hostname's tunnel rules (or the whole hostname) to return to "back office only on localhost"; the public API still returns 404 for `/api/v1/admin`.
3. Platform: revoke the publishable key (`DELETE .../publishable-keys/{keyID}`, immediate); set the shop `status` to 0 (storefront 503) or 2 (404); `POST .../accounts/{userID}/disable` for the owner; `DELETE .../allowed-origins/{originID}` to remove CORS.
4. Auth layer: clear `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD` and restart the API (this removes the Access check; only with the operator's decision).
5. Images: unset the five `R2_*`/`IMAGE_PUBLIC_BASE_URL` variables and restart (routes 503, public `images` `[]`; objects and rows remain).
6. Migration rollback exists (`make migrate-down`) but is destructive for data in those columns: operator only, never an agent.

Not reversible: a shop's deleted rows, a rotated `PAYMENT_CREDENTIALS_ENCRYPTION_KEY` (every shop re-enters ECPay credentials), a consumed one-time link (issue a new one with `password-reset`).
