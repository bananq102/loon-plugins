// 測試「注入落網頁嗰段 JS」嘅行為(用假 fetch / localStorage)
const fs = require('fs'), vm = require('vm');
const SRC = fs.readFileSync(require('path').join(__dirname, '..', 'missav.js'), 'utf8');

function getInjectedJs() {
  const done = [];
  const ctx = {
    console: { log: () => {} }, Date, JSON, Math, Object, Array, String, RegExp, Number, setImmediate,
    $argument: { email: 'u@e.com', password: 'pw', mode: '注入(推薦)', notify: '靜音', title: '', lang: '不轉換' },
    $request: { url: 'https://missav.ws/dm339', method: 'GET', headers: {} },
    $response: { status: 200, headers: { 'Content-Type': 'text/html' }, body: '<body>x</body>' },
    $persistentStore: { read: () => null, write: () => true, remove: () => true },
    $notification: { post: () => {} },
    $httpClient: {},
    $done: (r) => done.push(r),
  };
  vm.createContext(ctx); vm.runInContext(SRC, ctx);
  return done[0].body.match(/<script data-missav-loon="1">([\s\S]*?)<\/script>/)[1];
}

// pageState: { loggedIn:bool, loginStatus:number, attemptGuard:number }
async function runInPage(js, pageState) {
  const calls = [], reloads = [], logs = [];
  const ls = {}, ss = {};
  const ctx = {
    console: { log: (m) => logs.push(String(m)) },
    Date, JSON, Math, Object, Array, String, Number, Promise,
    localStorage: {
      getItem: (k) => (k in ls ? ls[k] : null),
      setItem: (k, v) => { ls[k] = String(v); },
      removeItem: (k) => { delete ls[k]; },
    },
    sessionStorage: {
      getItem: (k) => (k in ss ? ss[k] : null),
      setItem: (k, v) => { ss[k] = String(v); },
      removeItem: (k) => { delete ss[k]; },
    },
    location: { reload: () => reloads.push(1) },
    fetch: (url, opts) => {
      calls.push({ url, opts });
      if (url.indexOf('/__missav_loon_report') === 0) {
        return Promise.resolve({ ok: true, status: 204, text: () => Promise.resolve('') });
      }
      if (pageState.throwOn && url.indexOf(pageState.throwOn) !== -1) {
        return Promise.reject(new Error(pageState.throwMsg || ('boom ' + url)));
      }
      if (url.indexOf('/api/actresses/') === 0) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ user: pageState.loggedIn ? { id: 1 } : null }) });
      }
      const st = pageState.loginStatus;
      return Promise.resolve({ status: st, text: () => Promise.resolve(pageState.loginBody || (st < 300 ? '{"user":{"id":1}}' : '{"message":"error"}')) });
    },
  };
  Object.assign(ls, pageState.initLs || {});
  Object.assign(ss, pageState.initSs || {});
  if (pageState.attemptGuard) ss['missavLoonAtt'] = String(pageState.attemptGuard);
  vm.createContext(ctx); vm.runInContext(js, ctx);
  await new Promise(r => setTimeout(r, 80));
  return { calls, reloads, logs, ls, ss };
}

const ok = [], bad = [];
const check = (n, c, e) => (c ? ok : bad).push(n + (c ? '' : ' <<< ' + (e || '')));

(async () => {
  const js = getInjectedJs();

  // A. 未登入 → 應 POST /cn/api/login 並 reload
  let r = await runInPage(js, { loggedIn: false, loginStatus: 200 });
  const post = r.calls.find(c => c.url === '/cn/api/login');
  check('A 有 POST /cn/api/login', !!post, JSON.stringify(r.calls));
  check('A 用 relative URL(同源)', post && post.url.charAt(0) === '/');
  check('A credentials include', post && post.opts.credentials === 'include');
  let body = {};
  try { body = JSON.parse(post.opts.body); } catch (e) {}
  check('A body 正確', body.email === 'u@e.com' && body.password === 'pw' && body.remember === true, post && post.opts.body);
  check('A 成功後 reload', r.reloads.length === 1, JSON.stringify(r.reloads));
  // 登入成功會清走節流,好讓 reload 後即刻再 check 一次
  check('A 成功後清走節流', !('missavLoonTs' in r.ls), JSON.stringify(r.ls));

  // B. 已登入 → 唔應登入、唔 reload
  r = await runInPage(js, { loggedIn: true, loginStatus: 200 });
  check('B 已登入唔 POST', !r.calls.some(c => c.url === '/cn/api/login'), JSON.stringify(r.calls));
  check('B 已登入唔 reload', r.reloads.length === 0);

  // C. 登入失敗(422) → 唔 reload
  r = await runInPage(js, { loggedIn: false, loginStatus: 422 });
  check('C 失敗唔 reload', r.reloads.length === 0, JSON.stringify(r.reloads));

  // D. 重試上限:已經試過 2 次 → 唔再 POST
  r = await runInPage(js, { loggedIn: false, loginStatus: 200, attemptGuard: 2 });
  check('D 達上限唔再試', !r.calls.some(c => c.url === '/cn/api/login'), JSON.stringify(r.calls));

  // E. v3.4:30 分鐘內登入過 → 照 check 登入狀態,但唔再 POST 登入
  {
    const ls = { missavLoonTs: String(Date.now()) };
    let n = 0;
    const ctx = {
      console: { log: () => {} }, Date, JSON, Object, Array, String, Number, Promise,
      localStorage: { getItem: (k) => (k in ls ? ls[k] : null), setItem: (k, v) => { ls[k] = String(v); } },
      sessionStorage: { getItem: () => null, setItem: () => {} },
      location: { reload: () => {} },
      fetch: (url) => {
        if (String(url).indexOf('/api/') === 0) n++;
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ user: null }), text: () => Promise.resolve('') });
      },
    };
    vm.createContext(ctx); vm.runInContext(js, ctx);
    await new Promise(r => setTimeout(r, 60));
    // 冷卻期內只可以打 check(/api/actresses),唔可以打 /cn/api/login
    check('E 冷卻期內只 check 唔登入', n === 1, 'api fetch calls=' + n);
  }

  // F. 登入成功 → 回報 ev=login&status=200,而且 hint 要遮蔽 email
  r = await runInPage(js, { loggedIn: false, loginStatus: 200, loginBody: '{"ok":1,"who":"u@e.com"}' });
  const repLogin = r.calls.map(c => c.url).filter(u => u.indexOf('/__missav_loon_report') === 0);
  check('F 有 login 回報', repLogin.some(u => /ev=login/.test(u) && /status=200/.test(u)), JSON.stringify(repLogin));
  check('F 回報有 check', repLogin.some(u => /ev=check/.test(u)), JSON.stringify(repLogin));
  {
    const hint = repLogin.map(u => decodeURIComponent(u)).join(' ');
    check('F 回報遮蔽 email', hint.indexOf('u@e.com') === -1 && hint.indexOf('<email>') !== -1, hint);
  }
  check('F 成功仍會 reload', r.reloads.length === 1);
  check('F 成功後清走節流(令 reload 後即刻再 check)', !('missavLoonTs' in r.ls), JSON.stringify(r.ls));
  check('F 回報帶嘗試次數 n=1', repLogin.some(u => /ev=login/.test(u) && /[&?]n=1/.test(u)), JSON.stringify(repLogin));

  // K. 模擬 reload:沿用上一步嘅 storage,今次已登入 → 應該即時 check 並回報 user=1(唔再被節流擋)
  {
    const k = await runInPage(js, {
      loggedIn: true, loginStatus: 200,
      initLs: JSON.parse(JSON.stringify(r.ls)),
      initSs: JSON.parse(JSON.stringify(r.ss)),
    });
    const rep = k.calls.map(c => c.url).filter(u => u.indexOf('/__missav_loon_report') === 0);
    check('K reload 後唔會被節流擋', !rep.some(u => /ev=skip/.test(u)), JSON.stringify(rep));
    check('K reload 後回報 user=1', rep.some(u => /ev=check/.test(u) && /user=1/.test(u)), JSON.stringify(rep));
    check('K reload 後唔會再登入', !k.calls.some(c => c.url === '/cn/api/login'), JSON.stringify(k.calls.map(c=>c.url)));
  }

  // L. v3.5:fetch 被取消(頁面跳轉)→ ev=abort,唔當出錯
  r = await runInPage(js, { loggedIn: false, loginStatus: 200, throwOn: '/api/actresses/', throwMsg: 'AbortError: The operation was aborted' });
  {
    const rep = r.calls.map(c => c.url).filter(u => u.indexOf('/__missav_loon_report') === 0);
    check('L 取消回報 ev=abort', rep.some(u => /ev=abort/.test(u)), JSON.stringify(rep));
    check('L 取消唔回報 ev=err', !rep.some(u => /ev=err/.test(u)), JSON.stringify(rep));
  }

  // G. 已登入 → 回報 ev=check&user=1,唔登入
  r = await runInPage(js, { loggedIn: true, loginStatus: 200 });
  const repG = r.calls.map(c => c.url).filter(u => u.indexOf('/__missav_loon_report') === 0);
  check('G 已登入回報 user=1', repG.some(u => /ev=check/.test(u) && /user=1/.test(u)), JSON.stringify(repG));
  check('G 已登入冇 login 回報', !repG.some(u => /ev=login/.test(u)), JSON.stringify(repG));

  // H. 未登入 → 回報 ev=check&user=0
  r = await runInPage(js, { loggedIn: false, loginStatus: 200 });
  const repH = r.calls.map(c => c.url).filter(u => u.indexOf('/__missav_loon_report') === 0);
  check('H 未登入回報 user=0', repH.some(u => /ev=check/.test(u) && /user=0/.test(u)), JSON.stringify(repH));

  // I. check 請求失敗 → 回報 ev=err 或 checkfail,唔會靜靜死
  r = await runInPage(js, { loggedIn: false, loginStatus: 200, throwOn: '/api/actresses/' });
  const repI = r.calls.map(c => c.url).filter(u => u.indexOf('/__missav_loon_report') === 0);
  check('I 失敗有回報', repI.some(u => /ev=(err|checkfail|fatal)/.test(u)), JSON.stringify(repI));

  // J. 登入失敗(422)→ 回報 status=422、唔 reload
  r = await runInPage(js, { loggedIn: false, loginStatus: 422 });
  const repJ = r.calls.map(c => c.url).filter(u => u.indexOf('/__missav_loon_report') === 0);
  check('J 失敗回報 422', repJ.some(u => /ev=login/.test(u) && /status=422/.test(u)), JSON.stringify(repJ));
  check('J 失敗唔 reload', r.reloads.length === 0);

  console.log(ok.map(s => 'PASS ' + s).join('\n'));
  console.log(bad.length ? '\nFAIL:\n' + bad.join('\n') : '\nALL PASS (' + ok.length + ')');
  process.exit(bad.length ? 1 : 0);
})();
