import { config } from './feishu.mjs';
import { enabledPlatforms } from './cdp-builtin.mjs';
import { withTab, evaluate, sleep } from './driver.mjs';
import { collectors, num } from './metrics.mjs';
import { followerCollectors } from './followers.mjs';

const home = 'https://mp.weixin.qq.com/';
function unpack(value) {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return null; }
}
export function parseWechatPublishPayload(json) {
  const data = unpack(json);
  if (!data || typeof data !== 'object') return [];
  if (data.base_resp && Number(data.base_resp.ret || 0) !== 0)
    throw new Error(`公众号后台返回异常（ret=${data.base_resp.ret}），请重新扫码登录`);
  const page = unpack(data.publish_page);
  if (!Array.isArray(page?.publish_list)) return [];
  return page.publish_list.flatMap(row => {
    const info = unpack(row?.publish_info);
    if (!Array.isArray(info?.appmsg_info)) return [];
    return info.appmsg_info.filter(a => a && !Number(a.is_deleted)).map(a => ({
      title: a.title, url: a.content_url || '', views: num(a.read_num), likes: num(a.like_num),
      comments: num(a.comment_num), shares: null, extra: { 在看: num(a.old_like_num) },
    }));
  });
}
export function parseWechatFollowerText(text) {
  const s = String(text || '');
  const table = s.includes('详细数据表格') ? s.split('详细数据表格')[1] : s;
  const total = num(s.match(/累计关注人数[：:\s]*([\d,.]+\s*[万萬]?)/)?.[1]);
  const byDay = new Map();
  for (const [, day, gain, loss, count] of table.matchAll(/(\d{4}-\d\d-\d\d)\s+([\d,]+)\s+([\d,]+)\s+[+-]?[\d,]+\s+([\d,]+)/g)) {
    if (!byDay.has(day)) byDay.set(day, { day, total: num(count), gain: num(gain), loss: num(loss) });
  }
  const history = [...byDay.values()];
  return total == null && !history.length ? null : { total: total ?? history[0].total, history };
}
export function wechatArticleIdentity(link) {
  const u = URL.parse(link);
  if (!u || !['https:', 'http:'].includes(u.protocol) || u.hostname !== 'mp.weixin.qq.com') return { kind: '', value: '' };
  if (/^\/s\/[\w-]+\/?$/.test(u.pathname)) return { kind: 'short', value: u.pathname.replace(/\/$/, '') };
  const q = u.searchParams;
  if (u.pathname === '/s' && q.has('__biz') && q.has('mid'))
    return { kind: 'long', value: [q.get('__biz'), q.get('mid'), q.get('idx') || '1'].join('/') };
  return { kind: '', value: '' };
}
export function matchWechatArticle(arts, { url, title } = {}) {
  if (!Array.isArray(arts) || !arts.length) return null;
  const key = wechatArticleIdentity(url);
  if (key.value) {
    const exact = arts.filter(a => wechatArticleIdentity(a.url).value === key.value);
    if (exact.length === 1) return exact[0];
    if (exact.length > 1) return null;
    // 后台常返回长链（?__biz=...&mid=...），用户常粘贴短链（/s/<slug>）；格式不同时允许安全回退唯一精确标题。
    const canFallbackByTitle = Boolean(title) && arts.some(a => {
      const aid = wechatArticleIdentity(a.url);
      return aid.kind && aid.kind !== key.kind;
    });
    if (!canFallbackByTitle) return null;
  }
  if (!title) return null;
  const byTitle = arts.filter(a => a.title && a.title === title);
  return byTitle.length === 1 ? byTitle[0] : null;
}
const tokenExpr = "location.origin==='https://mp.weixin.qq.com' ? (new URL(location.href).searchParams.get('token') || '') : ''";
async function waitWechatToken(t, pause = sleep) {
  for (let i = 0; i < 6; i++) {
    const token = await evaluate(t, tokenExpr);
    if (/^\d+$/.test(token)) return token;
    if (i < 5) await pause(1000);
  }
  throw new Error('公众号需要重新扫码登录');
}
async function readArticle({ url, p }) {
  const arts = await withTab(home, async t => {
    const token = await waitWechatToken(t);
    const path = '/cgi-bin/appmsgpublish?sub=list&begin=0&count=10&lang=zh_CN&f=json&ajax=1&token=' + token;
    return parseWechatPublishPayload(await evaluate(t, `fetch(${JSON.stringify(home + path.slice(1))},{credentials:'same-origin'}).then(r=>r.text())`));
  });
  return matchWechatArticle(arts, { url, title: p?.title });
}
async function readFollowers() {
  return withTab(home, async t => {
    const token = await waitWechatToken(t);
    await evaluate(t, `(location.href='https://mp.weixin.qq.com/misc/useranalysis?t=useranalysis/index&lang=zh_CN&token=${token}',1)`);
    let result;
    for (let i = 0; i < 10; i++) {
      await sleep(2000);
      result = parseWechatFollowerText(await evaluate(t, 'document.body.innerText'));
      if (result?.history.length) break;
    }
    return result;
  });
}
export function registerWechatReadOnly() {
  if (enabledPlatforms(config).includes('wechat')) {
    collectors.wechat = readArticle;
    followerCollectors.wechat = readFollowers;
  }
}
