# Site SDK

Goods, bag, checkout, members, bookings and content of a site, for a website or app that **already exists**. The host keeps its own pages and
style; prices, stock, discounts, orders and payment are decided by the platform. Status: **0.1.0, not published anywhere**.

It is built out of `public/commerce/`, the same files our own sites run (`node sdk/build.mjs`), so there is one commerce layer, not two.

## What the platform has to set up first

1. A publishable key (`pk_...`) of the site. It is public and gives no rights.
2. The address of the website as an allowed origin, exactly (`https://www.example.com`). Apps have no origin and need none.

## A website

```html
<script src="site-sdk.js"></script>
<script>
  var site = SiteSDK.createSite({ apiBase: 'https://api.example.com', publishableKey: 'pk_...' });
  site.loadCatalog().then(function (c) { /* c.ok, c.products, c.shippingMethods */ });
</script>
```

A whole page with a bag, an order and the way to the payment page: [`examples/existing-site.html`](examples/existing-site.html).
With a bundler: `import { createSite } from 'site-sdk'`. A strict Content-Security-Policy needs the API in `connect-src` and the payment
provider in `form-action`.

## React

```js
import * as React from 'react';
import { makeHooks } from 'site-sdk/react';
const { useCart, useMember, useCatalog } = makeHooks(React, site);
```

## React Native

```js
const site = await createSiteAsync({ apiBase, publishableKey, asyncStorage, onPayment: openPayment });
```

* `asyncStorage`: anything with `getAllKeys, getItem, setItem, removeItem`. The refresh token of a member who stays signed in is in there, so
  use one that encrypts.
* `onPayment` gets `{ kind: 'form', form: { method, action, fields } }` or `{ kind: 'url', url }`: post the form in a web view. Afterwards ask
  `checkout.loadOrderStatus()`; coming back is never proof of a payment.
* No page means no `content.richText()` and no `checkout.confirmCancel()`: use `content.text()`, and your own question before `cancelOrder()`.
* Needs a working `URL` and `URLSearchParams` (`react-native-url-polyfill`). Tried in Node, **not yet on a telephone**.

## Rules for a host

* **Never divide an amount by 100.** TWD 3400 is NT$3,400. Never work out the total of an order: show the one in the answer.
* Ask `checkout.attempt()` for the key, and send with it again after an unclear answer. That keeps one order from becoming two.
* A form with a password: call `preventDefault()` in your own submit handler and never put the password in an address. On our own sites the
  layer stops all native forms; here it leaves the forms of your page alone.
* The messages of the SDK are in Traditional Chinese for now. Decide by `reason` and `code`, and write your own words.

## Work on it

```
node sdk/build.mjs                                            # after every change in public/commerce/ or sdk/src/
node sdk/build.mjs --check                                    # tells when that was forgotten
node --test sdk/test/sdk.test.mjs
PLAYWRIGHT_CORE=<folder> node sdk/test/browser.mjs            # Chromium and WebKit
```

The plan for Flutter, iOS and Android is in the ecommerce repo: `openspec/changes/client-sdk/`.
