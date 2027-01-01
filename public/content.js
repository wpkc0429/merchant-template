/* ============================================================
   content.js — DESIGN LAYER: static copy and design constants.

   DEFAULT copy and design constants. Since v0.3.0 the shop's editable text is read at
   runtime from the platform content store (ShopCommerce.content, documents global, home,
   story, faq, product-info, described by content.schema.json); app.js overlays every
   PUBLISHED platform field on these defaults, so a field that has no published value (no
   document, API unreachable, preview off) still renders what is written here. Keep the
   values in step with the "default" entries of content.schema.json (a template test checks
   it). storyImage, navPages and sorts are design constants and are never platform content.
   Edit freely; the commerce layer (public/commerce/**) and public/config.js are not involved.

   Catalogue data (products, prices, images, subtitles, categories,
   featured picks) does NOT belong here: it comes from the API.

   Static ASSET exception: `storyImage` below is brand photography for the
   story sections, not a product image, so it stays in public/assets/.

   PLACEHOLDER CONTENT: every string here is generic template copy. A real
   merchant replaces it (scripts/new-merchant.mjs sets brand.name and
   store.name from --name).
   ============================================================ */
window.SHOP_CONTENT = {
  // Visual accent (written to --accent at boot). One neutral accent; the
  // palette tokens live in styles.css.
  accent: '#2f5d8a',

  // Brand name shown in the header and the footer.
  brand: { name: '你的商店', footer: '你的商店' },

  // Search box placeholder and the label of the optional per-item note.
  searchPlaceholder: '搜尋商品…',
  noteLabel: '商品備註',

  // Title of the home-page featured block (its products come from the
  // category whose slug is SHOP_CONFIG.featuredCategory, default new-arrivals).
  featuredTitle: '本季新品',

  // Story photography (public/assets/story.png). Not from the API.
  storyImage: 'assets/story.png',

  hero: {
    eyebrow: '',
    title: '本季新品到了',
    lede: '在這裡介紹這一季的重點商品，或是正在進行的活動。'
  },

  storyTeaser: {
    eyebrow: '',
    title: '關於\n你的商店',
    lede: '用幾句話介紹你的品牌與理念。'
  },

  story: {
    eyebrow: '',
    title: '關於\n你的商店',
    paragraphs: [
      '這是品牌故事的第一段，請換成你想對顧客說的話。',
      '第二段可以介紹你的選品原則、製作方式或服務承諾。'
    ]
  },

  instagram: { handle: '@your_shop' },

  store: {
    name: '你的商店',
    address: '（請填寫店面地址）',
    addressShort: '（店面地址）',
    hours: '10:00 – 18:00 · 週日休',
    hoursShort: '10:00–18:00',
    tel: '00-0000-0000'
  },

  newsletter: {
    title: '訂閱電子報，取得新品與活動通知',
    success: '訂閱成功，感謝你的支持。'
  },

  // Mobile home promo strip.
  promo: { title: '', sub: '', cta: '了解' },

  // Header links that are pages, not categories (categories come from the API).
  navPages: [
    { label: '關於我們', route: 'story' },
    { label: '門市與配送', route: 'store' }
  ],

  sorts: ['推薦', '價格低→高', '價格高→低'],

  // Names of the option axes products are sold in and the texts of their values (v0.6.0 generic variants). A design constant
  // like `sorts`, never platform content. The key is the SKU option key the merchant uses (size, color, ...); the value is either
  // the axis name as a string, or { label: axis name, values: { <raw value>: <shown text> } }. An axis or value that is not
  // listed is shown as it is (a key `material` shows "material"), so add the ones your catalogue uses.
  optionLabels: {
    size: { label: '尺寸', values: { S: 'S · 小', M: 'M · 標準', L: 'L · 加大' } },
    shoe: '鞋碼',
    color: '顏色',
    volume: '容量',
    material: '材質'
  },

  // What the order pages say about paying and refunds, and what is said when an order could not be sent. A design constant like `sorts`,
  // never platform content. Only the platform's own state may call an order paid; these texts never say more than is known.
  orderPage: {
    pay: '前往付款',
    paying: '正在前往付款頁…',
    recheck: '重新查詢',
    check: '查看付款狀態',
    unpaid: '這筆訂單還沒付款。',
    lag: '如果剛剛付過款，請不要再付一次。結果需要一點時間才會更新，請先重新查詢。',
    // The payment page of this order was opened before: it may be paid already.
    noResult: '還沒有收到付款結果。',
    noResultText: '如果已經付過，請不要再付。結果需要一點時間才會更新，請先重新查詢。',
    payNotYet: '還沒付過，前往付款',
    stillNone: '剛剛查過了，付款結果還沒有更新，請過幾分鐘再查一次。如果已經付過，但一直沒有更新，請與我們聯絡。',
    left: '還不確定付款有沒有完成，請先查看付款狀態。如果已經付過，請不要再付。',
    unsure: '剛才沒能打開付款頁。',
    maybePaid: '這筆訂單可能已經付過款。如果已經付過，請不要再付。',   // the order of an earlier try came back
    // Money that goes back.
    received: '已收到付款',
    paidLate: '已收到這筆訂單的付款，但訂單已經取消。',
    owed: '有款項需要退還，正在處理中。',
    // Nothing was sent. allGone follows the names of the products.
    allGone: '已售完或下架，訂單沒有送出，請重新挑選。',
    emptyNotSent: '購物袋是空的，訂單沒有送出。',
    saveCredential: '預約的管理憑證還沒有保存。登出會把它從畫面清除，請先複製；確定要登出，請再按一次「登出」。'
  },

  faq: [
    { q: '配送與到貨時間', a: '這裡填寫配送範圍與預計到貨時間。' },
    { q: '退換貨說明', a: '這裡填寫退換貨條件與流程。' },
    { q: '付款方式', a: '這裡填寫可用的付款方式。' }
  ],

  // Product detail accordion (same for every product until it moves to the API).
  pinfo: [
    { q: '商品規格', a: '這裡填寫共通的商品規格說明。' },
    { q: '配送與保養', a: '這裡填寫共通的配送、使用或保養說明。' }
  ]
};
