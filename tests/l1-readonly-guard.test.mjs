import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const dir = fs.mkdtempSync(path.join(os.tmpdir(),'maitian-ro-'));
const cfg = JSON.parse(fs.readFileSync(new URL('../config.maitian-l1.example.json',import.meta.url)));
Object.assign(cfg,{driver:'plugin',pluginDir:path.join(dir,'absent'),rootPath:dir,youtubeChannelId:'UCBRAND'});
process.env.MAITIAN_CONFIG = path.join(dir,'settings.json');
process.env.MAITIAN_DB = path.join(dir,'test.db');
fs.writeFileSync(process.env.MAITIAN_CONFIG,JSON.stringify(cfg),{mode:0o600});
const driver = await import('../src/driver.mjs');
const builtin = await import('../src/cdp-builtin.mjs');
const { chrome } = await import('../src/chrome-shim.mjs');
after(()=>fs.rmSync(dir,{recursive:true,force:true}));

test('发布入口在读取工程和打开浏览器前终止',()=>{
  for (const command of ['plan','run','submit','board','sync','adopt','mark']) {
    const result = spawnSync(process.execPath,['src/hub.mjs',command,'不存在的工程'],{encoding:'utf8',timeout:4000});
    assert.equal(result.status,1);
    assert.ok(result.stderr.includes(builtin.blockMessage),result.stderr);
    assert.equal(result.stdout,'');
  }
});
test('无需安装发布助手，配置即时切换时仍拦截上传和取链接',async()=>{
  const { normalizeSchedules } = await import('../src/schedules.mjs');
  assert.deepEqual(normalizeSchedules(cfg.schedules).daemon,{mode:'interval',minutes:60});
  assert.equal((await driver.load()).cdp,builtin);
  assert.equal((await driver.load()).pub,undefined);
  const {config}=await import('../src/feishu.mjs');
  config.readOnly=false;
  assert.equal(driver.isReadOnly(),true);
  await assert.rejects(driver.runBatch(),/只读/); await assert.rejects(driver.links(),/只读/);
  config.plugin='store'; assert.equal(driver.isReadOnly(),false);config.readOnly=true;
  assert.equal((await driver.load()).cdp,builtin);
});
test('只读体检使用六个数据页，识别扫码拦截、账号错选和关闭的平台',async()=>{
  const pages=builtin.readPages(cfg), seen=[];
  const config={...cfg,manualOnly:[],disabled:['xhs']};
  const states={
    channels:{href:pages.channels,text:'请扫码登录'},
    douyin:{href:pages.douyin,text:'创作者中心'},
    wechat:{href:pages.wechat+'?token=123',text:'管理'},
    youtube:{href:pages.youtube+'-other',text:'工作室'},
    x:{href:pages.x,text:'首页',nav:false},
  };
  const results=await builtin.checkLoginReadOnly(Object.keys(pages),{
    config,withTab:async(url,fn)=>{seen.push(url);return fn(Object.keys(pages).find(k=>pages[k]===url));},evaluate:async id=>states[id],
  });
  assert.deepEqual(seen.sort(),Object.keys(states).map(k=>pages[k]).sort());
  assert.equal(results.channels.ok,false);assert.equal(results.douyin.ok,true);assert.equal(results.wechat.ok,true);
  assert.equal(results.x.ok,false);assert.match(results.youtube.reason,/品牌频道不一致/);
  assert.throws(()=>builtin.assertYoutubeChannelUrl('https://studio.youtube.com/channel/OTHER?next=/channel/UCBRAND','UCBRAND'),/目标品牌频道/);
});
test('读取页面会传回值、报告异常并在超时后结束',async t=>{
  const send=t.mock.method(chrome.debugger,'sendCommand',async(target,method,params)=>{
    assert.deepEqual(target,{tabId:1});assert.equal(method,'Runtime.evaluate');
    assert.equal(params.awaitPromise,true);assert.equal(params.returnByValue,true);return {result:{value:42}};
  });
  assert.equal(await builtin.evaluate(1,'21*2'),42);
  send.mock.mockImplementation(async()=>({exceptionDetails:{text:'error'}})); await assert.rejects(builtin.evaluate(1,'bad'),/读取页面失败/);
  send.mock.mockImplementation(()=>new Promise(()=>{})); await assert.rejects(builtin.evaluate(1,'slow',5),/超时/);
});
test('点击只针对已定位的可见元素中心，遮挡时停止',async t=>{
  const methods=[];
  t.mock.method(chrome.debugger,'sendCommand',async(target,method,p)=>{
    if(method==='Runtime.evaluate') return {result:{value:methods.length?null:{x:10,y:15}}};
    methods.push([method,p.type,p.x,p.y]);return {};
  });
  assert.equal(await builtin.click(2,'element'),true);
  assert.deepEqual(methods,[['Input.dispatchMouseEvent','mousePressed',10,15],['Input.dispatchMouseEvent','mouseReleased',10,15]]);
  assert.equal(await builtin.click(2,'hidden'),false);
});

test('模拟品牌频道重定向时，作品与粉丝采集均不写历史',()=>{
  const fixture=path.join(dir,'channel-drift');
  fs.cpSync(new URL('../src/',import.meta.url),fixture,{recursive:true});
  fs.writeFileSync(path.join(fixture,'driver.mjs'),`
    export async function withTab(url,fn) {
      if (!url.startsWith('https://studio.youtube.com/channel/UCBRAND')) throw new Error('未按品牌频道打开');
      return fn(1);
    }
    export async function evaluate(tab,expr) {
      const href='https://studio.youtube.com/channel/OTHER';
      if (expr==='location.href') return href;
      if (expr.includes('href: location.href')) return {href,text:'Current subscribers 500'};
      throw new Error('错频道仍尝试读取作品');
    }
    export async function ensure() {}
    export async function sleep() {}
    export async function click() { throw Error("错频道不应点击任何页面"); }
  `);
  const code=`
    import assert from 'node:assert/strict';
    const { saveRegistration }=await import('./register.mjs');
    const { collectMetrics }=await import('./metrics.mjs');
    const { collectFollowers }=await import('./followers.mjs');
    const { db,getEpisode }=await import('./db.mjs');
    const saved=saveRegistration({title:'测试',platforms:{youtube:{enabled:true,url:'https://youtu.be/abcdefghijk'}}});
    await collectMetrics(getEpisode(saved.id));
    assert.match((await collectFollowers(['youtube'])).youtube,/目标品牌频道/);
    assert.match(db.prepare("SELECT result FROM logs WHERE action='metrics-error'").get().result,/目标品牌频道/);
    for(const table of ['samples','metrics','followers']) assert.equal(db.prepare('SELECT COUNT(*) n FROM '+table).get().n,0);
    db.close();
  `;
  const result=spawnSync(process.execPath,['--input-type=module','-e',code],{cwd:fixture,
    env:{...process.env,MAITIAN_DB:path.join(fixture,'offline.db')},encoding:'utf8',timeout:3000});
  assert.equal(result.status,0,result.stderr);
});
test('模拟周一巡检只跑体检、保活、采集和复盘归档',()=>{
  const fixture=path.join(dir,'scheduler');
  fs.cpSync(new URL('../src/',import.meta.url),fixture,{recursive:true});
  const configFile=path.join(fixture,'config.json');
  fs.writeFileSync(configFile,JSON.stringify({...cfg,accountTrafficAuto:false,rootPath:'/missing-nas',keepAlive:['xhs','channels','wechat']}));
  fs.renameSync(path.join(fixture,'schedule-runtime.mjs'),path.join(fixture,'one-cycle.mjs'));
  fs.writeFileSync(path.join(fixture,'schedule-runtime.mjs'),`
    import { runIfDue } from './one-cycle.mjs';
    export { runIfDue, watchScheduleFile } from './one-cycle.mjs';
    export async function watchSchedule(name,enabled,work){if(enabled())await runIfDue(name,work);}
  `);
  fs.writeFileSync(path.join(fixture,'driver.mjs'),`
    export const mode='direct';
    export async function checkLogin(ids){console.log('探测 '+ids.join(','));return Object.fromEntries(ids.map(id=>[id,{ok:true}]));}
    export async function ensure() {}
    export async function sleep(){throw Error('只读巡检抵达发布循环');}
    export async function close(){}
    export async function withTab(){throw Error('离线数据页');}
    export async function evaluate(){}
    export async function click(){}
  `);
  const preload=path.join(fixture,'time.mjs');
  fs.writeFileSync(preload,`const Real=Date;globalThis.Date=class extends Real {static now(){return +new Real('2026-12-14T10:10:00+08:00')}constructor(...a){super(...(a.length?a:[Date.now()]))}};`);
  const r=spawnSync(process.execPath,['--import',preload,path.join(fixture,'hub.mjs'),'daemon'],{env:{...process.env,
    MAITIAN_CONFIG:configFile,MAITIAN_DB:path.join(fixture,'offline.db'),HUB_NO_WEB:'1'},encoding:'utf8',timeout:3500});
  assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/探测 channels\n/);assert.match(r.stdout,/探测 wechat\n/);
  assert.doesNotMatch(r.stdout,/探测 .*xhs/);assert.match(r.stdout,/探测 douyin,channels,wechat,youtube,x/);assert.match(r.stdout,/麦田周报/);assert.doesNotMatch(r.stdout+r.stderr,/读不到 NAS|商店版|抵达发布循环/);
  const db=new DatabaseSync(path.join(fixture,'offline.db'));
  try { assert.match(db.prepare("SELECT value FROM meta WHERE key LIKE 'weekly:%'").get().value,/麦田周报/); }
  finally { db.close(); }
});

test('未配置飞书时通知不会发起网络请求且导入不篡改配置权限',async t=>{
  const { notify }=await import('../src/feishu.mjs');
  const network=t.mock.method(globalThis,'fetch',async()=>{throw Error('禁止联网');});
  await notify('离线通知',{quiet:true});
  assert.equal(network.mock.callCount(),0);
  const roCfg=path.join(dir,'perm-check.json');
  fs.writeFileSync(roCfg,JSON.stringify({...cfg,web:{...cfg.web,key:'perm-test-key'}}),{mode:0o644});
  fs.chmodSync(roCfg,0o644);
  const r=spawnSync(process.execPath,['--input-type=module','-e',"await import('./src/feishu.mjs')"],{
    env:{...process.env,MAITIAN_CONFIG:roCfg},encoding:'utf8',timeout:4000,
  });
  assert.equal(r.status,0,r.stderr);
  assert.equal(fs.statSync(roCfg).mode & 0o777,0o644);
});

test('只读体检覆盖抖音根页登出、公众号延迟跳转与异常细节脱敏，保活遇瞬时故障不误报掉线',async t=>{
  const pages=builtin.readPages(cfg);
  let wcPoll=0;
  const results=await builtin.checkLoginReadOnly(['douyin','wechat','channels'],{
    config:cfg,
    pause:async()=>{},
    withTab:async(url,fn)=>{
      if(url===pages.channels) throw new Error('ECONNREFUSED');
      return fn(url);
    },
    evaluate:async(url)=>{
      if(url===pages.douyin) return {href:'https://creator.douyin.com/',text:'我是创作者 抖音创作者服务平台'};
      if(url===pages.wechat){
        wcPoll++;
        return wcPoll<3 ? {href:'https://mp.weixin.qq.com/',text:'加载中'} : {href:'https://mp.weixin.qq.com/cgi-bin/home?token=998877',text:'公众号首页'};
      }
      return {href:url,text:'ok'};
    },
  });
  assert.equal(results.douyin.ok,false);
  assert.equal(results.wechat.ok,true);
  assert.equal(wcPoll,3);
  assert.equal(results.channels.ok,false);
  assert.equal(results.channels.transient,true);

  const send=t.mock.method(chrome.debugger,'sendCommand',async()=>({
    exceptionDetails:{text:'Uncaught',exception:{description:'TypeError: bad?token=secret123'}},
  }));
  await assert.rejects(builtin.evaluate(1,'boom'),err=>/TypeError: bad\?token=•••/.test(err.message) && !err.message.includes('secret123'));
  send.mock.restore();

  // 瞬时故障时 daemon keepAlive 不应把已登录平台翻为 out 或写 login-expired 日志
  const fixture=path.join(dir,'keepalive-transient');
  fs.cpSync(new URL('../src/',import.meta.url),fixture,{recursive:true});
  const configFile=path.join(fixture,'config.json');
  fs.writeFileSync(configFile,JSON.stringify({...cfg,accountTrafficAuto:false,keepAlive:['channels']}));
  fs.renameSync(path.join(fixture,'schedule-runtime.mjs'),path.join(fixture,'one-cycle.mjs'));
  fs.writeFileSync(path.join(fixture,'schedule-runtime.mjs'),`
    import { runIfDue } from './one-cycle.mjs';
    export { runIfDue, watchScheduleFile } from './one-cycle.mjs';
    export async function watchSchedule(name,enabled,work){if(enabled())await runIfDue(name,work);}
  `);
  fs.writeFileSync(path.join(fixture,'driver.mjs'),`
    export const mode='direct';
    export async function checkLogin(ids){return Object.fromEntries(ids.map(id=>[id,{ok:false,transient:true,reason:'读取后台失败，请重试'}]));}
    export async function ensure(){}
    export async function sleep(){}
    export async function close(){}
    export async function withTab(){throw new Error('ECONNREFUSED');}
    export async function evaluate(){}
    export async function click(){}
  `);
  const dbPath=path.join(fixture,'offline.db');
  const db=new DatabaseSync(dbPath);
  db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT); CREATE TABLE IF NOT EXISTS logs (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, episode_id TEXT, platform TEXT, action TEXT, result TEXT);');
  db.prepare('INSERT OR REPLACE INTO meta(key,value) VALUES (?,?)').run('login:channels','ok');
  db.prepare('INSERT OR REPLACE INTO meta(key,value) VALUES (?,?)').run('loginSince:channels',String(Date.now()-3600e3));
  db.close();
  const preload=path.join(fixture,'time.mjs');
  fs.writeFileSync(preload,`const Real=Date;globalThis.Date=class extends Real {static now(){return +new Real('2026-12-10T08:30:00+08:00')}constructor(...a){super(...(a.length?a:[Date.now()]))}};`);
  const r=spawnSync(process.execPath,['--import',preload,path.join(fixture,'hub.mjs'),'daemon'],{
    env:{...process.env,MAITIAN_CONFIG:configFile,MAITIAN_DB:dbPath,HUB_NO_WEB:'1'},encoding:'utf8',timeout:3500,
  });
  assert.equal(r.status,0,r.stderr);
  const checkDb=new DatabaseSync(dbPath);
  try {
    assert.equal(checkDb.prepare("SELECT value FROM meta WHERE key='login:channels'").get().value,'ok');
    assert.equal(checkDb.prepare("SELECT COUNT(*) n FROM logs WHERE action='login-expired'").get().n,0);
  } finally { checkDb.close(); }

  const { accountTargets }=await import('../src/account-targets.mjs');
  assert.deepEqual(accountTargets({readOnly:true,batches:[['xhs']]}).map(x=>x.id),['xhs']);
  assert.deepEqual(accountTargets({readOnly:true}).map(x=>x.id).sort(),['douyin','xhs']);
});

// 轻量离线 DOM 构造器：覆盖 tag / [attr] / [attr="v"] / [attr*="v"] 与后代选择器，用于真跑探针表达式
function makeMockDom(rootSpec, innerText = '') {
  const matchSimple = (el, part) => {
    const tagM = part.match(/^[a-z0-9-]+/i);
    if (tagM && el.tagName !== tagM[0].toUpperCase()) return false;
    for (const [, name, op, v1, v2, v3] of part.matchAll(/\[([a-z0-9-]+)(?:(\*?=)(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/gi)) {
      const hasAttr = Object.hasOwn(el.attrs, name);
      if (!op) { if (!hasAttr) return false; continue; }
      const val = v1 ?? v2 ?? v3 ?? '';
      const actual = hasAttr ? String(el.attrs[name]) : '';
      if (op === '=' && actual !== val) return false;
      if (op === '*=' && !actual.includes(val)) return false;
    }
    return true;
  };
  const matchChain = (el, chain) => {
    const parts = chain.trim().split(/\s+/);
    if (!matchSimple(el, parts[parts.length - 1])) return false;
    let cur = el.parentElement;
    for (let i = parts.length - 2; i >= 0; i--) {
      while (cur && !matchSimple(cur, parts[i])) cur = cur.parentElement;
      if (!cur) return false;
      cur = cur.parentElement;
    }
    return true;
  };
  const matchSelector = (el, sel) => String(sel || '').split(',').some(s => s.trim() && matchChain(el, s));
  const walk = (node, out = []) => {
    for (const ch of node.children) { out.push(ch); walk(ch, out); }
    return out;
  };
  const build = (spec, parent = null) => {
    const el = {
      tagName: String(spec.tag || 'div').toUpperCase(),
      attrs: { ...(spec.attrs || {}) },
      href: spec.attrs?.href,
      parentElement: parent,
      children: [],
      getAttribute(k) { return Object.hasOwn(this.attrs, k) ? String(this.attrs[k]) : null; },
      closest(sel) {
        let cur = this;
        while (cur) { if (matchSelector(cur, sel)) return cur; cur = cur.parentElement; }
        return null;
      },
      querySelectorAll(sel) { return walk(this).filter(n => matchSelector(n, sel)); },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    };
    el.children = (spec.children || []).map(c => build(c, el));
    return el;
  };
  const root = build({ tag: 'document', children: Array.isArray(rootSpec) ? rootSpec : [rootSpec] });
  return {
    body: { innerText },
    querySelectorAll: sel => root.querySelectorAll(sel),
    querySelector: sel => root.querySelector(sel),
  };
}

test('X 2026 新版与旧版双 DOM 登录识别：兼容中繁英并严防未登录落地页误判', async () => {
  const probeExpr = builtin.buildLoginProbeExpr();
  const evalDom = (href, dom) => {
    const u = new URL(href);
    return new Function('location', 'document', 'return ' + probeExpr)(
      { href: u.href, hostname: u.hostname, pathname: u.pathname },
      dom,
    );
  };

  // 1) X 2026 新版已登录 DOM（仅 SearchBox_Search_Input，零 AppTabBar_* data-testid）
  const x2026Doc = makeMockDom([
    { tag: 'input', attrs: { 'data-testid': 'SearchBox_Search_Input' } },
    {
      tag: 'header',
      children: [
        {
          tag: 'nav',
          children: [
            { tag: 'a', attrs: { href: '/home' } },
            { tag: 'a', attrs: { href: '/notifications' } },
            { tag: 'a', attrs: { href: '/i/chat' } },
            { tag: 'a', attrs: { href: '/i/jf/creators/studio' } },
            { tag: 'a', attrs: { href: '/compose/articles' } },
            { tag: 'a', attrs: { href: '/demo_creator' } },
            { tag: 'button', attrs: { 'aria-label': 'Account menu' } },
          ],
        },
      ],
    },
  ], 'Home / X');
  const s2026 = evalDom('https://x.com/home', x2026Doc);
  assert.deepEqual({ nav: s2026.nav, xLoginAction: s2026.xLoginAction }, { nav: true, xLoginAction: false });
  assert.equal(builtin.isXLoginStateOk(s2026), true);

  // 2) 各独立新版路由锚点与中/繁/英账号菜单按钮均独立可识别
  for (const route of ['/notifications', '/compose/post', '/compose/tweet', '/compose/articles', '/i/chat', '/messages', '/i/jf/creators/studio', 'https://x.com/notifications/']) {
    const d = makeMockDom({ tag: 'nav', children: [{ tag: 'a', attrs: { href: route } }] }, '主页');
    assert.equal(builtin.isXLoginStateOk(evalDom('https://x.com/home', d)), true, route);
  }
  for (const label of ['Account menu', '账号菜单', '帳號選單', '帐户菜单']) {
    const d = makeMockDom({ tag: 'header', children: [{ tag: 'button', attrs: { 'aria-label': label } }] }, '主页');
    assert.equal(builtin.isXLoginStateOk(evalDom('https://x.com/home', d)), true, label);
  }

  // 3) 旧版 data-testid 锚点全部兼容
  for (const attr of [
    { tag: 'a', attrs: { 'data-testid': 'AppTabBar_Profile_Link' } },
    { tag: 'a', attrs: { 'data-testid': 'AppTabBar_Home_Link' } },
    { tag: 'div', attrs: { 'data-testid': 'SideNav_AccountSwitcher_Button' } },
  ]) {
    const d = makeMockDom(attr, 'Home');
    assert.equal(builtin.isXLoginStateOk(evalDom('https://x.com/home', d)), true, attr.attrs['data-testid']);
  }

  // 4) 仅凭 header a[href="/home"] 或正文区非导航链接不得误判已登录
  const onlyHome = makeMockDom({ tag: 'header', children: [{ tag: 'a', attrs: { href: '/home' } }] }, 'Home');
  assert.equal(builtin.probeXLoginState(onlyHome).nav, false);
  assert.equal(builtin.isXLoginStateOk(evalDom('https://x.com/home', onlyHome)), false);
  const bodyOnly = makeMockDom({
    tag: 'main',
    children: [
      { tag: 'a', attrs: { href: '/notifications' } },
      { tag: 'button', attrs: { 'aria-label': 'Account menu' } },
    ],
  }, 'Home');
  assert.equal(builtin.probeXLoginState(bodyOnly).nav, false);

  // 5) 未登录落地页 /、登录跳转与存在登录按钮均严格判 false
  assert.equal(builtin.isXLoginStateOk(evalDom('https://x.com/', x2026Doc)), false);
  assert.equal(builtin.isXLoginStateOk(evalDom('https://x.com/i/flow/login', x2026Doc)), false);
  for (const loginNode of [
    { tag: 'a', attrs: { href: '/i/flow/login' } },
    { tag: 'a', attrs: { href: '/login' } },
    { tag: 'a', attrs: { href: '/login?redirect_after_login=%2Fhome' } },
    { tag: 'button', attrs: { 'data-testid': 'loginButton' } },
  ]) {
    const mixed = makeMockDom([
      { tag: 'header', children: [{ tag: 'a', attrs: { href: '/notifications' } }] },
      loginNode,
    ], 'Sign in');
    const st = evalDom('https://x.com/home', mixed);
    assert.equal(st.xLoginAction, true);
    assert.equal(builtin.isXLoginStateOk(st), false);
  }

  // 6) 推文正文 <article> 内出现登录链接不影响已登录主站判定
  const tweetWithLoginLink = makeMockDom([
    { tag: 'nav', children: [{ tag: 'a', attrs: { href: '/notifications' } }] },
    { tag: 'article', children: [{ tag: 'a', attrs: { href: 'https://x.com/login' } }] },
  ], 'Home');
  assert.equal(builtin.isXLoginStateOk(evalDom('https://x.com/home', tweetWithLoginLink)), true);

  // 7) 端到端 checkLoginReadOnly：白屏骨架态有限次重试（最多 3 次）与非空文本零重试
  const pauses = [];
  let seq = 0;
  const blankThenReady = [
    { href: 'https://x.com/home', text: '   ', nav: false, xLoginAction: false },
    { href: 'https://x.com/home', text: '', nav: false, xLoginAction: false },
    evalDom('https://x.com/home', x2026Doc),
  ];
  const rReady = await builtin.checkLoginReadOnly(['x'], {
    config: cfg,
    pause: async ms => { pauses.push(ms); },
    withTab: async (url, fn) => fn(url),
    evaluate: async () => blankThenReady[seq++],
  });
  assert.equal(rReady.x.ok, true);
  assert.deepEqual(pauses, [1000, 1000]);

  const capPauses = [];
  let evalCount = 0;
  const rCap = await builtin.checkLoginReadOnly(['x'], {
    config: cfg,
    pause: async ms => { capPauses.push(ms); },
    withTab: async (url, fn) => fn(url),
    evaluate: async () => { evalCount++; return { href: 'https://x.com/home', text: '', nav: false, xLoginAction: false }; },
  });
  assert.equal(rCap.x.ok, false);
  assert.equal(evalCount, 4);
  assert.deepEqual(capPauses, [1000, 1000, 1000]);

  const noRetryPauses = [];
  const rNoRetry = await builtin.checkLoginReadOnly(['x'], {
    config: cfg,
    pause: async ms => { noRetryPauses.push(ms); },
    withTab: async (url, fn) => fn(url),
    evaluate: async () => ({ href: 'https://x.com/home', text: '首页', nav: false }),
  });
  assert.equal(rNoRetry.x.ok, false);
  assert.equal(noRetryPauses.length, 0);

  // 非 X 域名执行同一 probeExpr 不误触发 X 探针
  const nonXState = evalDom('https://creator.douyin.com/creator-micro/content/manage', x2026Doc);
  assert.deepEqual({ nav: nonXState.nav, xLoginAction: nonXState.xLoginAction }, { nav: false, xLoginAction: false });
});
