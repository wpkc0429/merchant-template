# The whitelisted commerce surface

Authority: `public/commerce/public-api.json` (enforced by `node scripts/check-layers.mjs`, which loads the commerce scripts in a sandbox and fails if the list differs from the real exports). The shapes below were read from `public/commerce/*.js`; if the code and this file disagree, the code wins and this file should be updated. Platform field names (product, sku, order) come from the platform contract (`../ecommerce/api/openapi/openapi.yaml`, flow in `../ecommerce/docs/storefront-integration.md`), which this repo only consumes; do not copy those docs here.

Namespace in this template: `window.ShopCommerce` (alias it once: `var Commerce = window.ShopCommerce;`). Aliases are tracked by the guard.

## Top level

| Name | Use |
|---|---|
| `Commerce.loadCatalog()` | Promise of `{ ok, products, shippingMethods, categories, featuredSlugs, error }`. Called once at boot in the template (`state.catalog`). On failure `ok:false` and `error` is a ready message. |
| `Commerce.money(n)` | Formats an integer amount of the minor unit as the shop currency string. In the template it is hard-wired to `NT$` + thousands separator, so a different currency is a commerce change (escalate). |
| `Commerce.describeApiError(r)` | Message for a failed API result (`status` 404 key invalid, 503 shop disabled, 0 offline, else generic). |
| `Commerce.isSkuSellable(sku)` | The only test for "can be bought": `is_active !== false` and `stock_qty` not `<= 0`. |

## `Commerce.variants` (v0.6.0, pure functions, never throw)

A product can have any option axes (`size`, `color`, `volume`, ...): read them only through these functions, never from `sku.options.size`. Values are strings; objects, arrays and empty values are ignored. Axis order: `size` first, then the other keys in the order they first appear among the SKUs (by id). Value order: S, M, L first for `size`, otherwise first appearance (never alphabetical).

| Function | Returns |
|---|---|
| `variants.axes(product, selection?)` | `[{key, values:[{value, available}]}]`. `selection` is `{key: value}`; `available` says a sellable SKU has that value together with the OTHER axes' choices (draw it disabled and as sold out when false). `[]` for a product with a single SKU or no options. |
| `variants.resolve(product, selection)` | `{sku, complete}`: the SKU for a complete selection (it may be sold out: test it with `isSkuSellable`), `sku:null` otherwise. A single-SKU product always resolves to its SKU. |
| `variants.defaultSelection(product)` | `{key: value}`: size M when a sellable M exists, else the first sellable SKU, else (all sold out) M or the first SKU. `{}` when there are no axes. |
| `variants.label(options)` | `'M / 紅'`: size first, the values joined by ` / `; `''` for `null` / `{}`. Raw values: localise with your own `optionLabels` (content.js, design constant). |
| `variants.priceRange(product)` | `{min, max, varies}` over the sellable SKUs (all SKUs when none is sellable); zeros when no SKU has a price. Show "NT$x 起" when `varies`. |

Rules for a design: render one chooser per axis from `axes()` (desktop and mobile trees both); on a click keep the other axes' choices when they still have a sellable SKU with the new value, else move them to a value that has one (the template's `chooseOption`); price and buy button come from `resolve(...).sku`; pass `''` as `sizeKey`. Order items (`order.items[].options`) can be `null` on old orders: show nothing then. Always `esc()` option text (values are merchant data). Axis names and value texts belong in `content.js` `optionLabels`; show the raw key when there is none.

## `Commerce.cart`

`lines()` (array of `{key, skuId, productId, slug, name, img, size, options, variant, unitPrice, qty, msg, max}`; a snapshot taken when added; `options` is `{axisKey: string}` and `variant` its label such as `M / 紅`, both missing on lines saved before v0.6.0, `size` is kept and equals `variant`: render `l.options` when it is there and fall back to `l.size`) · `count()` · `subtotal()` · `isEmpty()` · `add(product, sku, sizeKey, qty, msg, img)` (`sizeKey` is optional: pass `''`; the line's variant is built from the SKU's own options) returns `{ok:true}` or `{ok:false, reason:'sold_out'|'stock_limit'|'no_sku'}` · `inc(key)` · `dec(key)` · `remove(key)` · `clear()` · `reconcile(products)` returns `{removed, soldOut}` (call after every catalogue load) · `addFromOrder(order, products)` re-buys a platform order's items at today's price and stock: `{added, skipped:[{title,label,reason:'gone'|'sold_out'|'stock_limit'}], priceChanged:[{title,from,to}]}`.

The cart is persisted by the commerce layer, per shop (keyed by the publishable key). The design layer never touches storage.

## `Commerce.checkout`

| Function | Returns |
|---|---|
| `newKey()` | a fresh idempotency key for ONE attempt (one per entry into checkout) |
| `placeOrder({ key, form:{email,name,phone,addr,date}, shipId })` | Promise of `{kind:'created', order:{id,subtotal,shipFee,total}, token}` or `{kind:'error', status, code, details:[{pointer,message}], message}`. Clears the cart on `created`. No amounts are sent; the server prices the order. |
| `startPayment(token)` | Promise of `{kind:'form', form}` or `{kind:'url', url}` or `{kind:'failed'}` |
| `redirectToPayment(result)` | leaves the page (posts the payment form or navigates) |
| `getOrderToken()` | the stored order-access token or `''` |
| `loadOrderStatus()` | Promise of `{ok:true, order}` or `{ok:false, reason:'no_token'|'api', error}` |

## `ShopCommerce.content` (v0.3.0, platform content store)

The platform's published documents (`global`, `home`, `story`, `faq`, `product-info`, keys declared in `content.schema.json`) are fetched by the core; `content.js` is the default copy.

| Function | Notes |
| --- | --- |
| `ready(keys?)` | Promise, never rejects; starts the single request (`keys` only matters in preview mode) |
| `all()`, `get(key)` | published content by key, `null` when missing (not an error) |
| `onChange(fn)` | returns unsubscribe; fires only on real change (not on 304) |
| `isPreview()` | true while a `?content_preview=` token is active (the core shows the banner) |
| `text(el, v)` | textContent only |
| `richText(el, html)` | sanitised DOM from the platform allowlist; never innerHTML |
| `link(el, v)`, `safeHref(v)` | href only after the scheme check (http, https, mailto, tel, relative) |
| `image(el, v)`, `safeImageSrc(v)` | src only from a known image origin (catalogue image origins or optional `SHOP_CONFIG.imageOrigin`) |

Render content values only through `esc()` as text or these helpers. Failure, 429, a missing key or an unpublished document means the `content.js` default shows. `app.js` of the template does the overlay in `applyPlatformContent()` and waits at most 600 ms before the first paint.

## Config readable from design code

`SHOP_CONFIG.showPrices` (false means every price shows as an em dash; the template keeps cart subtotal/total visible) and `SHOP_CONFIG.featuredCategory` (slug of the home featured block). Nothing else (`apiBase`, `publishableKey` are forbidden even to mention).

## Catalogue data shapes (from the platform, read in `state.catalog`)

Product: `id, slug, title, subtitle, description, images[{id, alt, position, width, height, urls:{thumb,large}}] (always an array, maybe empty), categories[{id, slug, name}], skus[{id, sku_code, options, price_amount, stock_qty, is_active}]`. Category tree from `categories`. Shipping method: `id, name, carrier, flat_rate`. Which options exist is derived from the SKUs through `Commerce.variants` (any axes, not only `size`); never assume a fixed set. Use `thumb` in lists and cards, `large` in detail views. A product without images must still render (placeholder background).

## What is NOT available (so requests needing it escalate)

Customer login/registration, points, tiers, order history, saving favourites beyond the page session, coupons, any other endpoint, analytics or tracking scripts, reading or writing storage, any `fetch`. Adding one means a new function in `public/commerce/` and `public-api.json`, reviewed by a human, then `node scripts/check-layers.mjs --update`.
