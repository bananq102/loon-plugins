// Loon 模擬測試 — 用 vm 沙盒跑 missav.js 各條路徑
const fs = require('fs');
const vm = require('vm');
const SRC = fs.readFileSync(require('path').join(__dirname, '..', 'missav.js'), 'utf8');

function run(env) {
  const logs = [], notes = [], store = Object.assign({}, env.storeInit || {});
  const done = [];
  const ctx = {
    console: { log: (m) => logs.push(String(m)) },
    setTimeout, Date, JSON, Math, Object, Array, String, RegExp, Number,
    $argument: env.argument,
    $request: env.request,
    $response: env.response,
    $persistentStore: {
      read: (k) => (k in store ? store[k] : null),
      write: (v, k) => { if (v === undefined || v === null) delete store[k]; else store[k] = v; return true; },
      remove: () => true,
    },
    $notification: { post: (t, s, b) => notes.push([t, s, b]) },
    $httpClient: {
      post: (opts, cb) => { ctx.__lastHttp = opts; setImmediate(() => cb(null, env.httpResp.status ? env.httpResp : null, env.httpResp.body)); },
    },
    $done: (r) => done.push(r),
  };
  ctx.__store = store; ctx.__notes = notes; ctx.__logs = logs;
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx, { timeout: 5000 });
  return new Promise((res) => setTimeout(() => res({ done, logs, notes, store: ctx.__store, lastHttp: ctx.__lastHttp }), 60));
}

const ARGS = (mode) => ({ email: 'a@b.com', password: 'p@ss"w0rd', mode, notify: '全部', title: 'MissAV', lang: '不轉換' });
const HOST = 'missav.ws';
const ok = [];
const bad = [];
function check(name, cond, extra) { (cond ? ok : bad).push(name + (cond ? '' : '  <<< ' + (extra || ''))); }

(async () => {
  // ── 1. 注入模式:請求階段應放行,不改請求
  let r = await run({
    argument: ARGS('注入(推薦)'),
    request: { url: `https://${HOST}/dm339`, method: 'GET', headers: { 'User-Agent': 'UA', Accept: 'text/html' } },
  });
  check('1 注入/請求放行', r.done.length === 1 && Object.keys(r.done[0]).length === 0, JSON.stringify(r.done));
  check('1 有 hit 日誌', r.logs.some(l => l.includes('[MissAV]') && l.indexOf('hit ') !== -1), r.logs.join('|'));

  // ── 2. 注入模式:HTML 回應應被注入 + 移除 CSP
  const html = '<html><head></head><body><h1>hi</h1></body></html>';
  r = await run({
    argument: ARGS('注入(推薦)'),
    request: { url: `https://${HOST}/dm339`, method: 'GET', headers: {} },
    response: { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'self'" }, body: html },
  });
  const out = r.done[0] || {};
  const bodyOut = out.body || '';
  check('2 注入成功', bodyOut.includes('data-missav-loon') && bodyOut.indexOf('</script></body>') !== -1, String(bodyOut).slice(0, 120));
  check('2 注入位置正確', /<script data-missav-loon="1">[\s\S]*<\/script><\/body>/.test(bodyOut));
  check('2 CSP 已移除', !Object.keys(out.headers || {}).some(k => /content-security-policy/i.test(k)), JSON.stringify(out.headers));
  check('2 Content-Length 已移除', !Object.keys(out.headers || {}).some(k => /content-length/i.test(k)));
  check('2 憑證有跳脫', bodyOut.includes('p@ss\\"w0rd'), 'password escaping');
  check('2 保留 200', out.status === 200);
  // 注入內容語法本身要合法
  const inner = bodyOut.match(/<script data-missav-loon="1">([\s\S]*?)<\/script>/)[1];
  try { new vm.Script(inner); check('2 注入 JS 語法合法', true); } catch (e) { check('2 注入 JS 語法合法', false, e.message); }

  // ── 3. 重複注入防護
  r = await run({
    argument: ARGS('注入(推薦)'),
    request: { url: `https://${HOST}/dm339`, method: 'GET', headers: {} },
    response: { status: 200, headers: { 'Content-Type': 'text/html' }, body: '<body><script data-missav-loon="1">x</script></body>' },
  });
  check('3 已注入唔重複', r.done.length === 1 && Object.keys(r.done[0]).length === 0, JSON.stringify(r.done));

  // ── 4. 捕捉登入回應:存 Set-Cookie
  r = await run({
    argument: ARGS('捕捉'),
    request: { url: `https://${HOST}/cn/api/login`, method: 'POST', headers: {} },
    response: { status: 200, headers: { 'content-type': 'application/json', 'Set-Cookie': 'missav_session=abc123; path=/; httponly; samesite=lax, XSRF-TOKEN=zzz; path=/' }, body: '{"user":{"id":1}}' },
  });
  const saved = JSON.parse(r.store['missav_loon_' + HOST] || 'null');
  check('4 捕捉到 session', saved && saved.cookie && saved.cookie.missav_session === 'abc123', JSON.stringify(saved));
  check('4 過濾屬性', saved && !('path' in saved.cookie) && !('httponly' in saved.cookie), JSON.stringify(saved && saved.cookie));
  check('4 有成功通知', r.notes.some(n => n[1] === '已捕捉登入 Cookie'), JSON.stringify(r.notes));

  // ── 5. 捕捉模式:請求階段注入 Cookie
  r = await run({
    argument: ARGS('捕捉'),
    storeInit: { ['missav_loon_' + HOST]: JSON.stringify({ cookie: { missav_session: 'abc123' }, ts: Date.now() }) },
    request: { url: `https://${HOST}/dm339`, method: 'GET', headers: { Cookie: 'cf_clearance=keepme; missav_session=stale', Accept: 'text/html;q=1' } },
  });
  const hdr = (r.done[0] && r.done[0].headers) || {};
  check('5 Cookie 已注入', /missav_session=abc123/.test(hdr.Cookie || ''), JSON.stringify(hdr));
  check('5 保留原有 Cookie', /cf_clearance=keepme/.test(hdr.Cookie || ''), hdr.Cookie);

  // ── 6. 直連模式:POST 成功 → 存 + 注入
  r = await run({
    argument: ARGS('直連'),
    httpResp: { status: 200, headers: { 'set-cookie': 'missav_session=direct1; path=/' }, body: '{"user":{"id":1}}' },
    request: { url: `https://${HOST}/dm339`, method: 'GET', headers: { 'User-Agent': 'UA' } },
  });
  const saved2 = JSON.parse(r.store['missav_loon_' + HOST] || 'null');
  check('6 直連存到 cookie', saved2 && saved2.cookie.missav_session === 'direct1', JSON.stringify(saved2));
  check('6 直連有注入', /missav_session=direct1/.test(((r.done[0] || {}).headers || {}).Cookie || ''), JSON.stringify(r.done));
  check('6 有 Origin/Referer', r.lastHttp && r.lastHttp.headers.Origin === `https://${HOST}` && !!r.lastHttp.headers.Referer, JSON.stringify(r.lastHttp && r.lastHttp.headers));

  // ── 7. 直連模式:403 Cloudflare → 冷卻 + 失敗通知(唔會謊報成功)
  r = await run({
    argument: ARGS('直連'),
    httpResp: { status: 403, headers: {}, body: '<html>Just a moment...</html>' },
    request: { url: `https://${HOST}/dm339`, method: 'GET', headers: {} },
  });
  check('7 403 唔會存 cookie', !r.store['missav_loon_' + HOST] || !JSON.parse(r.store['missav_loon_' + HOST]).cookie, r.store['missav_loon_' + HOST]);
  check('7 有失敗通知', r.notes.some(n => n[1] === '直連登入失敗'), JSON.stringify(r.notes));

  // ── 8. 冷卻期內唔重試
  r = await run({
    argument: ARGS('直連'),
    storeInit: { ['missav_loon_' + HOST]: JSON.stringify({ failTs: Date.now() - 60000 }) },
    httpResp: { status: 200, headers: { 'set-cookie': 'x=1' }, body: '{}' },
    request: { url: `https://${HOST}/dm339`, method: 'GET', headers: {} },
  });
  check('8 冷卻期唔發請求', !r.lastHttp && r.logs.some(l => l.includes('cooldown')), r.logs.join('|'));

  // ── 9. 語言轉址:英文首頁 → /en
  r = await run({
    argument: Object.assign(ARGS('注入(推薦)'), { lang: 'English' }),
    request: { url: `https://${HOST}/`, method: 'GET', headers: { Accept: 'text/html' } },
  });
  const loc = (((r.done[0] || {}).response || {}).headers || {}).Location;
  check('9 英文轉址', loc === `https://${HOST}/en`, JSON.stringify(r.done));

  // ── 10. 語言轉址:已係 /cn,選簡中 → 唔轉
  r = await run({
    argument: Object.assign(ARGS('注入(推薦)'), { lang: '簡體中文' }),
    request: { url: `https://${HOST}/cn/dm339`, method: 'GET', headers: { Accept: 'text/html' } },
  });
  check('10 同語言唔轉', r.done.length === 1 && Object.keys(r.done[0]).length === 0, JSON.stringify(r.done));

  // ── 11. 選繁中(無前綴)→ 由 /cn/x 轉返 /x
  r = await run({
    argument: Object.assign(ARGS('注入(推薦)'), { lang: '繁體中文' }),
    request: { url: `https://${HOST}/cn/dm339`, method: 'GET', headers: { Accept: 'text/html' } },
  });
  const loc2 = (((r.done[0] || {}).response || {}).headers || {}).Location;
  check('11 轉返繁中', loc2 === `https://${HOST}/dm339`, JSON.stringify(r.done));

  // ── 12. 空帳號:注入模式唔應該注入,並通知
  r = await run({
    argument: { email: '', password: '', mode: '注入(推薦)', notify: '全部', title: '', lang: '不轉換' },
    request: { url: `https://${HOST}/x`, method: 'GET', headers: {} },
    response: { status: 200, headers: { 'Content-Type': 'text/html' }, body: '<body></body>' },
  });
  check('12 空帳號有提示', r.notes.some(n => n[1] === '未設定帳號'), JSON.stringify(r.notes));

  // ── 13. 非 HTML(JSON/XHR)唔注入
  r = await run({
    argument: ARGS('注入(推薦)'),
    request: { url: `https://${HOST}/api/search`, method: 'GET', headers: {} },
    response: { status: 200, headers: { 'Content-Type': 'application/json' }, body: '{"a":1}' },
  });
  check('13 JSON 唔注入', r.done.length === 1 && Object.keys(r.done[0]).length === 0, JSON.stringify(r.done));

  // ── 14. 站內 /api/login 請求唔會被 request script 干擾
  r = await run({
    argument: ARGS('捕捉'),
    request: { url: `https://${HOST}/cn/api/login`, method: 'POST', headers: {} },
  });
  check('14 login 請求放行', r.done.length === 1 && Object.keys(r.done[0]).length === 0, JSON.stringify(r.done));

  // ── 15. 回報通道:注入 JS 打 /__missav_loon_report → Loon 直接攔截並 log
  r = await run({
    argument: ARGS('注入(推薦)'),
    request: { url: `https://${HOST}/__missav_loon_report?ev=login&status=200&len=31&hint=%7B%22user%22%3A%7B%22id%22%3A1%7D%7D`, method: 'GET', headers: { Accept: '*/*' } },
  });
  const repResp = (r.done[0] || {}).response || {};
  check('15 回報有 log', r.logs.some(l => l.includes('[MissAV]') && l.indexOf('report') !== -1 && l.includes('ev=login') && l.includes('status=200')), r.logs.join('|'));
  check('15 回報回 204', repResp.status === 204, JSON.stringify(r.done[0]));
  check('15 回報唔會打上游', !r.lastHttp, 'should not call httpClient');
  check('15 登入成功有通知', r.notes.some(n => n[1] === '登入成功(瀏覽器)'), JSON.stringify(r.notes));

  // ── 16. 回報:登入失敗(422)
  r = await run({
    argument: ARGS('注入(推薦)'),
    request: { url: `https://${HOST}/__missav_loon_report?ev=login&status=422&hint=%7B%22message%22%3A%22bad%22%7D`, method: 'GET', headers: {} },
  });
  check('16 失敗有 log', r.logs.some(l => l.includes('ev=login') && l.includes('status=422')), r.logs.join('|'));
  check('16 失敗有通知', r.notes.some(n => n[1] === '登入失敗(瀏覽器)'), JSON.stringify(r.notes));

  // ── 17. 回報:注入腳本錯誤
  r = await run({
    argument: ARGS('注入(推薦)'),
    request: { url: `https://${HOST}/__missav_loon_report?ev=err&m=TypeError%3A%20x`, method: 'GET', headers: {} },
  });
  check('17 錯誤有 log', r.logs.some(l => l.includes('ev=err') && l.includes('TypeError')), r.logs.join('|'));
  check('17 錯誤有通知', r.notes.some(n => n[1] === '注入腳本出錯'), JSON.stringify(r.notes));

  // ── 18. 回報:已登入(user=1)唔應該發登入成功/失敗通知
  r = await run({
    argument: ARGS('注入(推薦)'),
    request: { url: `https://${HOST}/__missav_loon_report?ev=check&user=1`, method: 'GET', headers: {} },
  });
  check('18 已登入只 log', r.logs.some(l => l.includes('ev=check') && l.includes('user=1')) && r.notes.length === 0, JSON.stringify({ logs: r.logs, notes: r.notes }));

  // ── 19. 回報:check 失敗(未登入且要繼續登入)
  r = await run({
    argument: ARGS('注入(推薦)'),
    request: { url: `https://${HOST}/__missav_loon_report?ev=check&user=0`, method: 'GET', headers: {} },
  });
  check('19 未登入有 log', r.logs.some(l => l.includes('ev=check') && l.includes('user=0')), r.logs.join('|'));

  // ── 20. 版本標記:官方 #!date(原樣顯示)+ 每行日誌版本,並且唔准漂移
  {
    const plug = fs.readFileSync(require('path').join(__dirname, '..', 'MissAV.plugin'), 'utf8');
    const mv = SRC.match(/var VERSION = '([^']+)'/);
    const mb = SRC.match(/var BUILD = '([^']+)'/);
    check('20 missav.js 有 VERSION/BUILD', !!mv && !!mb, 'missing VERSION or BUILD');
    const ver = mv ? mv[1] : '<<none>>';
    const build = mb ? mb[1] : '<<none>>';
    const dateLine = (plug.split('\n').find(l => l.startsWith('#!date')) || '');
    check('20 插件有 #!date', !!dateLine, 'no #!date');
    check('20 #!date 帶 BUILD', dateLine.indexOf(build) !== -1, dateLine + ' vs ' + build);
    check('20 #!date 帶 VERSION', dateLine.indexOf(ver) !== -1, dateLine + ' vs ' + ver);
    check('20 插件有 #!loon_version', /^#!loon_version\s*=\s*3\.5\.1/m.test(plug), 'missing loon_version');
    check('20 插件 desc 帶版本', plug.split('\n')[1].indexOf(ver) !== -1, plug.split('\n')[1]);

    r = await run({
      argument: ARGS('注入(推薦)'),
      request: { url: `https://${HOST}/dm339`, method: 'GET', headers: { Accept: 'text/html' } },
    });
    check('20 hit 日誌帶版本+時間', r.logs.some(l => l.includes(ver) && l.includes(build) && l.indexOf('hit ') !== -1), r.logs.join('|'));

    r = await run({
      argument: ARGS('注入(推薦)'),
      request: { url: `https://${HOST}/__missav_loon_report?ev=check&user=0`, method: 'GET', headers: {} },
    });
    check('20 report 日誌帶版本+時間', r.logs.some(l => l.includes(ver) && l.includes(build) && l.indexOf('report') !== -1), r.logs.join('|'));
  }


  // ── 21. v3.3:捕捉模式唔需要帳密,照注入已捕捉 Cookie
  r = await run({
    argument: { email: '', password: '', mode: '捕捉', notify: '全部', title: '', lang: '不轉換' },
    request: { url: `https://${HOST}/dm339`, method: 'GET', headers: { Accept: 'text/html' } },
    storeInit: { ['missav_loon_' + HOST]: JSON.stringify({ cookie: { session: 'abc' }, ts: Date.now() }) },
  });
  check('21 捕捉無帳密照注入', ((r.done[0] || {}).headers || {}).Cookie === 'session=abc', JSON.stringify(r.done));

  // ── 22. v3.3:注入模式靜態資源靜默放行(唔 log)
  r = await run({
    argument: ARGS('注入(推薦)'),
    request: { url: `https://${HOST}/cover.jpg`, method: 'GET', headers: {} },
  });
  check('22 資源靜默放行', r.done.length === 1 && r.logs.length === 0, r.logs.join('|'));

  // ── 23. v3.3:非 200 HTML(CF challenge)唔注入
  r = await run({
    argument: ARGS('注入(推薦)'),
    request: { url: `https://${HOST}/dm339`, method: 'GET', headers: {} },
    response: { status: 403, headers: { 'Content-Type': 'text/html' }, body: html },
  });
  check('23 403 唔注入', !(r.done[0] || {}).body, JSON.stringify(r.done[0]));

  // ── 24. v3.3:meta CSP 移除 + 密碼含 </script> 唔會打穿注入標籤
  r = await run({
    argument: { email: 'a@b.com', password: 'x</script><script>alert(1)', mode: '注入(推薦)', notify: '全部', title: '', lang: '不轉換' },
    request: { url: `https://${HOST}/dm339`, method: 'GET', headers: {} },
    response: { status: 200, headers: { 'Content-Type': 'text/html', 'Content-Encoding': 'gzip', ETag: '"x"' },
      body: '<html><head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'"></head><body>hi</body></html>' },
  });
  const b24 = (r.done[0] || {}).body || '';
  check('24 meta CSP 已移除', !/http-equiv="Content-Security-Policy"/i.test(b24), b24.slice(0, 200));
  check('24 密碼 </script> 已跳脫', !b24.includes('x</script>') && b24.includes('\\u003c/script>'), b24.slice(0, 300));
  check('24 Encoding/ETag 已移除', !Object.keys((r.done[0] || {}).headers || {}).some(k => /content-encoding|etag/i.test(k)));

  // ── 25. v3.3:捕捉合併舊 Cookie,空值(刪除)Cookie 唔存
  r = await run({
    argument: ARGS('捕捉'),
    request: { url: `https://${HOST}/cn/api/login`, method: 'POST', headers: {} },
    response: { status: 200, headers: { 'Set-Cookie': 'session=new; Path=/, old=; Path=/' }, body: '{}' },
    storeInit: { ['missav_loon_' + HOST]: JSON.stringify({ cookie: { cf: 'keep', session: 'old' }, ts: 1 }) },
  });
  const saved25 = JSON.parse(r.store['missav_loon_' + HOST] || '{}');
  check('25 捕捉合併舊 Cookie', saved25.cookie && saved25.cookie.cf === 'keep' && saved25.cookie.session === 'new', JSON.stringify(saved25));
  check('25 空值 Cookie 唔存', saved25.cookie && !('old' in saved25.cookie), JSON.stringify(saved25));

  // ── 26. v3.3:回報日誌帶 n=
  r = await run({
    argument: ARGS('注入(推薦)'),
    request: { url: `https://${HOST}/__missav_loon_report?ev=login&status=200&n=2&len=22`, method: 'GET', headers: {} },
  });
  check('26 回報帶 n', r.logs.some(l => l.includes('n=2')), r.logs.join('|'));

  console.log(ok.map(s => 'PASS ' + s).join('\n'));
  console.log(bad.length ? '\nFAIL:\n' + bad.join('\n') : '\nALL PASS (' + ok.length + ')');
  process.exit(bad.length ? 1 : 0);
})();
