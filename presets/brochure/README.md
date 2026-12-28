# 形象官網（brochure preset）

給不賣東西的網站用：一個很小的 Cloudflare Worker，把 `views/` 的樣板加上後台發佈的內容，組成完整的 HTML。
執行時沒有任何 npm 相依；`wrangler` 只是開發工具。

| 位置 | 誰可以改 | 內容 |
|---|---|---|
| `views/`、`content.schema.json`、`public/styles.css`、`public/assets/`、`DESIGN.md` | 設計層（可交給 AI） | 版面、樣式、圖片與字型 |
| `site.config.json`、`wrangler.jsonc`、`setup/seed.json`、`public/_headers` | 網站擁有者的部署設定 | 名稱、聯絡方式、來源、KV 編號、種子內容 |
| `core/`、`public/_core/`、`scripts/`、`package*.json` | 鎖定核心 | 只有人審查後能改，改完執行 `node scripts/check-layers.mjs --update` |

## 指令

```bash
node scripts/check-layers.mjs --check   # 守門：樣板、公開檔案、設定、標頭、核心雜湊
node scripts/render-headers.mjs         # 改了 site.config.json 的來源後，重寫 public/_headers
npm ci --ignore-scripts                 # 只有要跑 wrangler 時才需要（Node 22.19 以上）
npm run dev                             # 本機模擬，不需要帳號
npm run deploy                          # 先檢查再部署，並記錄這次上線（正式環境動作，由人執行）
npm run rollback                        # 退回上一個版本，7 天內（正式環境動作，由人執行）
node scripts/release.mjs status         # 現在線上是哪個版本，不改任何東西
node scripts/check-live.mjs             # 現在能不能上線；不能時列出每一項原因
node scripts/content-schema.mjs         # 可在後台改的文字：檔案和樣板是否一致；--write 把樣板現在的文字寫回檔案
node scripts/form-definitions.mjs       # 印出 setup/forms.json 的表單，交給平台後台建立
node tests/dev-check.mjs                # 用 wrangler dev 加假平台跑一遍（範本 repo 才有）
node tests/cpu.mjs                      # 每頁 CPU 時間（範本 repo 才有）
```

## 上線前檢查

主題帶來的文字是虛構的，只能在本機預覽。`wrangler.jsonc` 的 `build` 讓 `wrangler` 在每次執行前先跑 `check-live.mjs --build`，
判斷依據是 `wrangler` 自己填的指令名稱：

| 指令 | 示範內容 |
|---|---|
| `wrangler dev`（本機預覽）、`wrangler types` | 可以 |
| `wrangler deploy`、`wrangler versions upload`、不認得的指令、沒有指令名稱 | 拒絕 |

沒有略過的選項、環境變數或網域名單。要上線：換掉示範文字與頁尾的「本頁為設計示意」，把 `setup/theme-report.json` 的
`sample_content` 改成 `false`；某一句剛好適用時，在那一筆寫上 `"confirmation": { "by": "姓名", "at": "日期" }`。
檢查只看文字有沒有換，不判斷新文字是否屬實，也看不到圖片內容。

沒有套主題時，範本的「套用主題後，這裡會換成主題的內容」也要先換掉。

**下面三種用法，檢查擋不住，不要用：**

- `wrangler dev --tunnel`，或在 `wrangler dev` 的終端畫面按 `t`：會開一個公開網址。
- `wrangler dev --remote`：在 Cloudflare 上執行，不是本機。
- `wrangler deploy --config 別的設定檔`：別的設定檔沒有檢查這一步。

`wrangler` 對前兩種回報的都是 `dev`，檢查分不出來；按鍵更是在檢查之後才發生。`npm run dev` 已關掉那些按鍵，請用它預覽。

所以 Worker 自己再擋一次：只要有一個樣板還留著「本頁為設計示意」或範本的預設文字，經過 Cloudflare 進來的請求（帶有 `cf-ray` 標頭）
一律回 403，本機預覽不受影響。**仍然擋不住的**：圖片與樣式檔（不經過 Worker）；字樣已刪、示範文字還在的網站；改過的核心。

`wrangler.jsonc` 的 `build` 必須和範本完全相同，多一個 `cwd` 也不行。資料夾裡也不能有 `wrangler.json`、`wrangler.toml` 或
`.wrangler/deploy/config.json`：`wrangler` 會改讀它們，直接執行 `wrangler deploy` 時就不會檢查。守門會指出這些情況；
`npm run deploy` 先跑檢查，再指定 `wrangler.jsonc`，所以不受影響。

## 上線與退回

兩個指令都由人在終端機執行，在 `main` 分支、沒有未提交的變更時才能跑。沒有終端機或在 CI 裡會拒絕：`wrangler` 那時會自己回答「是」，
可能蓋掉既有的 DNS 紀錄或拿走別的 Worker 的網域。Windows 請用 PowerShell，Git Bash 的視窗常常不算終端機。

- **`npm run deploy`**：先跑 `check-live.mjs --api`，連同平台上的表單定義一起比對（平台沒有回答時只提醒）。上傳後向 Cloudflare 查線上版本，
  把 commit、版本編號與時間寫進 `releases.json` 並提交。
- **`npm run rollback`**：上一個版本立刻回到線上，再在 git 產生一筆相反的變更，之後的部署不會把退掉的設計帶回來；退回之後的其他提交會保留。
  那些檔案第一次上線超過 7 天、沒有上一版，或線上版本不是這個指令上傳的，就拒絕。
- 平台的內容不屬於任何一版，部署與退回都不會動到它。
- 指令不推送，完成後自己 `git push`。
- 中途斷掉時再執行一次同一個指令，它會依線上的實際狀態補完紀錄。網域有沒有設好要自己打開網站看，沒有就再部署一次。留下的鎖檔要人確認那個程序已經不在後刪除，訊息會寫出位置。
- 退回時若後來的提交改了同一行，網站已經退回，但 git 要由人處理；處理完以前不能再部署。
- 同一個 repo 一次只能跑一個。兩台電腦各有一份時互相看不到，請固定由一個人上線。
- 名字底下已經有網站、這裡卻沒有紀錄時會拒絕，因為多半是名字和別的網站重複。確定要換掉才用訊息裡的 `--replace <版本編號>`。
- 不要手改 `releases.json`，也不要另外執行 `wrangler deploy` 或 `wrangler rollback`。

## 頁面

| 網址 | 樣板 |
|---|---|
| `/`、`/about`、`/services`、`/news`、`/contact` | 同名的 `views/*.html`（`/` 是 `home`） |
| `/news/<slug>` | `article`（內容類型 `article`） |
| `/<slug>` | `page`（內容類型 `page`） |
| 其他 | `not-found`，狀態 404 |

每份文件只有一個網址，路由、列表與 canonical 都用它：

1. 鍵與固定頁同名（例如 `about`，內建的列表類型除外）的文件，就是那一頁的內容與搜尋設定，不看它的 slug。
2. 其他文件用 slug。slug 是樣板名稱、別份文件的鍵，或已被用掉時，改用自己的鍵。
3. 用鍵開啟時，轉到 slug 的網址。

## 樣板語法

| 寫法 | 作用 |
|---|---|
| `{{text 路徑}}` | 跳脫後的文字。可放在元素內，或 `alt`、`title`、`datetime`、`placeholder`、`aria-label`、`data-label` |
| `{{link 路徑}}` | 只能是 `<a href="…">` 的整個值；不安全就不輸出 `href` |
| `{{image 路徑}}` | 只能是 `<img src="…">` 的整個值；只收 `/assets/…` 與設定的圖片來源 |
| `{{rich 路徑}}` | 消毒後的富文字；不可放在 `p`、標題、連結、按鈕裡 |
| `{{#each 路徑}}…{{/each}}` | 目前這一筆叫 `item`；`{{#each 路徑 3}}` 最多 3 筆 |
| `{{#if 路徑}}…{{else}}…{{/if}}` | 有值才顯示；空字串、`false`、空清單都算沒有 |

沒有原樣輸出、運算式或函式呼叫。文字裡的 `<` 要寫成 `&lt;`。插槽放錯位置、白名單以外的元素與屬性、沒有關好的標籤，都會在守門時失敗並指出行號。
樣板可以用一個 `<body class="…">` 包住全部內容來指定 class；`<head>` 由核心產生。`<nav>` 裡指向目前頁面的連結由核心加上 `aria-current`。
有 `target` 的連結由核心加上 `rel="noopener noreferrer"`，和富文字相同；樣板寫的 `nofollow` 之類會保留，`opener` 會拿掉。

## 樣板可以用的資料

- `site`：`name`、`description`、`phone`、`phone_url`、`email`、`email_url`、`address`、`hours`、`map_url`、`line_url`、`year`
  - `map_url`（地圖）與 `line_url`（LINE 加好友）在 `site.config.json` 的 `contact` 填，可以留空。只收完整的 `https://` 網址，填錯時守門會失敗。樣板用 `{{#if site.map_url}}` 包住按鈕，沒填就不顯示
- `page`：`title`、`description`、`path`、`summary`、`image`、`tags`、`category`、`published`、`published_text`、`last_published`、`last_published_text`、`url`、`content`（後台內容的原始欄位，例如 `page.content.body`）
- `articles`（只有 `home` 與 `news`，新的在前）：`title`、`summary`、`image`、`tags`、`category`、`published`、`published_text`、`last_published`、`last_published_text`、`url`

日期都用網站時區。`published` 是**首次**發佈的日期，之後修改不會變。平台不知道時是空的，不能當日期顯示，也不會出現在搜尋資料。
`last_published` 是**最後一次**發佈的日期，改一個錯字再發佈也會變，所以要寫成「更新」：

```html
{{#if page.published}}{{text page.published_text}}{{else}}{{#if page.last_published}}{{text page.last_published_text}}更新{{/if}}{{/if}}
```

## 在後台改的文字與圖片

樣板裡加了 `data-edit` 的地方，網站擁有者可以在平台後台改。樣板上的文字就是預設值：後台沒填、填了空白、還沒發佈，或平台從來沒有回應過，都顯示它，而且和沒有這項功能時一字不差。

| 寫法 | 放在哪裡 | 作用 |
|---|---|---|
| `data-edit="page.content.faq.title"` | 只有文字的元素（裡面可以有 `span`、`strong`、`wbr`、`br`、`a` 等） | 換掉整段文字。原本的行內標記與連結跟著消失，並加上 class `b-own` |
| `data-edit="page.content.hero.image"` | `<img>` | 換圖片；說明文字是 `…image_alt`。換了圖片而沒有寫說明時是 `alt=""`，不會留著主題照片的說明 |
| `data-edit-list="page.content.faq.items"` | 只裝元素的容器 | 可以增加、刪除、重排的清單。裡面每個元素是一種版型，欄位寫 `data-edit="item.title"` |
| `data-edit-label="page.content.plans.head_1"` | 有 `data-label` 的表格儲存格 | 手機上顯示的欄位名稱，跟著同名的 `<th data-edit>` 改 |
| `data-edit-box` | 包住清單的區塊 | 清單被清空時，整個區塊不顯示；清單裡沒有一筆可用時，當作沒有填，顯示原來的文字 |

- 名稱固定三段：`page.content.區塊.欄位` 是這一頁的文件（鍵與類型都是 `home`、`about`、`services`、`news` 或 `contact`），`global.區塊.欄位` 是全站共用的文件（鍵與類型都是 `global`），例如頁首與頁尾。
- 清單的每一筆先找文字相同的版型，再用同一個位置的，都用完時重複使用。沒填的欄位不顯示，不會出現主題的示範文字；表格的格子會留著，欄位才不會錯開。
- 文字一律跳脫；圖片只收 `/assets/…` 與設定的圖片來源。`data-edit` 裡不能有插槽或區塊。守門會指出放錯的地方。
- 不能在後台改的：選單（包括選單裡的補充資料）、表單和表單旁的試算摘要、圖示、連結的目的地，以及 `site.config.json` 的資料和它們的名稱（例如「地址」「電話」）。
- 表格：每一欄的名稱、每一列、表格說明都可以改；**欄位的數目與順序不能改**。樣式不要用欄位名稱找儲存格（`td[data-label="…"]`），名稱可能被改掉，要用位置（`td:nth-of-type(2)`）。

`content.schema.json` 是同一份清單給平台的說法，格式是平台的內容 schema（`"format": 2`）。守門會比對它和樣板：少了、多了、種類不同或預設值不同都失敗。改了樣板的文字後執行 `node scripts/content-schema.mjs --write`。

啟用的順序：

1. 先換掉主題的示範文字（見「上線前檢查」）。**還有示範文字時不要註冊**：平台會用檔案裡的預設值建立每一頁的第一份草稿。
2. 由人在平台註冊這個檔案（`PUT /api/v1/admin/sites/{id}/content/schema`），先用 `?dry_run=true` 看報告。沒有任何程式會自動註冊。
3. 在後台修改並發佈，網站約一分鐘內更新。之後改了樣板的文字或換了主題，要再註冊一次。

發佈過的文字以平台為準：之後改樣板的預設值，不會改到已經發佈的那一段。

## 文字的換行

文章內文，以及後台填的文字，核心會把日期、數字與單位、段落最後三個字包進 `<span class="b-nw">`，樣式讓它們不拆成兩行。不增加、不刪除、也不改變任何字元，所以複製、搜尋與朗讀的內容不變；`pre` 與 `code` 裡不處理。

## 選單

`<details>` 裡有 `<nav>` 的頁面，核心會載入 `/_core/menu.js`：按 Esc、焦點離開或點選單以外的地方時收起來。沒有 JavaScript 時選單照常開關。

## 表單

樣板寫欄位，其餘由核心加上：防機器人的隱藏欄位、狀態文字、錯誤訊息、送不出去時的電話與信箱、瀏覽器程式。

```html
<form method="post" data-form="contact"> … <button type="submit">送出</button></form>
```

- `data-form` 是平台上那份表單的鍵，欄位的 `name` 是欄位的鍵。每頁最多一個表單，不能放在 `{{#each}}` 裡。
- 表單要先在平台後台建立。`node scripts/form-definitions.mjs` 會印出主題帶來的定義，並填入網站名稱。
- 可用的欄位：文字、`email`、`tel`、`date`、`textarea`、`select`、單選，以及核取方塊。單獨一個核取方塊代表「同意」，`name` 一定要是 `consent`；放在 `<fieldset>` 裡、`name` 相同的一組代表可複選，至少兩個，`value` 是平台上那個選項的文字。其他寫法守門會失敗。
- 有 `setup/forms.json` 時，守門會比對欄位名稱、類型、選項與必填欄位。不同就失敗，因為平台每次都會拒絕那樣的表單。
- `core-` 開頭的 `class` 與 `id` 留給核心，樣板不能用。
- 表單旁邊（同一個父元素）可以放 `data-state="sent"` 與 `data-state="failed"` 兩個區塊，平常加上 `hidden`。送出後核心會打開其中一個，並換掉第一個 `<p>` 的文字。`sent` 裡的 `<dl>` 會換成客人填的值，沒有對應欄位的那一列會拿掉。
- 送出後沒有收到平台的回應時，畫面會說「不確定有沒有送到」，網站不會自己重送。內容相同時，再按一次會帶同一個 `Idempotency-Key`，支援的平台只收一筆；網站無法得知平台是否支援，所以說法不變。只有送出前就沒有網路，才會說「還沒有送出」。
- **防機器人驗證**：平台的表單預設要驗證。把 Cloudflare Turnstile 的**網站金鑰**（公開的那一把）填在 `site.config.json` 的 `turnstileSiteKey`，**密鑰**只放在平台。沒填時，平台會拒絕這個表單送出的資料，除非在平台上把那份表單的驗證關掉。Cloudflare 公開的測試金鑰只能在本機用，`check-live.mjs` 會擋下；有表單卻沒填金鑰時，它會提醒，但不擋。

內容安全政策只在需要的頁面放寬：有表單的頁面可以連到平台；同時有網站金鑰時，才加上 `https://challenges.cloudflare.com`。其他頁面與 `public/_headers` 不變。

## 流量統計

`site.config.json` 的 `"traffic": true` 讓每次看頁面送出一筆紀錄：路徑、來源網站的主機、`utm_source`。平台的流量功能開啟後再打開，否則每一頁都會有一個失敗的請求（畫面不受影響）。

不使用 cookie，也不送任何識別碼。瀏覽器設定「不要追蹤」或 GPC 時不送。
網址帶有 `utm_*` 時，這些標籤會留在那個分頁（`sessionStorage`），送出表單或關掉分頁就清除，用來得知客人從哪個活動來填表單。有表單或開啟流量統計時才會這樣做；網站的隱私說明應該寫到這一點。

## 搜尋引擎

- `/sitemap.xml`：所有頁面，不含設為 noindex 的，也不含設定還沒載入的。
- `/robots.txt`：後台的 robots 內容，沒有時允許全部，最後都附上 sitemap 的網址。這兩個檔案都來自快照，平台離線時照常回應。快照讀不到、平台也沒有回應時回 503，因為不知道網站擁有者設了什麼規則。設為 noindex 的頁面不要在 robots 裡禁止，否則搜尋引擎看不到 noindex。
- 不是 `siteUrl` 主機的網址（例如 `workers.dev`），所有頁面都回 `X-Robots-Tag: noindex`。靜態檔案由 Cloudflare 直接回應，標頭來自 `public/_headers`：預設 noindex，只有 `siteUrl` 的主機拿掉。
- **轉址**：找不到頁面時才向平台查，有轉址時在記憶體放 5 分鐘，沒有時放 60 秒，所以看過 404 之後才新增的轉址，約一分鐘內生效。網址結尾有 `/` 時，先看去掉 `/` 之後有沒有這一頁，沒有才查轉址：先查原本的寫法，再查去掉 `/` 的。目的地必須是這個網站現在有的頁面，否則當作沒有這筆轉址（記在日誌 `redirect_to_no_page`）；所以不會轉到別的網站，也不會繞圈。查詢字串會保留。
- 改了 slug 時，平台**不會**自動建立舊網址的轉址，要在後台另外新增。
- 平台沒有回應時，沿用記憶體裡先前的答案；沒有查過的網址回 503 而不是 404，因為它可能已經搬走。
- 每個執行個體每分鐘最多查 30 個不同的網址（最多 60 次請求；有中文又以 `/` 結尾的算兩個），超過時和上一項相同。`/favicon.ico`、`/apple-touch-icon…` 與 `/.` 開頭的網址不查，直接回 404。
- 分享圖：依序用搜尋設定的分享圖、文章的封面、`site.config.json` 的 `shareImage`（只能是 `/assets/…` 或設定的圖片來源）。平台的圖片網址是 `imageOrigin` ＋ `imagePath` ＋ `/圖片鍵/large.webp`；圖片放在某個路徑底下時（例如本機 MinIO 的 `/ecommerce-media`），把那一段填在 `site.config.json` 的 `imagePath`，平常不用寫。

## 內容怎麼更新

頁面只讀 KV 快照。每個執行個體約每分鐘（60 到 75 秒）向平台確認一次。

- 一次最多載入 8 份、約 10 萬字，抓到一份就存一份；還沒載完時 10 秒後繼續。第一次有 100 份內容時約需兩分多鐘。
- 平台清單上沒有的，當次就下架。某一份抓不到時沿用它的舊版，其他照常更新，那一份 10 分鐘後再試。
- 平台沒有回應、回傳錯誤或格式不對時，畫面維持上一份好的內容。清單為空而回應正常，代表全部下架，網站會照做。
- KV 不能讀寫時改放在記憶體，直接向平台拿，次數有上限。
- KV 是空的、平台也沒有回應時，用 `setup/seed.json`。這時不知道有哪些內容，找不到的文章回 503 而不是 404，搜尋引擎才不會把它移除。
- 付費內容用清單上的 `version_tag` 判斷有沒有改。較舊的平台沒有這一欄，那時只在重新發佈後更新。
- 舊版內容（`v1:doc:*`）會留在 KV，不影響畫面。清理由人執行，步驟在平台的操作手冊。

## 草稿預覽

開後台給的預覽連結，或在 `/_preview` 貼上預覽碼。連結把預覽碼放在 `#` 後面，瀏覽器不會把那一段送給任何伺服器；頁面一開就先從網址列拿掉，再走和手動貼上相同的路。
預覽碼放在只有伺服器讀得到的 cookie，約 10 分鐘失效；
草稿只存在那一次請求，不寫入 KV，其他客人看不到。還沒發佈過的文件用**鍵**開啟（`/news/<鍵>` 或 `/<鍵>`），slug 要發佈後才有用。
