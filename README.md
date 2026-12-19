# 宜蘭五結 Villa 兩天一夜

網站：https://ckpsntpc6605.github.io/yilan-trip/

## 怎麼改行程（不需要任何帳號）
1. 打開網站，按右上角「✏️ 編輯行程」。
2. 改時間、地點、備註；座標可以按「在地圖上點」，或貼上 Google Maps 網址。
3. 按「💾 儲存」，第一次會問你的名字。大家重新整理就會看到；沒在編輯的人每 30 秒也會自動更新。

- 兩個人同時改時，後存的人會收到提醒，可以選擇覆蓋或載入最新版本。
- 「🕘 修改紀錄」可以看到每一次是誰改的，也可以一鍵還原到舊版本。舊版本永遠不會被刪掉。

## 架構
- 靜態網站放在 GitHub Pages：`index.html`、`app.js`、`style.css`。
- 資料存在 Supabase 的 `trip_versions` 資料表，每次儲存都新增一列（[supabase/setup.sql](supabase/setup.sql)）。
- Supabase 的網址和 anon key 寫在 [config.js](config.js)。
- [data.json](data.json) 是初始行程，資料表還是空的時候會用它；連不到 Supabase 時也會用它當備份顯示。

## 第一次設定 Supabase
1. 在 Supabase 後台 → SQL Editor，貼上 `supabase/setup.sql` 的內容並執行。
2. 到 Project Settings → API，把 Project URL 和 anon（publishable）key 填進 `config.js`。
