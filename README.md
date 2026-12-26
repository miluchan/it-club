# 老IT人俱樂部 知識庫 v1.3（Vercel + Neon）

由手機版（Python + SQLite）轉成雲端版：畫面與操作不變，資料改存在住火系統的 Neon 資料庫（資料表 `club_docs`、`club_atts`、`club_seq`，不會動到其他系統的資料表）。第一次使用時自動建表。

## 部署
1. 把本資料夾放到 GitHub（新 repo，例如 `it-club`）。
2. Vercel → Add New Project → 選這個 repo → Region 會依 vercel.json 用 sin1。
3. Storage → 連結住火系統用的那個 Neon 資料庫（自動產生 `DATABASE_URL`）。
4. Settings → Environment Variables：
   - `CLUB_PASSWORD`：群組密碼（至少 6 碼，給俱樂部成員）
   - `SESSION_SECRET`：登入 Cookie 簽章用的亂碼（32 字以上，自訂）
5. Deploy。開啟網址 → 查詢 → 輸入群組密碼登入（30 天內免再登入）。

## 舊資料搬移（手機版 club.db 有資料時）
```
python3 tools/sqlite2neon.py club.db > club-import.sql
```
把 `club-import.sql` 貼到 Neon 的 SQL Editor 執行。可重複執行；流水號會接續舊資料。
（目前上傳的 club.db 是空的，不需要搬。）

## 附件（v1.2 起存檔案本身）
- 新增／修改時選擇檔案上傳（可複選），每檔 3 MB 內、每篇最多 10 個；編號為「序號-順序」，刪掉的編號不重用。
- 檔案內容存在 `club_atts.data`（BYTEA），查詢清單不帶內容；點檔名才讀取。
- 點檔名：圖片、PDF、文字檔（txt/csv/md）、MP3/MP4 直接在文件下方顯示；其他類型（Word、Excel、壓縮檔、網頁檔…）一律下載，避免上傳的網頁在本站執行。
- 舊版只記錄路徑／網址的附件照常顯示（網址可點開）。
- 第一次部署 v1.2 時會自動在 `club_atts` 補上 name、mime、size、data 欄位，舊資料不受影響。
- 容量：Neon 免費方案儲存空間約 0.5 GB（與住火等系統共用），附件多時請留意用量。

## 與手機版的差異
- 修改／刪除的網址改為 `/api/docs?no=序號`（Vercel 免設定轉址）。
- 建立日期以台灣時間計算（伺服器在雲端用 UTC）。
- 序號用 `club_seq` 取號，多人同時新增不會重號；刪除後序號不重複使用。
- 刪除文件時附件一併刪除（資料庫 ON DELETE CASCADE）。
- 修改文件不會動到既有附件，只刪除你按「移除」的那幾個。

## 本機測試
`npm install && CLUB_PASSWORD=xxxxxx DATABASE_URL=... npm run dev` → http://localhost:3000

## v1.3
- 分類新增：數理/生化(13)、政經/軍事(14)、工程/工藝(15)、音樂/影劇(16)、繪畫/書法(17)。
- 清單主題一律完整顯示（可換行）；手機（寬度 760px 以下）建立者與建立日期移到第二行。
- 標題旁顯示版本 v1.3；首頁設定不快取，部署後手機重新整理即為新版。
