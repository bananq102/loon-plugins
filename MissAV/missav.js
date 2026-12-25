// MissAV 自動登入 — Loon 統一腳本 (Script v2 / 插件對象參數)
// $argument = { email, password, mode, notify, title, lang, enabled }
//
// 同一個檔案同時服務 Request 規則同 Response 規則:
//   - 有 $response → Response 處理(登入 API 回應捕捉 / HTML 注入)
//   - 只有 $request → Request 處理(語言轉址 / Cookie 注入 / 直連登入)
//
// 三種模式:
//   注入  把登入邏輯 JS 注入網頁,由 Safari 自己的 TLS 指紋發 fetch → 過得 Cloudflare
//   捕捉  攔截你自己手動登入嘅 /api/login 回應,抄低 Set-Cookie,之後注入落請求
//   直連  由 Loon 自己 POST 登入(實測會被 Cloudflare 挑戰擋,只作備用/實驗)

var PREFIX = 'missav_loon_';
var REPORT_PATH = '/__missav_loon_report';
// 版本:改動時同步更新。插件 #!date 要寫同一個 BUILD + VERSION(測試有漂移守衛)
var VERSION = 'v3.5';
var BUILD = '2026-12-25 15:38';
var STAMP = VERSION + ' (' + BUILD + ')';   // 例如 v3.1 (2026-10-22 19:20)
var TTL = 6 * 24 * 3600 * 1000;      // Cookie 最長保存 6 日
var RETRY_GAP = 10 * 60 * 1000;      // 登入失敗後冷卻 10 分鐘
var HINT_GAP = 12 * 3600 * 1000;     // 「請手動登入」提示最少間隔
var ATTRS = ['path', 'domain', 'expires', 'max-age', 'samesite', 'secure', 'httponly', 'priority', 'partitioned', 'version', 'comment'];
var LANGS = ['cn', 'en', 'ja', 'ko', 'ms', 'th', 'de', 'fr', 'vi', 'id', 'fil', 'pt'];
// 繁中係預設版本(無語言標記),已由 hreflang 證實
var LANG_MAP = { '繁體中文': '', '簡體中文': 'cn', 'English': 'en', '日本語': 'ja', '한국어': 'ko' };

var cfg = { email: '', password: '', mode: '注入(推薦)', notify: '全部', title: '', lang: '不轉換' };

function getArgs() {
  var a = {};
  if (typeof $argument === 'object' && $argument) a = $argument;
  else if (typeof $argument === 'string') { try { a = JSON.parse($argument); } catch (e) { a = {}; } }
  return {
    email: a.email || '',
    password: a.password || '',
    mode: a.mode || '注入(推薦)',
    notify: a.notify || '全部',
    title: a.title || '',
    lang: a.lang || '不轉換'
  };
}

function shortMode() {
  if (cfg.mode.indexOf('注入') === 0) return 'inject';
  if (cfg.mode.indexOf('捕捉') === 0) return 'capture';
  return 'direct';
}

function notify(kind, sub, body) {
  if (cfg.notify === '靜音') return;
  if (cfg.notify === '只失敗' && kind === 'ok') return;
  $notification.post(cfg.title, sub, body);
}

function findKey(obj, name) {
  if (!obj) return null;
  var keys = Object.keys(obj), i;
  for (i = 0; i < keys.length; i++) {
    if (keys[i].toLowerCase() === name.toLowerCase()) return keys[i];
  }
  return null;
}

function cookieStr(map) {
  return Object.keys(map).map(function (k) { return k + '=' + map[k]; }).join('; ');
}

function parseSetCookie(headers) {
  var k = findKey(headers, 'set-cookie');
  if (!k) return {};
  var raw = Array.isArray(headers[k]) ? headers[k].join(', ') : String(headers[k]);
  var map = {};
  var re = /([A-Za-z0-9_\-.%]+)=([^;,]*)/g;
  var m;
  while ((m = re.exec(raw))) {
    if (ATTRS.indexOf(m[1].toLowerCase()) === -1 && m[1] && m[2] !== '') map[m[1]] = m[2];
  }
  return map;
}

function reqCookies() {
  var h = $request.headers;
  var cur = {};
  var k = findKey(h, 'cookie');
  var raw = (k && h[k]) || '';
  raw.split(';').forEach(function (s) {
    var i = s.indexOf('=');
    if (i > 0) cur[s.slice(0, i).trim()] = s.slice(i + 1).trim();
  });
  return cur;
}

function storeKey() {
  var host = $request.url.match(/^https?:\/\/([^\/]+)/);
  return PREFIX + (host ? host[1] : 'missav.ws');
}

function readSaved() {
  try { return JSON.parse($persistentStore.read(storeKey()) || 'null'); } catch (e) { return null; }
}

function writeSaved(obj) {
  $persistentStore.write(JSON.stringify(obj), storeKey());
}

function injectCookies(cookieMap) {
  var h = Object.assign({}, $request.headers);
  var ck = findKey(h, 'cookie') || 'Cookie';
  h[ck] = cookieStr(Object.assign({}, reqCookies(), cookieMap));
  $done({ headers: h });
}

// ───────────────────────── Request 階段 ─────────────────────────

function langRedirect(sel) {
  if (!(sel in LANG_MAP)) return false;
  var target = LANG_MAP[sel];
  var h = $request.headers;
  var ak = findKey(h, 'accept');
  var accept = (ak && h[ak]) || '';
  if ($request.method !== 'GET' || accept.indexOf('text/html') === -1) return false;

  var m = $request.url.match(/^(https?:\/\/[^\/?#]+)([^?#]*)(.*)$/);
  if (!m) return false;
  var parts = m[2].split('/').filter(Boolean);

  var style = null, cur;
  if (parts.length && LANGS.indexOf(parts[0]) !== -1) { style = 'prefix'; cur = parts.shift(); }
  else if (parts.length > 1 && LANGS.indexOf(parts[parts.length - 1]) !== -1) { style = 'suffix'; cur = parts.pop(); }

  if (cur === undefined) {
    if (!target || parts.length) return false; // 無語言標記:只處理首頁
    parts.push(target);
  } else {
    if (cur === target) return false;
    if (target) { style === 'prefix' ? parts.unshift(target) : parts.push(target); }
  }

  $done({ response: { status: 302, headers: { Location: m[1] + '/' + parts.join('/') + m[3] } } });
  return true;
}

function directLogin(host, now) {
  $httpClient.post({
    url: 'https://' + host + '/cn/api/login',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': $request.headers[findKey($request.headers, 'user-agent')] || '',
      Cookie: cookieStr(reqCookies()),
      Origin: 'https://' + host,
      Referer: 'https://' + host + '/'
    },
    body: JSON.stringify({ email: cfg.email, password: cfg.password, remember: true }),
    alpn: 'h2'
  }, function (err, resp, data) {
    var status = resp && resp.status;
    var text = String(data === undefined ? '' : data);
    console.log('[MissAV] ' + STAMP + ' direct login err=' + err + ' status=' + status + ' body=' + text.slice(0, 200));
    var ck = (!err && status && status >= 200 && status < 300) ? parseSetCookie(resp.headers) : {};
    if (!Object.keys(ck).length) {
      var prev = readSaved() || {};
      prev.failTs = Date.now();
      writeSaved(prev);
      notify('fail', '直連登入失敗', err ? String(err) : ('HTTP ' + status + ' ' + text.slice(0, 80)));
      return $done({});
    }
    var merged = Object.assign({}, (readSaved() || {}).cookie || {}, ck);
    writeSaved({ cookie: merged, ts: Date.now(), via: 'direct' });
    notify('ok', '直連登入成功', host);
    injectCookies(merged);
  });
}

function parseQuery(url) {
  var out = {};
  var i = url.indexOf('?');
  if (i === -1) return out;
  url.slice(i + 1).split('&').forEach(function (kv) {
    var j = kv.indexOf('=');
    if (j <= 0) return;
    var k = kv.slice(0, j), v = kv.slice(j + 1);
    try { v = decodeURIComponent(v.replace(/\+/g, ' ')); } catch (e) {}
    out[k] = v;
  });
  return out;
}

// 注入 JS 主動打嘅回報通道:Loon 直接攔截、寫日誌、回 204,唔會打上游
// 用途:Response Script 冇反應時,仍然睇得到瀏覽器內嘅登入結果
function handleReport() {
  var o = parseQuery($request.url);
  var msg = '[MissAV] ' + STAMP + ' report ev=' + (o.ev || '?');
  ['status', 'len', 'user', 'n', 'm', 'hint'].forEach(function (k) {
    if (o[k] !== undefined && o[k] !== '') msg += ' ' + k + '=' + o[k];
  });
  console.log(msg);

  if (o.ev === 'login') {
    var okStatus = /^2/.test(o.status || '');
    if (okStatus) notify('ok', '登入成功(瀏覽器)', 'HTTP ' + o.status);
    else notify('fail', '登入失敗(瀏覽器)', 'HTTP ' + (o.status || '?') + (o.hint ? ' ' + o.hint.slice(0, 80) : ''));
  } else if (o.ev === 'err' || o.ev === 'fatal') {
    notify('fail', '注入腳本出錯', String(o.m || '').slice(0, 120));
  } else if (o.ev === 'checkfail') {
    notify('fail', '登入狀態檢查失敗', String(o.m || '無法取得 /api/actresses 回應').slice(0, 120));
  } else if (o.ev === 'nocreds') {
    notify('fail', '未設定帳號', 'Email 或密碼為空');
  }

  $done({
    response: {
      status: 204,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
      body: ''
    }
  });
}

function handleRequest() {
  var url = $request.url;
  cfg = getArgs();
  if (url.indexOf(REPORT_PATH) !== -1) return handleReport();
  if (/\/api\/login|\/cdn-cgi\//.test(url)) return $done({});

  var mode = shortMode();
  // 靜態資源唔使 log;注入模式連處理都唔使,捕捉模式仍要注入 Cookie(靜默)
  var isAsset = /\.(?:jpe?g|png|gif|webp|avif|svg|ico|css|js|mjs|woff2?|ttf|mp4|webm|m3u8|ts)(?:\?|$)/i.test(url);
  if (isAsset && mode === 'inject') return $done({});
  if (!isAsset) console.log('[MissAV] ' + STAMP + ' hit ' + $request.method + ' ' + url + ' mode=' + mode + ' email=' + (cfg.email ? 'set' : 'EMPTY'));

  if (langRedirect(cfg.lang)) return;
  if (mode === 'inject') return $done({}); // 注入模式由瀏覽器自己登入,唔需要改請求

  // 捕捉模式唔需要帳密,只沿用手動登入捕捉到嘅 Cookie;只有直連先要
  if (mode === 'direct' && (!cfg.email || !cfg.password)) {
    notify('fail', '未設定帳號', 'Email 或密碼為空');
    return $done({});
  }

  var host = url.match(/^https?:\/\/([^\/]+)/)[1];
  var now = Date.now();
  var saved = readSaved();

  if (mode === 'direct' && saved && saved.failTs && now - saved.failTs < RETRY_GAP) {
    console.log('[MissAV] ' + STAMP + ' in retry cooldown');
    return $done({});
  }

  if (mode === 'direct') return directLogin(host, now);

  // 捕捉模式:只做 Cookie 注入
  if (saved && saved.cookie && Object.keys(saved.cookie).length) {
    var age = now - (saved.ts || 0);
    if (age > TTL) {
      if (!saved.hintTs || now - saved.hintTs > HINT_GAP) {
        saved.hintTs = now;
        writeSaved(saved);
        notify('fail', 'Cookie 已過期', '請喺瀏覽器手動登入一次');
      }
      return $done({});
    }
    console.log('[MissAV] ' + STAMP + ' inject ' + Object.keys(saved.cookie).join(',') + ' age=' + Math.round(age / 60000) + 'min');
    return injectCookies(saved.cookie);
  }

  if (!saved || !saved.hintTs || now - saved.hintTs > HINT_GAP) {
    writeSaved({ hintTs: now });
    notify('fail', '未捕捉到登入資料', '請喺 MissAV 網頁手動登入一次');
  }
  $done({});
}

// ───────────────────────── Response 階段 ─────────────────────────

function toText(b) {
  if (b === undefined || b === null) return '';
  if (typeof b === 'string') return b;
  return '';
}

function captureLogin() {
  var status = $response.status;
  var map = parseSetCookie($response.headers);
  var names = Object.keys(map);
  var body = toText($response.body);
  console.log('[MissAV] ' + STAMP + ' login response status=' + status + ' cookies=[' + names.join(',') + '] body=' + body.slice(0, 200));

  if (names.length && status >= 200 && status < 400) {
    var merged = Object.assign({}, (readSaved() || {}).cookie || {}, map);
    writeSaved({ cookie: merged, ts: Date.now(), via: 'capture' });
    notify('ok', '已捕捉登入 Cookie', names.join(', '));
  } else if (status >= 400) {
    console.log('[MissAV] ' + STAMP + ' login failed, no cookie stored');
  }
  $done({});
}

function buildInjectedJs() {
  var cred = JSON.stringify({ email: cfg.email, password: cfg.password }).replace(/</g, '\\u003c');
  var js = '(function(){try{'
    + "var K='missavLoonTs',A='missavLoonAtt',GAP=300000,R='__REPORT_PATH__?';"
    + 'function rep(q){try{fetch(R+q,{cache:"no-store"})}catch(e){}}'
    + 'var C=' + cred + ';'
    + 'function san(s){try{s=String(s);if(C.password)s=s.split(C.password).join("<password>");return s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/g,"<email>").slice(0,80)}catch(e){return ""}}'
    + 'var last=+(localStorage.getItem(K)||0);'
    + 'if(!C.email||!C.password){rep("ev=nocreds");return;}'
    + "fetch('/api/actresses/1016525/view',{credentials:'include',headers:{'Accept':'application/json'}})"
    + '.then(function(r){return r.ok?r.json():null})'
    + '.then(function(d){'
    + 'if(!d){try{localStorage.removeItem(K)}catch(e){}rep("ev=checkfail&m="+encodeURIComponent("check returned null"));return null;}'
    + 'rep("ev=check&user="+(d.user?"1":"0"));'
    + 'if(d.user){try{sessionStorage.removeItem(A)}catch(e){}return null;}'
    + "if(Date.now()-last<GAP){rep('ev=skip');return null;}localStorage.setItem(K,String(Date.now()));"
    + "var n=+(sessionStorage.getItem(A)||0);if(n>=2){rep('ev=limit');return null;}sessionStorage.setItem(A,String(n+1));"
    + "return fetch('/cn/api/login',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json','Accept':'application/json'},body:JSON.stringify({email:C.email,password:C.password,remember:true})})"
    + '.then(function(r){return r.text().then(function(t){return{status:r.status,text:t}})})'
    + '.then(function(res){rep("ev=login&status="+res.status+"&n="+(n+1)+"&len="+res.text.length+"&hint="+encodeURIComponent(san(res.text)));'
    + 'if(res.status>=200&&res.status<300){'
    // 登入成功:清走節流,令 reload 之後即刻再 check,睇登入狀態有冇真係變
    + 'try{localStorage.removeItem(K)}catch(e){}'
    + 'location.reload();}})'
    + '}).catch(function(e){var m=String(e);rep((/AbortError|Load failed|NetworkError|cancel/i.test(m)?"ev=abort&m=":"ev=err&m=")+encodeURIComponent(san(m)))})'
    + '}catch(e){try{rep("ev=fatal&m="+encodeURIComponent(san(String(e))))}catch(x){}}})();';
  // 注意:要成條字串串好之後才做替換,否則 .split 只會作用於最後一段 literal
  return js.split('__REPORT_PATH__').join(REPORT_PATH);
}

function injectHtml() {
  if ($response.status !== 200) { console.log('[MissAV] ' + STAMP + ' skip inject: status=' + $response.status); return $done({}); }
  var body = toText($response.body);
  if (!body) { console.log('[MissAV] ' + STAMP + ' skip inject: body not string'); return $done({}); }
  if (body.indexOf('data-missav-loon') !== -1) { console.log('[MissAV] ' + STAMP + ' skip inject: already injected'); return $done({}); }
  var idx = body.toLowerCase().lastIndexOf('</body>');
  if (idx === -1) { console.log('[MissAV] ' + STAMP + ' skip inject: no </body>'); return $done({}); }

  if (!cfg.email || !cfg.password) {
    console.log('[MissAV] ' + STAMP + ' skip inject: creds empty');
    var saved = readSaved() || {};
    if (!saved.hintTs || Date.now() - saved.hintTs > HINT_GAP) {
      saved.hintTs = Date.now();
      writeSaved(saved);
      notify('fail', '未設定帳號', 'Email 或密碼為空');
    }
    return $done({});
  }

  var js = buildInjectedJs();
  var tag = '<script data-missav-loon="1">' + js + '</script>';
  // meta 版 CSP 一併移除,否則注入腳本會被擋
  var cleaned = body.replace(/<meta[^>]+http-equiv\s*=\s*["']?content-security-policy[^>]*>/gi, '');
  idx = cleaned.toLowerCase().lastIndexOf('</body>');
  var out = cleaned.slice(0, idx) + tag + cleaned.slice(idx);

  var headers = Object.assign({}, $response.headers);
  Object.keys(headers).forEach(function (k) {
    if (/^content-security-policy(-report-only)?$/i.test(k) || /^content-(length|encoding)$/i.test(k) || /^etag$/i.test(k)) delete headers[k];
  });
  console.log('[MissAV] ' + STAMP + ' injected ' + js.length + ' bytes into ' + $request.url);
  $done({ status: $response.status, headers: headers, body: out });
}

function handleResponse() {
  cfg = getArgs();
  var mode = shortMode();
  if (/\/api\/login/.test($request.url)) return captureLogin();

  if (mode !== 'inject') return $done({});

  var ck = findKey($response.headers, 'content-type');
  var ct = (ck && $response.headers[ck]) || '';
  if (ct.indexOf('text/html') === -1) return $done({});
  return injectHtml();
}

if (typeof $response !== 'undefined' && $response) handleResponse();
else handleRequest();
