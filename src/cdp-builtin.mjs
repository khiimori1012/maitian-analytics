import { chrome } from './chrome-shim.mjs';

export const blockMessage = '当前为只读数据复盘模式（readOnly: true），已禁止发布与排期上传操作';
export function readPages(config) {
  return {
    xhs: 'https://creator.xiaohongshu.com/new/note-manager',
    douyin: 'https://creator.douyin.com/creator-micro/content/manage',
    channels: 'https://channels.weixin.qq.com/platform/statistic/follower',
    wechat: 'https://mp.weixin.qq.com/',
    youtube: 'https://studio.youtube.com/' + (config.youtubeChannelId ? 'channel/' + encodeURIComponent(config.youtubeChannelId) : ''),
    x: 'https://x.com/home',
  };
}
export const manualOnlyReason = '已停用自动采集 · 仅保留历史与手工登记';
export function manualOnlyPlatforms(config) {
  return Object.keys(readPages(config)).filter(id => Array.isArray(config.manualOnly) && config.manualOnly.includes(id));
}
export function manualOnlyError(config, selection) {
  const selected = String(selection ?? '').split(',').map(s => s.trim().toLowerCase().split('@')[0]);
  const id = manualOnlyPlatforms(config).find(p => selected.includes(p));
  return id ? (id === 'xhs' ? '小红书' : '该平台') + '已停用自动采集（仅保留历史与手工登记）' : '';
}
export function assertAutomatic(config, selection) {
  const message = manualOnlyError(config, selection);
  if (message) throw Object.assign(new Error(message), { quiet: true });
}
export function enabledPlatforms(config) {
  const manual = manualOnlyPlatforms(config);
  const listed = Array.isArray(config.batches) ? new Set(config.batches.flat()) : null;
  return Object.keys(readPages(config)).filter(id => (!listed || listed.has(id)) && !config.disabled?.includes(id) && !manual.includes(id));
}
export function registrablePlatforms(config) {
  return [...enabledPlatforms(config), ...manualOnlyPlatforms(config)];
}
export const historyPlatforms = registrablePlatforms;

export function assertYoutubeChannelUrl(currentUrl, expectedChannelId) {
  const u = URL.parse(currentUrl);
  if (u?.origin !== 'https://studio.youtube.com' || (expectedChannelId && u.pathname.split('/').slice(1, 3).join('/') !== 'channel/' + expectedChannelId))
    throw new Error('YouTube 当前不是配置的目标品牌频道，请在专用浏览器切换账号');
  return true;
}

const sanitizeDetail = s => String(s || '').split('\n')[0].trim()
  .replace(/([?&](?:key|token|access_token|xsec_token|signature|secret)=)[^&#\s]+/gi, '$1•••')
  .slice(0, 140);

// sendCommand 在 shim 内部认领并复用当前标签页的会话。
export const send = (tabId, method, params = {}) => chrome.debugger.sendCommand({ tabId }, method, params);
export async function evaluate(tabId, expr, timeoutMs = 30000) {
  let timer;
  try {
    const r = await Promise.race([
      send(tabId, 'Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, timeout: timeoutMs }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('读取页面超时')), timeoutMs); }),
    ]);
    if (r.exceptionDetails) {
      const detail = sanitizeDetail(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      throw new Error(detail ? '读取页面时脚本出错：' + detail : '读取页面时脚本出错');
    }
    return r.result?.value;
  } catch (e) { throw new Error(/timed out|timeout|超时/i.test(e.message) ? '读取页面超时' : '读取页面失败：' + e.message); }
  finally { clearTimeout(timer); }
}
export async function click(tabId, expr) {
  const point = await evaluate(tabId, `(()=>{const el=(${expr}); if(!el || el.disabled) return null;
    el.scrollIntoView?.({block:'center'}); const r=el.getBoundingClientRect?.(); if(!r) return {fallback:true};
    const left=Math.max(0,r.left), right=Math.min(innerWidth,r.right), top=Math.max(0,r.top), bottom=Math.min(innerHeight,r.bottom);
    if(right<=left || bottom<=top) return null;
    const x=(left+right)/2, y=(top+bottom)/2; return el.contains(el.getRootNode().elementFromPoint(x,y)) ? {x,y} : null;})()`);
  if (!point) return false;
  const fallbackClick = () => evaluate(tabId, `(()=>{const el=(${expr}); if(!el?.click || el.disabled)return false; el.click();return true})()`);
  if (point.fallback) return fallbackClick();
  try {
    for (const type of ['mousePressed', 'mouseReleased'])
      await send(tabId, 'Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
    return true;
  } catch {
    return fallbackClick();
  }
}
export const X_NAV_SELECTORS = [
  'a[data-testid="AppTabBar_Profile_Link"]',
  'a[data-testid="AppTabBar_Home_Link"]',
  '[data-testid="SideNav_AccountSwitcher_Button"]',
  'header a[href="/notifications"]',
  'nav a[href="/notifications"]',
  'header a[href="/compose/post"]',
  'nav a[href="/compose/post"]',
  'header a[href="/compose/tweet"]',
  'nav a[href="/compose/tweet"]',
  'header a[href="/compose/articles"]',
  'nav a[href="/compose/articles"]',
  'header a[href="/i/chat"]',
  'nav a[href="/i/chat"]',
  'header a[href="/messages"]',
  'nav a[href="/messages"]',
  'header a[href="/i/jf/creators/studio"]',
  'nav a[href="/i/jf/creators/studio"]',
  'header button[aria-label="Account menu"]',
  'nav button[aria-label="Account menu"]',
  'header button[aria-label*="Account menu"]',
  'nav button[aria-label*="Account menu"]',
  'header button[aria-label*="账号菜单"]',
  'nav button[aria-label*="账号菜单"]',
  'header button[aria-label*="帳號選單"]',
  'nav button[aria-label*="帳號選單"]',
  'header button[aria-label*="帐户菜单"]',
  'nav button[aria-label*="帐户菜单"]',
];
export const X_LOGIN_ACTION_SELECTORS = [
  'a[href*="/i/flow/login"]',
  'a[href="/login"]',
  '[data-testid="loginButton"]',
];
export function probeXLoginState(doc = globalThis.document) {
  if (!doc) return { nav: false, xLoginAction: false };
  const has = sel => {
    try { return Boolean(doc.querySelector?.(sel)); } catch { return false; }
  };
  const all = sel => {
    try { return [...(doc.querySelectorAll?.(sel) || [])]; } catch { return []; }
  };
  const normPath = raw => {
    if (!raw) return '';
    try {
      const u = new URL(raw, 'https://x.com');
      if (!/^(?:www\.)?(?:x|twitter)\.com$/i.test(u.hostname)) return '';
      return (u.pathname.replace(/\/+$/, '') || '/').toLowerCase();
    } catch { return ''; }
  };
  const legacyNav = has('a[data-testid="AppTabBar_Profile_Link"], a[data-testid="AppTabBar_Home_Link"], [data-testid="SideNav_AccountSwitcher_Button"]');
  const navPaths = new Set(['/notifications', '/compose/post', '/compose/tweet', '/compose/articles', '/i/chat', '/messages', '/i/jf/creators/studio']);
  const routeNav = all('header a[href], nav a[href]').some(a => navPaths.has(normPath(a.getAttribute?.('href') ?? a.href)));
  const accountRe = /account menu|账号菜单|帳號選單|帐户菜单|帳戶選單/i;
  const accountNav = all('header button[aria-label], nav button[aria-label], header [role="button"][aria-label], nav [role="button"][aria-label]')
    .some(el => accountRe.test(String(el.getAttribute?.('aria-label') || '')));
  const xLoginAction = (!doc.querySelectorAll && has('a[href*="/i/flow/login"], a[href="/login"], [data-testid="loginButton"]')) ||
    all('[data-testid="loginButton"], a[href]').some(el => {
      if (el.closest?.('article')) return false;
      if (el.getAttribute?.('data-testid') === 'loginButton') return true;
      const raw = String(el.getAttribute?.('href') ?? el.href ?? '');
      const p = normPath(raw);
      return p === '/login' || p.includes('/i/flow/login');
    });
  return { nav: Boolean(legacyNav || routeNav || accountNav), xLoginAction: Boolean(xLoginAction) };
}
export function isXLoginStateOk(state) {
  const u = URL.parse(state?.href);
  if (!u || u.origin !== 'https://x.com') return false;
  if (/login|signin|passport/i.test(u.pathname)) return false;
  if (!/^\/home\/?$/i.test(u.pathname)) return false;
  if (!String(state?.text || '').trim()) return false;
  return Boolean(state?.nav) && !state?.xLoginAction;
}
export function buildLoginProbeExpr() {
  return `(()=>{const x=/^(?:www\\.)?(?:x|twitter)\\.com$/i.test(location.hostname)?(${probeXLoginState.toString()})(document):{nav:false,xLoginAction:false};return {href:location.href,text:(document.body?.innerText||'')+' '+(document.querySelector('wujie-app')?.shadowRoot?.textContent||''),nav:x.nav,xLoginAction:x.xLoginAction};})()`;
}
export async function checkLoginReadOnly(ids, { withTab, evaluate, config, pause = ms => new Promise(r => setTimeout(r, ms)) }) {
  const pages = readPages(config), results = {};
  assertAutomatic(config, ids);
  const probeExpr = buildLoginProbeExpr();
  for (const id of ids) {
    if (!enabledPlatforms(config).includes(id)) continue;
    try {
      results[id] = await withTab(pages[id], async t => {
        let state = await evaluate(t, probeExpr);
        let u = URL.parse(state?.href);
        if (id === 'wechat') {
          // 微信公众号后台登录后可能延迟跳转到带 token= 的地址，有限次轮询并逐次核对同源。
          for (let i = 0; i < 5 && u?.origin === 'https://mp.weixin.qq.com' && !/^\d+$/.test(u.searchParams.get('token') || '') && !/请使用微信扫描二维码|扫码登录/.test(state?.text || ''); i++) {
            await pause(1000);
            state = await evaluate(t, probeExpr);
            u = URL.parse(state?.href);
          }
        } else if (id === 'x') {
          // X 2026 SPA 后台标签页可能短暂处于白屏骨架态，仅在空文本且未命中登录页时有限次重试。
          for (let i = 0; i < 3 && u?.origin === 'https://x.com' && /^\/home\/?$/i.test(u.pathname) && !state?.nav && !state?.xLoginAction && !String(state?.text || '').trim(); i++) {
            await pause(1000);
            state = await evaluate(t, probeExpr);
            u = URL.parse(state?.href);
          }
        }
        const text = String(state?.text || '');
        let ok = u?.origin === new URL(pages[id]).origin && !/login|signin|passport/i.test(u.pathname) && !!text.trim();
        if (id === 'wechat') ok = ok && /^\d+$/.test(u.searchParams.get('token') || '');
        else if (id === 'youtube' && ok && config.youtubeChannelId) {
          try { assertYoutubeChannelUrl(u.href, config.youtubeChannelId); }
          catch { return { ok: false, reason: '当前 YouTube 频道与配置的品牌频道不一致，请切换到配置的频道' }; }
        } else if (id === 'x') ok = ok && isXLoginStateOk(state);
        else if (id === 'douyin') ok = ok && !/^\/(?:home\/?)?$/.test(u.pathname) && !/扫码登录|扫码登陆|请先登录|扫描二维码登录|登录\s*\/\s*注册/.test(text);
        else ok = ok && !/扫码登录|扫码登陆|请先登录|扫描二维码登录/.test(text);
        return { ok: Boolean(ok), reason: ok ? '已登录' : '未能确认登录，请在专用浏览器重新登录' };
      });
    } catch { results[id] = { ok: false, transient: true, reason: '读取后台失败，请重试' }; }
  }
  return results;
}
