# Loon plugins

MissAV 自動登入插件 v3.3。

個人 Loon 插件 + 腳本集合,iOS Loon 3.5.1 (983)+ 新版 Script 語法。

## 插件

| 插件 | 說明 | 安裝 |
|---|---|---|
| [`MissAV.plugin`](MissAV.plugin) | MissAV 自動登入。三種模式:注入(推薦,由 Safari 自己登入,過得 Cloudflare)/ 捕捉(沿用你手動登入嘅 Cookie)/ 直連(Loon 自己 POST,實測被 CF 403) | 見下 |

## MissAV 自動登入

### 版本標記
Loon 官方插件欄位 `#!date` **會原樣顯示**喺插件資訊,所以直接寫成:
```
#!date = 2026-12-25 14:34 (v3.3)
```
腳本每行日誌亦帶同一版本 (`[MissAV] v3.3 (2026-12-25 14:34) hit …`),
所以**日誌版本 = 插件版本**就代表遠程腳本已更新;版本唔同即係仲用緊緩存舊版。
`#!loon_version = 3.5.1(983)` 亦已標明(新版 Script 語法最低要求)。

### 安裝
1. Loon → 配置 → 插件 → 右上 `+` → 貼:
   ```
   https://raw.githubusercontent.com/bananq102/loon-plugins/main/MissAV/MissAV.plugin
   ```
2. 打開插件設定,填 Email / 密碼,模式揀 **注入(推薦)**。
3. 開啟 MITM 並安裝/信任 Loon 憑證(Loon → 設定 → MitM)。
4. 開 missav 網站。

### 模式
- **注入** — 攔截 HTML 文件,喺 `</body>` 前注入一段 JS,由瀏覽器自己以同源 `fetch` 做登入檢查同登入。用瀏覽器真 TLS 指紋,所以過得 Cloudflare。30 分鐘節流、每 tab 最多試 2 次。
- **捕捉** — 抄 `/api/login` 回應嘅 `Set-Cookie` 存入 `$persistentStore`,之後注入落所有請求。你手動登入一次即可。此模式唔需要填 Email/密碼。
- **直連** — `$httpClient` 自己 POST 登入。實測 Cloudflare 連 `GET /api/actresses/1016525/view` 都回 403 `Cf-Mitigated: challenge`,故此模式只作實驗。

### 日誌關鍵字(Loon → 日誌)
| 字串 | 含義 |
|---|---|
| `[MissAV] hit GET …` | 新腳本真係跑緊(唔係緩存舊版) |
| `[MissAV] injected NNNN bytes into …` | 注入成功 |
| `[MissAV] login response status=200 cookies=[…]` | 登入成功並捕捉到 Cookie |
| `[MissAV] skip inject: …` | 睇原因排查 |

### 風險
注入模式會令密碼出現喺該頁面 HTML 源碼(只在本機、只限該站 context,與油猴腳本風險等同)。介意請用「捕捉」模式。

## 檔案
```
MissAV.plugin     # Loon 插件(參數 + Script 規則 + MITM)
missav.js         # Request + Response 共用腳本
HANDOFF.md        # 交接文件:已驗證事實、架構、未驗證項
tests/            # Node vm 模擬 Loon 環境嘅測試(80 個斷言)
```

跑測試:
```bash
node tests/test_loon.js
node tests/test_inject.js
```

### 診斷:回報通道
注入 JS 會打 `/__missav_loon_report?ev=...`,由 Loon 攔截、寫入腳本日誌並回 204(唔會真嘅上網)。
所以即使 Response Script 冇反應,都可以喺日誌直接睇到瀏覽器內嘅登入結果:

| 日誌 | 意思 |
|---|---|
| `[MissAV] report ev=check user=0` | 未登入,即將自動登入 |
| `[MissAV] report ev=login status=200` | 登入成功 |
| `[MissAV] report ev=login status=403 …` | 被 Cloudflare 擋 |
| `[MissAV] report ev=skip` | 30 分鐘節流中(開私密分頁可即時重試) |
| `[MissAV] report ev=login status=200 n=1` | 第 1 次登入嘗試成功 |
| `[MissAV] skip inject: status=403` | 非 200 頁面(如 CF challenge),唔注入 |
