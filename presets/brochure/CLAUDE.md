# CLAUDE.md

這是一個形象官網：一個很小的 Cloudflare Worker，把 `views/` 的樣板加上後台發佈的內容組成 HTML。不賣東西，執行時沒有 npm 相依。

## 設計工作只改設計層

- 官網：`views/*.html`、`content.schema.json`、`public/styles.css`、`public/assets/`。
- 後台：`admin/design/`。
- 兩邊共用的 `DESIGN.md` 只能在 `design/bundle-*` 分支改，而且要和兩邊的 `:root` token 一致。

其他檔案都不要動：`core/`、`public/_core/`、`scripts/` 與 `admin/` 其餘部分是鎖定核心；`site.config.json`、`wrangler.jsonc`、`setup/`、`site.theme.json`、`public/_headers` 由網站擁有者管理。做不到時停下來說明，不要繞過。

1. 從目前的 commit 開 `design/storefront-<名稱>` 或 `design/admin-<名稱>` 分支。
2. 樣板只能用 `{{text}}`、`{{link}}`、`{{image}}`、`{{rich}}`、`{{#each}}`、`{{#if}}`。不能放 script、style、`style=` 或 `on*=`。
   改到有 `data-edit` 的文字時，再執行 `node scripts/content-schema.mjs --write`，讓 `content.schema.json` 的預設值跟著改。已有的 `data-edit` 名稱不要改也不要拿掉：網站擁有者在後台寫的文字靠它找到位置。
3. 改完執行，0 才算通過：

   ```bash
   node scripts/check-scope.mjs storefront --base <開分支前的 commit>   # 後台用 admin
   node scripts/check-uiux.mjs
   ```

4. 不推送、不合併、不部署。回報改了哪些檔案、守門結果與做不到的部分，等人核可。

**絕不執行任何 `--update`**：那會重寫核心的雜湊清單，只有人在審過核心變更後才能做。

## 示範內容

主題帶來的公司、價格、見證與數字都是虛構的。不要把它們寫進 `site.config.json` 或 `setup/seed.json`，也不要自己編真實網站的事實。

`setup/theme-report.json` 的 `sample_content` 與 `confirmation` 只有人能改。`node scripts/check-live.mjs` 會列出還不能上線的原因；
每次上傳到 Cloudflare 前都會自動執行，只有本機預覽（`npm run dev`）可以帶著示範內容，不要加 `--tunnel` 或 `--remote`，那會讓外人看得到。不要拿掉 `wrangler.jsonc` 的 `build`。
`node scripts/release.mjs deploy` 與 `rollback` 會改變正式網站，只有人能執行。`releases.json` 由它自己寫，不要手改。
