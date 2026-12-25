# MissAV 自動登入 → Loon 插件:交接文件 v2

## 目標
將油猴腳本 `MissAV Automatic login`(ChinaGodMan,v2026.3.31.1)移植成 iOS **Loon** 插件。
- 上游流程已核對原始碼(`missav-auto-login-helper.user.js`):頁面載入 → `GET /api/actresses/1016525/view` → `data.user === null` 就 `POST /cn/api/login`(`{email,password,remember:true}`)→ 成功 `location.reload()`。
- **上游冇 CSRF / XSRF token,冇自訂 header** —— 純 same-origin fetch,靠瀏覽器自己帶 Cookie。
- 用戶用繁中溝通(廣東話),偏好簡潔、可直接執行嘅指引。

## 環境
- Loon 3.5.2 (1005),Loon Tunnel,需要 MITM。
- **新版 Script 語法**(3.5.1 (983)+):https://nsloon.app/docs/Script/script_v2
- 已核對官方文件要點:
  - `request if ${url} ~= /regex/ then script(路徑, {${a}, ${b}}) with tag=..., timeout=..., debug=true, requires_body=true`
  - 插件對象參數 → `$argument` 為 Object;只可引用本插件 `[Argument]` 宣告嘅變量;Object 不可為空、不可重複。
  - Response Script **必須有 URL Guard**,而 URL 條件必須係整個條件嘅必要條件,否則規則無效。
  - 同一請求/回應最多命中一條 Script,三條 Response 規則按配置順序取第一條。
  - `$persistentStore.write(value, key)` —— **value 先,key 後**。
  - `$httpClient` 有 `alpn`、`node`、`auto-cookie` 等選項;`$done()` 每次執行只可呼叫一次。
- 遠程腳本有緩存,改完要喺 Loon 手動更新(插件 → 腳本 → 更新)。

## 本次 session 實測結果(2026-10-22)

| 測試 | 結果 |
|---|---|
| `GET https://missav.ws/api/actresses/1016525/view`(curl + DoH,無 CF cookie) | **403 `Cf-Mitigated: challenge`**,返回 `Just a moment...` HTML |
| 同上,用無頭 Chrome | 一樣卡喺 `🐴 請稍候...`(CF 擋自動化瀏覽器) |
| 本機 DNS 解析 missav.ws | 被 `family.cloudflare-dns.com (1.1.1.3)` 攔成 `0.0.0.0`;要 `curl --doh-url https://cloudflare-dns.com/dns-query` 先解析得 |

**結論:Cloudflare 連 API 嘅 non-browser 請求都出 challenge → `$httpClient` 由 Loon 自己 POST 登入呢條路基本上行唔通**(TLS/JA3 指紋同 Safari 唔同,又冇 JS 解得 challenge)。原 v1 腳本「登入成功」嘅判斷亦因此不可靠:`checkLogin()` 永遠回 `null`,即使登入失敗都會照存 cookie 兼報成功。

## 新架構:v2 三種模式

| 模式 | 做法 | 過唔過得到 CF |
|---|---|---|
| **注入(推薦,預設)** | Response Script 攔 HTML 文件,喺 `</body>` 前注入一段 JS,再由 **Safari 自己**以同源 fetch 做 check + login;順手刪走 `Content-Security-Policy` 同 `Content-Length` header 令注入腳本行得 | ✅ 用瀏覽器真指紋 |
| 捕捉 | Response Script 抄 `/api/login` 回應嘅 `Set-Cookie` 入 `$persistentStore`,Request Script 之後將 Cookie 注入所有請求 | ✅(前提:你手動登入過一次) |
| 直連 | 由 `$httpClient.post` 自己登入(v1 做法) | ❌ 實測 403,只留作實驗 |

注入模式細節(唔需要你手動做任何事):
1. 注入腳本有 30 分鐘節流(`localStorage.missavLoonTs`),避免每頁都打 API。
2. 每個 tab 最多試 2 次登入(`sessionStorage.missavLoonAtt`),防止無限 reload。
3. 登入成功(status 2xx)才 `location.reload()`,失敗只寫 console,唔會搞亂頁面。
4. 憑證用 `JSON.stringify` 跳脫後內嵌;URL 全部用相對路徑,永遠同源。

## 檔案
- `missav.js` —— 一個檔案同時做 Request 同 Response Script(靠 `typeof $response` 分流)。
- `MissAV.plugin` —— 參數(email/password/模式/通知/標題/版面語言/啟用)+ 1 條 Request + 2 條 Response 規則 + MITM。**`script(...)` 內嘅 raw URL 要改成你自己嘅**。
- `tests/test_loon.js` —— 用 Node `vm` 模擬 Loon 環境跑 27 個斷言。
- `tests/test_inject.js` —— 單獨測注入落網頁嗰段 JS,11 個斷言。
- 合計 38/38 PASS(2026-10-22 跑過)。

## 未驗證 / 風險
1. **網站 HTML 有冇 CSP**:注入模式會主動刪 `Content-Security-Policy`,所以應該冇問題;但如果佢用 meta tag 版 CSP,注入腳本可能被擋 → 到時轉「捕捉」模式。
2. **頁面 HTML 係唔係 string**:Loon 文件講非 binary body 係 String;如果實際係 `Uint8Array`,腳本會 log `skip inject: body not string` 並放行(唔會搞爛頁面)。
3. **登入回應格式**仍未見過真身(403 擋住)。注入模式下唔需要知道:狀態碼 2xx = 成功,睇 console log `[MissAV] login status=...` 就知。
4. **`/cn/api/login` 前綴**:上游對所有語言版本都用 `/cn/api/login`,照抄。如果實測 404,可能要跟頁面語言前綴。
5. **注入 = 密碼會出現喺頁面 HTML 源碼**(只喺本機、只喺該站頁面 context,同油猴腳本風險相同)。介意就用「捕捉」模式。

## 下一步
1. 已 host 喺 `https://raw.githubusercontent.com/stevendolike/loon-plugins/main/missav.js`(repo:stevendolike/loon-plugins,public),`MissAV.plugin` 內三處 URL 已填好,唔需要再改。
2. Loon 裝插件 → 填 Email/密碼 → 模式揀「注入(推薦)」→ 通知揀「全部」→ 開 MITM 並信任證書。
3. 開 missav 網頁,睇 Loon 日誌。要搵嘅字串:
   - `[MissAV] hit GET https://missav.ws/...` → 代表新腳本真係跑緊(唔再係緩存舊版)。
   - `[MissAV] injected NNNN bytes into ...` → 注入成功。
   - `[MissAV] login response status=200 cookies=[...]` → 登入成功而且捕捉到 cookie。
   - `[MissAV] skip inject: ...` → 睇後面原因,對應上面「未驗證」逐項排除。
   - 完全冇 `[MissAV] hit` → 遠程腳本仲係舊緩存,或者 URL 未改。

## 2026-10-22 第二輪實測(用戶日誌)

用戶提供嘅 Loon 記錄:

| Script | URL | 結果 |
|---|---|---|
| REQUEST `MissAV請求` | `https://missav.ai/dm339` | `[MissAV] injected 1229 bytes into …`(responseBody 326588 bytes) |
| REQUEST `MissAV請求` | `https://missav.ai/api/actresses/1016525/view` | `[MissAV] hit GET … mode=inject email=set` |
| REQUEST `MissAV請求` | `https://missav.ai/cn/api/login` | 只有 `Script done`(刻意跳過,正常) |
| RESPONSE `MissAV捕捉登入` | `/cn/api/login` | **完全冇記錄** |

推論(已證實部分):
- ✅ 注入成功,而且注入嘅 JS **真係跑咗** —— 否則唔會出現 `/api/actresses/...` 同 `/cn/api/login` 兩個請求。
- ❓ 但 Response Script 冇觸發 → 睇唔到登入 HTTP 狀態。可能係 response body 取不到(`requires_body=true`)、連線提早中斷,或 Loon 對該 XHR 回應冇行 response script。

## v3 改動(回報通道)

問題:Response 冇記錄時,瀏覽器內嘅結果完全不可見。解法係**唔再靠 Response Script**,改用一條「注入 JS → 自訂 URL → Loon 攔截」嘅通道:

1. 注入 JS 每步都打 `/__missav_loon_report?ev=…`:
   | ev | 內容 |
   |---|---|
   | `skip` | 30 分鐘節流中 |
   | `nocreds` | 未填帳密 |
   | `check` + `user=0/1` | 登入狀態檢查結果 |
   | `checkfail` | `/api/actresses` 冇正常回應 |
   | `limit` | 本 tab 已試 2 次 |
   | `login` + `status/len/hint` | **登入 HTTP 狀態 + body 長度 + 前 80 字** |
   | `err` / `fatal` | JS 例外 |
2. `missav.js` 嘅 Request Script 見到 `REPORT_PATH` 就**直接寫日誌 + 回 204**,唔打上游(零網絡足跡、零伺服器噪音)。
3. `hint` 經 `san()` 遮蔽 email(`xxx@yy` → `<email>`)並截 80 字,避免帳號／個資落通知。
4. Response Script 保留(捕捉模式仍要靠它拿 `Set-Cookie`),但登入規則嘅 `requires_body` 由 `true` 改 `false` —— 唔需要 body 就唔等,減少一個失敗點。

### 驗證
`node tests/test_loon.js` 37 + `node tests/test_inject.js` 21 = **58 個斷言全綠**,包括:
- 回報 URL 回 204、唔會 call `httpClient`;
- `ev=login&status=200/422` 分別出「登入成功/失敗」通知;
- 注入 JS 喺 check 成功／失敗／throw 三種情況下都會回報;
- `hint` 內嘅 email 一定被遮蔽;
- 冷卻期內零 `/api/` 請求。

## 下一步
1. Loon 手動更新遠程腳本(拉到 v3)。
2. 開一個**私密瀏覽分頁**開 missav(新 localStorage → 繞過 30 分鐘節流),睇日誌 `[MissAV] report ev=…`。
3. 見到 `ev=login status=` 就知登入成敗:
   - `status=2xx` → 成功,之後 reload 就係登入狀態。
   - `status=403` + hint 含 `Just a moment` → 連瀏覽器 context 都被 CF 擋,要轉策略。
   - `status=419/422` → 缺 CSRF,要喺注入 JS 內先攞 token。
   - `ev=checkfail` → `/api/actresses` 回應唔正常,要睇該請求嘅 status。

## 版本標記(2026-10-22 加)

官方插件欄位(已核對 nsloon.app/docs/Plugin):`#!name` / `#!desc` / `#!author` / `#!homepage` / `#!icon` / `#!system` / `#!system_version` / `#!loon_version` / **`#!date`** / `#!tag` / `#!type`。
其中 **`#!date` 會按原樣顯示**,所以本插件寫 `#!date = 2026-10-22 19:20 (v3.1)` —— 日期、時間、版本一次過睇到。
(`#!version` 係民間慣例,**官方冇呢個欄位**,唔會顯示,所以唔用。)

- `missav.js` 有 `VERSION` / `BUILD` / `STAMP`,**每行日誌都帶 STAMP**,例如
  `[MissAV] v3.1 (2026-10-22 19:20) hit GET …`。
- 由於 `#!date` 係靜態字串(`tag`/`date` 都唔接受變數),每次改動要**同時**改 `missav.js` 嘅兩個常數同插件 `#!date`。
- `tests/test_loon.js` 有漂移守衛:讀 `VERSION`/`BUILD` 再逐項檢查 `#!date`、`#!desc`、`#!loon_version` 同對得上,唔同步就 FAIL。
- 判斷有冇更新:比較**插件資訊顯示嘅 `#!date`** 同 **日誌行版本**;唔同 = 遠程腳本仲係緩存舊版。


## 2026-10-22 第三輪:登入 API 回 200(實證)

用戶日誌(v3.1 回報通道生效):

```
[MissAV] v3.1 (2026-10-22 19:20) report ev=login status=200 len=22 hint={"user":{"name":null}}
```

解讀:
- **`status=200`** → 請求真係到達伺服器,而且未被 Cloudflare 擋(唔係 403)、亦冇 419/422(即冇缺 CSRF)。**帳密被接受**。
- `hint` 係完整 body(只有 22 bytes)= `{"user":{"name":null}}` → 回傳咗 user 物件,只係 `name` 欄位為 null(該帳號冇設暱稱),**唔等於登入失敗**。
- 亦即「登入 API」呢一步已經通,剩下唯一問題係:**登入之後 session 有冇真係生效**(頁面／`/api/actresses` 認唔認得)。

### 診斷盲點(已修)
注入 JS 喺做 check 之前就寫咗 30 分鐘節流時間戳,所以登入成功 → reload 之後會命中節流 → 直接 `ev=skip`,**永遠睇唔到登入後嘅 check 結果**。

## v3.2 改動(睇登入有冇真係生效)

1. 登入成功(2xx)時 **清走節流**(`localStorage.removeItem`),令 reload 之後即刻再 check 一次 → 回報 `ev=check&user=0/1`。
2. 登入回報加 `n=`(第幾次嘗試,1-based),配合 `sessionStorage` 上限 2 次,最多兩輪就會停。
3. 測試加 K 案例:模擬 reload(沿用 storage)斷言「唔會被節流擋」、「回報 user=1」、「唔會再登入」。

### 點解讀結果
| 回報 | 意思 |
|---|---|
| `ev=check user=1`(reload 後) | 登入真正生效,完成 |
| `ev=check user=0`(reload 後) | 登入 API 收貨但 session 冇生效 → 下一步試「捕捉」模式或查 Set-Cookie |
| `ev=login status=200` 之後乜都冇 | 頁面冇 reload / 注入未跑 |

## 注意
- 唔好將真實 Email/密碼寫入腳本或 repo;經插件 `[Argument]` 傳入。
- 通知標題由 `title` 參數控制,系統仍會顯示 App 名「Loon」。

## v3.3 改動(2026-12-25,內容改進)

1. **捕捉模式唔再要求帳密**:之前冇填 Email/密碼會直接放行唔注入 Cookie,同「手動登入一次即可」嘅設計矛盾;而家只有直連模式先檢查帳密。直連失敗冷卻亦只影響直連,唔再擋捕捉模式注入。
2. **密碼跳脫**:注入憑證 JSON 嘅 `<` 轉做 `\u003c`,密碼含 `</script>` 都唔會打穿注入標籤;回報 `hint` 除遮 email 外,亦遮密碼本身。
3. **非 200 唔注入**:CF challenge 等錯誤頁唔再注入,避免白白燒 30 分鐘節流;`checkfail` 亦會清節流,下次入頁即刻重試(登入失敗則保留節流,防錯誤密碼狂試鎖帳號)。
4. **meta 版 CSP 移除**:除 header 外,`<meta http-equiv="Content-Security-Policy">` 一併刪;改 body 時同時刪 `Content-Encoding` 同 `ETag`。
5. **Cookie 合併**:捕捉/直連成功時同舊 Cookie 合併而唔係覆寫;空值(刪除用)Cookie 唔存;直連失敗唔再洗走已捕捉 Cookie。
6. **日誌降噪**:靜態資源(圖片/CSS/JS/字體/影片分片)唔再出 hit 日誌,注入模式直接靜默放行;回報日誌補返 `n=` 嘗試次數;未填帳密通知加 12 小時節流,唔再每頁彈。
7. **已登入重置嘗試次數**:`user=1` 時清 `sessionStorage` 計數,之後同 tab 登出都可以再自動登入。
8. **MITM 補 www 子域名**:live/ai/fans/media/com/missav123 嘅 www 版一併加入,同 Script 正則對齊。
9. 測試 54 + 26 = **80 個斷言全綠**;插件文本經 Loon `loon_plugin_validate` 驗證 `valid:true`(2026-12-25)。
10. `getArgs` 兼容 JSON 字串參數(profile 本地腳本行唔可以用物件字面量,只能傳字串)。
11. 2026-12-25 已本地裝入用戶 Loon(steven.lcf):先以永不命中嘅 dummy 規則經 `loon_script_add` 放低本地 `missav.js`,再 `loon_plugin_add` 本地 `MissAV.plugin`(script 路徑改本地檔名),插件已啟用,14 個 MITM 域名 loaded。GitHub 連接帳號 bananq102 入唔到 stevendolike/loon-plugins(404),用戶決定喺 bananq102 開新倉庫 loon-plugins,插件連結/作者/腳本 URL 已改指 bananq102/loon-plugins main 分支。帳密未填,等用戶喺插件設定填;真機登入流程未實測。
