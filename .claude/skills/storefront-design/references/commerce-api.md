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
| `Commerce.searchProducts({q?, category?, sort?, inStock?, minPrice?, maxPrice?, options?, page?, pageSize?})` (v0.7.0) | Promise of `{ok:true, products, total, page, pageSize}` or `{ok:false, reason, error}`. `sort` = `default`/`newest`/`price_asc`/`price_desc`; prices are non-negative whole numbers (minor unit); `options` is `{key: value}` (at most 4 keys; ONE SKU must match all of them, stock and price together); `pageSize` default 24, at most 100; `q` is cut to 100 characters, at most 8 words. Reasons: `superseded` (a newer call was made: ignore the answer), `invalid` (bad arguments or a 422: explain), `unsupported` (the platform did not confirm it applied the search: its list is never returned; use your own filter over `loadCatalog()` data and SAY it is a simple search, or show a plain message), `offline` (offer a retry), `api` (same handling as `unsupported`). Debounce about 300 ms in the design; the core does the stale-answer protection. |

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

## `Commerce.member` (v0.6.0, customer accounts; never throws, never returns a token)

The session (access token in memory, one-time refresh token in the core's own storage key) belongs to the locked `member.js`; the design only draws screens. `status()` is `{signedIn, email}`, plus `needsVerification: true` only while the platform refuses this member's data until the mailbox is verified: show one "verify your e-mail first" screen instead of the account pages (every other member call then resolves with reason `email_not_verified` and sends nothing); the bag, checkout and `#/order-status` keep working. `onChange` tells when it starts and ends; `loadProfile()` looks again; when the customer asked for it use `loadProfile({again:true})`, which also notices that the platform does not want the verification any more.

| Function | Returns |
|---|---|
| `ready()` / `status()` / `onChange(fn)` | `Promise<{signedIn,email}>` (settles after the startup refresh; offline keeps the session) / snapshot / `unsubscribe()` (sign-in, sign-out, another tab, expired session) |
| `register({email,password,remember?})` | `{ok:true}` or `{ok:false, reason:'invalid'|'failed'|'rate_limited'|'offline'|'disabled', details:[{pointer,message}]}` (`failed` is deliberately unexplained; registering with an email used for guest orders claims them) |
| `login({email,password,remember?})` | `{ok:true}` or `{ok:false, reason:'bad_credentials'|'rate_limited'|'offline'|'disabled'}`; `remember` true = localStorage, else sessionStorage (closing the tab signs out) |
| `logout()` | `{ok:true}`; always clears locally, keeps the cart |
| `requestPasswordReset(email)` | `{ok:true}` (for any email) or `{ok:false, reason:'invalid'|'rate_limited'|'offline'|'unavailable'}`; `unavailable` (platform 404/501/503) = hide the forgot-password entry |
| `completePasswordReset({token,password})` | `{ok:true, signedIn}` or `{ok:false, reason:'invalid_token'|'weak_password'|'rate_limited'|'offline'|'unavailable'}`; the core signs the customer in (remember=false) with the email of the platform's `200 {email}` answer (`signedIn:true`); `signedIn:false` (older platform or the sign-in failed) = go to the login screen with a note. The email is never taken from the design |
| `loadProfile()` | `{ok:true, profile:{email,points,level:{name,discountPercent,minPoints}|null}}` or `{ok:false, reason:'auth'|'offline'|'api', error}` |
| `loadPointHistory({page?,pageSize?})`, `listOrders({page?,pageSize?})` | `{ok:true, transactions|orders:[platform shape], page, pageSize, total}` or `{ok:false,...}` |
| `loadOrder(id)`, `loadOrderShipments(id)` | `{ok:true, order|shipments}` or `{ok:false, reason:'not_found'|'auth'|'offline'|'api'}` |
| `cancelOrder(id, {reasonCode?, reason?})` | POST /site/orders/{id}/cancel (customer-order-cancel). `{kind:'cancelled', order}` (platform order shape; a repeat cancel of the caller's own order is a 200 replay, so a retry is safe) or `{kind:'error', status, code, reason, message}`: `status` 0 = network, 401 = signed out, 404 = not found or invalid id; a 409 keeps `code:'conflict'` and the stable machine code is `reason` (= `error.details.code`: shipped, refunding, policy_off, paid_not_allowed, too_close_to_delivery, already_cancelled, order_changed); 422 = rejected `reasonCode` / `reason` (platform enum; reason up to 200 characters); 429 = rate limited. Whether to offer the button is the platform's `order.can_cancel` / `cancel_blocked_reason`, never recomputed in the design |
| `listAddresses()` | `{ok:true, addresses:[{id,label,name,phone,line1,line2,city,postalCode,country,isDefault}]}` (the default first) or `{ok:false, reason}`; `off` = the platform offers no address book: show nothing at all |
| `saveAddress(address)` | with an `id` it replaces that address as a WHOLE (a field left out is emptied), without one it adds a new one; `{ok:true, address}` or `{ok:false, reason, fields?, maybeSent?}` (`limit`, `not_found`, `invalid`, ...). `maybeSent:true` = outcome unknown: load the list again, never resend by yourself |
| `deleteAddress(id)` | deletes for good; ask first; load the list again afterwards |
| `confirmEmail({peek?})` | confirms with the token of the opened `#/verify-email/<token>` link, which the core has taken out of the address bar. Call it only when the visitor presses a button, never on opening the page (mail scanners open links). `{ok:true}` or `{ok:false, reason:'no_token'|'invalid_token'|'unavailable'|'rate_limited'|'offline'}`; `peek:true` sends nothing: `waiting` or `no_token`. `password_needed`: nobody is signed in to that account here; ask for its password and call `confirmEmail({password})`. The link may belong to another account than the one signed in (the platform does not say which): name the signed-in address, and afterwards say that the address of the link is verified, not "your address". A missing, wrong or temporarily refused password is the same answer (do not claim which) and the link stays usable; offer the password reset, which verifies the mailbox as well |
| `resendVerification(email?)` | asks for a new verification mail; `ok` means "asked", never "sent" |
| `startPayment(orderId)` | `{kind:'form',form}|{kind:'url',url}|{kind:'failed'}`, handed to `checkout.redirectToPayment` |

Rules for a design: handle forms with a delegated `submit` listener (`data-submit`), empty the password from your state when you send it, never put anything secret in a URL, pre-fill and lock the email field when `status().signedIn` (`checkout.placeOrder` replaces `form.email` with the account email anyway), show amounts as the platform gives them (`total_amount`, `discount_amount`, `shipping_fee`), degrade gracefully on unknown `fulfillment_status`, point `kind` values and `options: null`, `esc()` every platform string, and say points are 1 per 100 of the paid product amount (shipping excluded), never "verified email" and never that points can be redeemed (there is no redemption).

## `Commerce.booking` (v0.15.0, appointment booking; never throws, never returns a token other than create's one-time credential)

Every call resolves `{ok:true, ...}` or `{ok:false, reason, status, fields?, maybeSent?}`; reasons: `unavailable` (module off or not accepting: 404), `not_found`, `auth`, `offline`, `server`, `forbidden` (403, not a network problem), `email_not_verified` (a member who has to verify the mailbox first; nothing was booked), `rate_limited` (may carry `retryAfter` in seconds: show the wait, up to a day), `limit_reached`, `invalid` (`fields` maps /name, /email, /phone, /starts_at), `slot_taken`, `within_cutoff`, `reschedule_limit`, `not_active`, `expired`, `offering_gone`, `conflict`, `bad_input`. `listMine()` returns `{appointments (at most 50), total}`: say so when `total` is larger. `maybeSent:true` on a write means the outcome is unknown (no answer, timeout, 5xx): say "may have been sent", never resend by yourself (the contract has no idempotency key for creating a booking).

| Function | Notes |
| --- | --- |
| `rules()` | `{ok, rules:{accepting, autoConfirm, minNoticeMinutes, maxAdvanceDays, slotStepMinutes, cancelCutoffHours, rescheduleCutoffHours, maxReschedules, depositRefundable, policyText, timezone}}`; `timezone` may be empty (say so, do not guess) |
| `services()`, `staff(serviceId)` | active offerings; price and deposit are integer minor units with their own `currency` |
| `availability({serviceId, staffId?, from, to, after?})` | local dates in the site zone; at most 7 days without `staffId`, 31 with; `{slots, truncated, nextAfter, canContinue}`: a `truncated` list is NOT "no slots" |
| `create({serviceId, staffId, startsAt, name, email?, phone?, note?})` | guest needs email or phone; a signed-in member books as the member; `{ok, appointment, token}`: the credential is shown once, keep it in memory only |
| `lookup(token)`, `cancel(token)`, `reschedule(token, startsAt)` | the credential goes in the path only (never a query string, never stored); `cancel` also returns `depositRefundable` |
| `listMine()`, `cancelMine(id)`, `rescheduleMine(id, startsAt)` | signed-in member only |
| `money(minor, currency)`, `zone`, `zoneName`, `dayKey`, `timeLabel`, `offsetLabel`, `todayKey`, `dateTime`, `range`, `dayLabel`, `dayLabelLong`, `addDays`, `diffDays` | pure helpers; times are always shown in the SITE zone with an offset label, never the visitor's; `money` returns `''` for a missing currency (never assume one) |

Design rules: call it literally as `Commerce.booking.fn(...)` (no alias), render every platform string through `esc()`, show nothing booking-related while `rules()` fails with `unavailable`.

## `Commerce.cart`

`lines()` (array of `{key, skuId, productId, slug, name, img, size, options, variant, unitPrice, qty, msg, max, ids}`; `ids` is the core's own, do not use it; a snapshot taken when added; `options` is `{axisKey: string}` and `variant` its label such as `M / 紅`, both missing on lines saved before v0.6.0, `size` is kept and equals `variant`: render `l.options` when it is there and fall back to `l.size`) · `count()` · `subtotal()` · `isEmpty()` · `add(product, sku, sizeKey, qty, msg, img)` (`sizeKey` is optional: pass `''`; the line's variant is built from the SKU's own options) returns `{ok:true}` or `{ok:false, reason:'sold_out'|'stock_limit'|'no_sku'}` · `inc(key)` · `dec(key)` · `remove(key)` · `clear()` · `setNote(key, msg)` writes another text on a line (`msg`): `{ok:true, key}` with the line's new key, or `{ok:false, reason:'not_found'|'stock_limit'}` (an equal line is joined, never over the stock; check the 500 characters yourself) · `onChange(fn)` calls `fn()` after another tab changed the bag: draw again (without a listener this page keeps its bag until it changes something itself); returns a function that stops it · `reconcile(products)` returns `{removed, soldOut, changes}` (call after every catalogue load); `changes` has one entry per line that is not as the customer left it: `{key, name, variant, removed:''|'gone'|'sold_out', qty:null|{from,to}, price:null|{from,to}}`: keep it on the bag until the customer has read it · `addFromOrder(order, products)` re-buys a platform order's items at today's price and stock: `{added, skipped:[{title,label,reason:'gone'|'sold_out'|'stock_limit'}], priceChanged:[{title,from,to}]}`.

The cart is persisted by the commerce layer, per shop (keyed by the publishable key). The design layer never touches storage. All tabs share the stored bag: a change starts from what is stored, so a line may be gone, or have another quantity, when you change it; draw again after every call. An order takes its own lines out of the bag, in every tab, also when the note was changed meanwhile. Do not offer `setNote` while an order is on its way, and save a note that is being changed before going to checkout.

## `Commerce.checkout`

| Function | Returns |
|---|---|
| `attempt(key?)` | `{ key, busy, maybe }`: the checkout attempt to go on with, kept over a reload, a closed tab and across tabs. Call it on every entry into checkout, again right before sending with the key the screen has, and without a key on `pageshow` with `persisted` (a frozen page may hold a used key). `maybe` = an order was sent and has no clear answer: say that it may exist and that sending the same again makes no second one. `busy` = this page still waits for the answer: lock the form |
| `onMadeElsewhere(fn)` | `fn()` when another tab got the order of an open attempt: drop the "may exist" text, take a new `attempt()` and say that sending here is another order. Returns a function that stops it |
| `newKey()` | a fresh idempotency key. For a design that does not use `attempt()`; an order without an answer is then forgotten on the next entry |
| `placeOrder({ key, form:{email,name,phone,addr,date}, shipId, promoCode? })` | Promise of `{kind:'created', order:{id,subtotal,shipFee,total}, token}` or `{kind:'error', status, code, details:[{pointer,message}], message, open, unknown, madeElsewhere}`. `open` = the attempt goes on, send the same again with the same key; `unknown` = no clear answer, never say "not sent"; `madeElsewhere` = another tab got the order. On `created` the ordered lines leave the cart (what another tab added meanwhile stays). No amounts are sent; the server prices the order. With a `promoCode` the order also has `discount`, `tier`, `bundles` and `promo:{applied,code,discount}`: show these amounts before paying, and say so when `applied` is false. |
| `promoEnabled()` | true when a human set `promoCodes: true` in `public/config.js`; otherwise show no discount code field |
| `startPayment(token)` | Promise of `{kind:'form', form}` or `{kind:'url', url}` or `{kind:'failed', status, code, reason}`; `reason: 'order_cancelled'` = cancelled meanwhile, `'order_not_payable'` = nothing left to pay (paid or refunded): load the order again and show it, never say "not paid yet"; `'token_expired'` = the token is over (24 hours after the order): lead to sign-in or registration with the e-mail of the order |
| `redirectToPayment(result)` | leaves the page (posts the payment form or navigates) |
| `getOrderToken()` | the stored order-access token or `''`; empty once the platform has refused it as expired |
| `loadOrderStatus()` | Promise of `{ok:true, order, token}` or `{ok:false, reason:'no_token'|'token_expired'|'api', error}`. `token_expired`: the token is dropped; do not offer to try again, lead to sign-in or registration with the e-mail of the order, or contact. Pay the order on the screen with this `token`, not with `getOrderToken()`: another checkout may have stored a newer one |
| `cancelOrder({reasonCode?, reason?})` | POST /site/guest/order/cancel with the stored order access token (the token names the order: no id, no email path). Same result as `member.cancelOrder`; 401 = no stored token, or, with `reason: 'token_expired'`, one that is over (sign in or register with the e-mail of the order, or contact) |
| `confirmCancel(orderId, {guest?})` | the whole cancel step for a button: reads the order again, asks in the core's own dialog, sends once, reads back when the outcome is unknown. `orderId` = the order the screen shows, always; `guest:true` = reached with the stored order access token. `kind`: `cancelled`, `dismissed`, `blocked`, `other_order` (nothing sent: load the screen again), `refused`, `not_cancelled`, `unknown`, `error`. Tell the visitor every kind except `dismissed`, also after they left the page. Prefer it over `cancelOrder` |

## `ShopCommerce.content` (v0.3.0, platform content store)

The platform's published documents (`global`, `home`, `story`, `faq`, `product-info`, keys declared in `content.schema.json`) are fetched by the core; `content.js` is the default copy.

| Function | Notes |
| --- | --- |
| `ready(keys?)` | Promise, never rejects; starts the single request (`keys` only matters in preview mode) |
| `status()` | `'loading'`, `'ready'` (the list was read) or `'failed'` (nothing could be read so far). Tells "not published" from "could not be read" when `get()` is `null` |
| `reload()` | asks again; resolves with `status()`, never rejects |
| `page(key)` | `{ title, content }`: a document as a page of its own, with the title its owner gave it; `null` when missing |
| `all()`, `get(key)` | published content by key, `null` when missing (not an error) |
| `onChange(fn)` | returns unsubscribe; fires only on real change (not on 304) |
| `isPreview()` | true while a `?content_preview=` token is active (the core shows the banner) |
| `text(el, v)` | textContent only |
| `richText(el, html)` | sanitised DOM from the platform allowlist; never innerHTML |
| `link(el, v)`, `safeHref(v)` | href only after the scheme check (http, https, mailto, tel, relative) |
| `image(el, v)`, `safeImageSrc(v)` | src only from a known image origin (catalogue image origins or optional `SHOP_CONFIG.imageOrigin`) |

Render content values only through `esc()` as text or these helpers. Failure, 429, a missing key or an unpublished document means the `content.js` default shows. `app.js` of the template does the overlay in `applyPlatformContent()` and waits at most 600 ms before the first paint.

Policy pages: `legal-privacy`, `legal-returns`, `legal-delivery` (platform type `page`: `summary`, `body`) are not in `content.schema.json` and have no default copy. `app.js` links them (footer, checkout) and shows them at `#/legal/privacy`, `#/legal/returns`, `#/legal/delivery` only while they are published. Never write the text of one into the design layer.

## Config readable from design code

`SHOP_CONFIG.showPrices` (false means every price shows as an em dash; the template keeps cart subtotal/total visible) and `SHOP_CONFIG.featuredCategory` (slug of the home featured block). Nothing else (`apiBase`, `publishableKey` are forbidden even to mention).

## Catalogue data shapes (from the platform, read in `state.catalog`)

Product: `id, slug, title, subtitle, description, images[{id, alt, position, width, height, urls:{thumb,large}}] (always an array, maybe empty), categories[{id, slug, name}], skus[{id, sku_code, options, price_amount, stock_qty, is_active}]`. Category tree from `categories`. Shipping method: `id, name, carrier, flat_rate`. Which options exist is derived from the SKUs through `Commerce.variants` (any axes, not only `size`); never assume a fixed set. Use `thumb` in lists and cards, `large` in detail views. A product without images must still render (placeholder background).

## What is NOT available (so requests needing it escalate)

Cancelling an order, editing the profile / phone / addresses, changing a password while signed in, email verification, third-party login, redeeming points, saving favourites beyond the page session, coupons, any other endpoint, analytics or tracking scripts, reading or writing storage, any `fetch`. Adding one means a new function in `public/commerce/` and `public-api.json`, reviewed by a human, then `node scripts/check-layers.mjs --update`.
