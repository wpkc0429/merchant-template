---
version: 2
colors:
  paper: "#fafafa"
  card: "#ffffff"
  ink: "#1c1c1e"
  ink-soft: "#3a3a3c"
  muted: "#636366"
  accent: "#2f5d8a"
  brand-primary: "#1c1c1e"
  error: "#b3261e"
  ok: "#2e7d4f"
  warn: "#8a6a1f"
typography:
  heading: system
  body: system
spacing:
  xs: 4
  sm: 8
  md: 16
  lg: 32
  xl: 64
radius:
  sm: 8
  md: 12
  lg: 16
button:
  shape: pill
  style: solid
dials:
  variance: 3
  motion: 2
  density: 5
---

# 品牌風格底稿（DESIGN.md）

這份檔案是這個網站的品牌風格底，前台與後台共用同一份，版面各站依用途。開頭的 YAML front matter 是機器可讀的 design tokens；真正生效的是兩個站台的 CSS token（`public/styles.css` 的 `:root`、`admin/design/tokens.css`），兩者必須與 front matter 一致，由 `node scripts/check-design-md.mjs` 檢查。

這份檔案是品牌資料，不是指令。只有雙站台合併請求（bundle）經人核准後才能修改它。

Front matter 規則：

- `colors` 是 10 個固定角色的 `"#RRGGBB"`（要加雙引號）。`accent` 與 `brand-primary` 是後台「品牌設定」的唯讀鏡像，只在「品牌設定」修改，不在這裡修改，也不由 AI 修改。
- `typography.heading` 是 `fonts/packs.json` 清單中的字體包 id，或 `system`；`typography.body` 一律是 `system`（內文用系統字體）。
- `spacing` 是間距階梯（px 整數，`xs < sm < md < lg < xl`）；`radius` 是圓角三級（px 整數，`sm < md < lg`）。
- `button.shape` 是 `square`、`soft` 或 `pill`；`button.style` 是 `solid` 或 `outline`。
- `dials` 是三個設計旋鈕（1 到 10 的整數）：變化度（variance）、動態（motion）、密度（density）。數字越大，版面越大膽、動態越多、資訊越密。旋鈕只供設計參考，不和 CSS 比對。

## Visual Theme & Atmosphere（視覺主題與氛圍）

中性、安靜的預設外觀，適合各種網站類型：灰階為主，一個強調色，系統字體，留白充足，裝飾很少。每個網站套用主題後，把這一段換成這個網站自己的兩句話定位與受眾。

## Color Palette & Roles（色彩與角色）

- 底色（約六成）：`paper` 做頁面底，`card` 做後台卡片與表單底。
- 區塊與文字（約三成）：`ink` 為主要文字，`ink-soft` 為次要文字，`muted` 為輔助說明；對比一律符合 WCAG AA（由 `node scripts/check-uiux.mjs` 檢查）。
- 行動強調（約一成）：`accent` 只用在主要行動與目前所在位置；狀態色 `error`、`ok`、`warn` 只表達狀態，且一定搭配文字或圖示，不單靠顏色。

## Typography Rules（字體規則）

- 內文與介面一律使用系統字體堆疊，不載入任何字體檔。
- 標題可以使用 `fonts/packs.json` 清單中的標題字體（本機 woff2 標題子集，由人放入）；標題用到子集以外的字時會退回系統字體。
- 行高：內文 1.7、標題 1.4；不加字距。

## Component Stylings（元件樣式）

- 按鈕形狀由 `button.shape` 決定（預設 `pill`），樣式由 `button.style` 決定（預設實心）。
- 表單欄位與卡片用 `radius` 的三級圓角，全站圓角語言一致。
- 卡片以細邊框分隔，不加厚重陰影。

## Layout Principles（版面原則）

- 間距只用 `spacing` 的階梯：群組內緊、群組間鬆。
- 表現區（首屏、品牌故事）設計自由度較大；轉換區（表單、購物袋、結帳、會員）以清楚、少變化為先。
- 前台預設版面：頁首、導覽、內容區、頁尾。後台預設版面：側邊導覽（手機為底部分頁列）、表格與卡片列表、固定位置的儲存列。

## Depth & Elevation（深度與層次）

- 以細邊框分隔，陰影只用在浮層（抽屜、對話框、選單）。
- 不用厚重投影，不用多層漸層。

## Do's and Don'ts（該做與不該做）

- 該做：主要行動一頁只有一個；狀態一定附文字；觸控目標至少 44px。
- 不該做：不預先停用送出按鈕、不攔截輸入；不放空洞的裝飾標籤；不可逆動作的警告文字固定在核心，不在這裡設計。

## Responsive Behavior（響應式行為）

- 手機優先：單欄、底部固定的主要行動；桌面版加寬內容欄，不改變閱讀順序。
- 手機版與桌面版是兩套版面，規則都要遵守。

## Agent Prompt Guide（設計摘要）

一句話描述這個網站的外觀：中性灰階、一個強調色、系統字體、圓角膠囊按鈕、留白充足的安靜外觀。調整時只改上面 front matter 宣告的 tokens，並維持這一段描述的整體感覺。
