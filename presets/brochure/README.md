# 形象官網（brochure preset）

給不賣東西的網站用：一個很小的 Cloudflare Worker，把 `views/` 的樣板加上後台發佈的內容，組成完整的 HTML。
執行時沒有任何 npm 相依；`wrangler` 只是開發工具。

| 位置 | 誰可以改 | 內容 |
|---|---|---|
| `views/`、`public/styles.css`、`public/assets/`、`DESIGN.md` | 設計層（可交給 AI） | 版面、樣式、圖片與字型 |
| `site.config.json`、`wrangler.jsonc`、`setup/seed.json`、`public/_headers` | 網站擁有者的部署設定 | 名稱、聯絡方式、來源、KV 編號、種子內容 |
| `core/`、`public/_core/`、`scripts/`、`package*.json` | 鎖定核心 | 只有人審查後能改，改完執行 `node scripts/check-layers.mjs --update` |

## 指令

```bash
node scripts/check-layers.mjs --check   # 守門：樣板、公開檔案、設定、標頭、核心雜湊
node scripts/render-headers.mjs         # 改了 site.config.json 的來源後，重寫 public/_headers
npm ci --ignore-scripts                 # 只有要跑 wrangler 時才需要（Node 22.19 以上）
npm run dev                             # 本機模擬，不需要帳號
node tests/dev-check.mjs                # 用 wrangler dev 加假平台跑一遍（範本 repo 才有）
node tests/cpu.mjs                      # 每頁 CPU 時間（範本 repo 才有）
```

## 頁面

| 網址 | 樣板 |
|---|---|
| `/`、`/about`、`/services`、`/news`、`/contact` | 同名的 `views/*.html`（`/` 是 `home`） |
| `/news/<slug>` | `article`（內容類型 `article`） |
| `/<slug>` | `page`（內容類型 `page`） |
| 其他 | `not-found`，狀態 404 |

後台若有一份文件的鍵與固定頁同名（例如 `about`），它的內容與搜尋設定會用在那一頁。

## 樣板語法

| 寫法 | 作用 |
|---|---|
| `{{text 路徑}}` | 跳脫後的文字。可放在元素內，或 `alt`、`title`、`datetime`、`placeholder`、`aria-label`、`data-label` |
| `{{link 路徑}}` | 只能是 `<a href="…">` 的整個值；不安全就不輸出 `href` |
| `{{image 路徑}}` | 只能是 `<img src="…">` 的整個值；只收 `/assets/…` 與設定的圖片來源 |
| `{{rich 路徑}}` | 消毒後的富文字；不可放在 `p`、標題、連結、按鈕裡 |
| `{{#each 路徑}}…{{/each}}` | 目前這一筆叫 `item`；`{{#each 路徑 3}}` 最多 3 筆 |
| `{{#if 路徑}}…{{else}}…{{/if}}` | 有值才顯示；空字串、`false`、空清單都算沒有 |

沒有原樣輸出、運算式或函式呼叫。插槽放錯位置、白名單以外的元素與屬性、沒有關好的標籤，都會在守門時失敗並指出行號。
樣板可以用一個 `<body class="…">` 包住全部內容來指定 class；`<head>` 由核心產生。`<nav>` 裡指向目前頁面的連結由核心加上 `aria-current`。

## 樣板可以用的資料

- `site`：`name`、`description`、`phone`、`phone_url`、`email`、`email_url`、`address`、`hours`、`year`
- `page`：`title`、`description`、`path`、`summary`、`image`、`tags`、`category`、`date`、`date_text`、`url`、`content`（後台內容的原始欄位，例如 `page.content.body`）
- `articles`（只有 `home` 與 `news`，新的在前）：`title`、`summary`、`image`、`tags`、`category`、`date`、`date_text`、`url`

## 內容怎麼更新

頁面只讀 KV 快照。每個執行個體每分鐘最多向平台確認一次；有變動才重抓那幾份，全部存好後才換索引。
平台沒有回應、回傳錯誤或格式不對時，畫面維持上一份好的內容；KV 也是空的時候用 `setup/seed.json`。
清單為空而回應正常，代表全部下架，網站會照做。

## 草稿預覽

在 `/_preview` 貼上後台給的預覽碼。預覽碼放在只有伺服器讀得到的 cookie，約 10 分鐘失效；
草稿只存在那一次請求，不寫入 KV，其他客人看不到。
