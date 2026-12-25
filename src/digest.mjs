import { db, episodes, getTasks, getMeta, NAMES } from './db.mjs';
import { config, isReadOnly } from './feishu.mjs';
import { enabledPlatforms, historyPlatforms, manualOnlyPlatforms, manualOnlyReason } from './cdp-builtin.mjs';
import { accountTrafficView } from './account-traffic.mjs';
import { review, weekly, metricTotals } from './review.mjs';
import './followers.mjs';

const DAY = 86400000;
const bjDay = time => new Date(time + 8*3600000).toISOString().slice(0,10);
const shiftDay = (day, deltaDays) => new Date(Date.parse(day + 'T12:00:00Z') + deltaDays * DAY).toISOString().slice(0, 10);
const dayGap = (a, b) => Math.round((Date.parse(a + 'T12:00:00Z') - Date.parse(b + 'T12:00:00Z')) / DAY);
const format = (n, missing = '待采集') => n == null ? missing : n.toLocaleString('zh-CN');
export async function chromeOnline() {
  try {
    const r = await fetch('http://127.0.0.1:' + (config.chromePort || 9333) + '/json/version',
      { redirect: 'error', signal: AbortSignal.timeout(800) });
    return r.ok;
  } catch { return false; }
}
function followerSummary(ids, now, automatic) {
  const today = bjDay(now), yesterday = shiftDay(today, -1);
  const at = db.prepare('SELECT day,total FROM followers WHERE platform=? AND day<=? ORDER BY day DESC LIMIT 1');
  const platforms = ids.map(id => {
    const last = at.get(id, today);
    const prev = last?.day === today ? at.get(id, yesterday) : null;
    const todayDelta = last?.day === today && prev?.day === yesterday ? last.total - prev.total : null;
    const windowDelta = days => {
      // 仅对最近 3 天内有有效记录的平台计算 7/30 天涨粉，容忍目标日最多缺采 3 天，防止 10:00 前或单日漏采全变 null，也不拿陈旧数据充数。
      if (!last || dayGap(today, last.day) > 3) return null;
      const target = shiftDay(last.day, -days);
      const before = at.get(id, target);
      if (!before || dayGap(target, before.day) > 3) return null;
      return last.total - before.total;
    };
    return { id, name: NAMES[id], day: last?.day ?? null, total: last?.total ?? null, today: todayDelta, week: windowDelta(7), month: windowDelta(30) };
  });
  const totals = {}, coverage = {};
  for (const field of ['total','today','week','month']) {
    const values = platforms.map(p=>p[field]).filter(n=>n!=null);
    totals[field] = values.length ? values.reduce((a,b)=>a+b,0) : null;
    coverage[field] = platforms.filter(p => automatic.includes(p.id) && p[field] != null).length;
  }
  return { platforms, totals, coverage };
}
function trafficSummary(ids, manual) {
  const { videos, statuses } = accountTrafficView(db,ids.filter(id=>['xhs','douyin'].includes(id)));
  for (const status of statuses) if (manual.includes(status.id)) status.error = '';
  const known = statuses.some(s=>s.syncedAt);
  return { count: known ? videos.length : null,
    views: known && videos.every(v=>v.views!=null) ? videos.reduce((a,v)=>a+v.views,0) : null, statuses,
    top5: videos.filter(v=>v.views!=null).sort((a,b)=>b.views-a.views).slice(0,5).map(({platform,title,views,url,likes,comments,favorites,shares})=>({
      platform, title, views, url: url || '', likes: likes ?? null, comments: comments ?? null, favorites: favorites ?? null, shares: shares ?? null,
    })) };
}
function episodeSummary(ep, ids, now) {
  const latest = db.prepare('SELECT day,views,likes,comments,favorites,shares FROM metrics WHERE episode_id=? AND platform=? ORDER BY day DESC LIMIT 1');
  const platforms = getTasks(ep.id).filter(t=>ids.includes(t.platform) && t.state==='published').map(t=>({
    id: t.platform, name: NAMES[t.platform] || t.platform, url: t.url || '', metrics: latest.get(ep.id,t.platform) ?? null,
  }));
  const data = platforms.map(p=>p.metrics).filter(Boolean);
  const { views, ints: interactions } = metricTotals(data);
  const age = (now-Date.parse(ep.schedule||ep.created_at))/DAY;
  return { id: ep.id, episode: ep.episode, title: ep.name, publishedAt: ep.schedule, views, interactions,
    interactionRate: views > 0 && interactions!=null ? interactions/views : null, platforms,
    reviews: [1,3,7].filter(d=>age>=d).map(d=>review(ep,d)) };
}
function redact(value) {
  const secrets = [config.web?.key,config.feishuWebhook,config.web?.widgetToken,config.board?.baseToken,config.web?.access?.aud].filter(Boolean);
  function scrub(v) {
    if (typeof v === 'string') {
      for (const secret of secrets) v = v.replaceAll(secret,'•••');
      return v.replace(/([?&](?:key|token|access_token|xsec_token|signature|secret)=)[^&#\s]+/gi,'$1•••')
        .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi,'$1 •••')
        .replace(/https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[^\s)]+/gi,'[飞书地址已隐藏]');
    }
    if (Array.isArray(v)) return v.map(scrub);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k,x])=>[k,scrub(x)]));
    return v;
  }
  return scrub(value);
}
export async function buildDigest(days = 7, now = Date.now()) {
  const windowDays = Number(days);
  if (!Number.isInteger(windowDays) || windowDays<1 || windowDays>365) throw Object.assign(new Error('天数须为 1 至 365 的整数'), { status:400 });
  const ids = historyPlatforms(config), automatic = enabledPlatforms(config), manual = manualOnlyPlatforms(config);
  const health = { chromeOnline: await chromeOnline(), lastMetricsDay: getMeta('metricsDay') || db.prepare('SELECT MAX(day) AS day FROM metrics').get().day,
    lastDoctorDay: getMeta('lastDoctorDay') || getMeta('doctorDay') || null,
    platforms: ids.map(id => manual.includes(id)
      ? { id, name:NAMES[id], state:'manual_only', reason:manualOnlyReason, day:null }
      : { id,name:NAMES[id],state:getMeta('login:'+id)||'unknown',reason:getMeta('loginReason:'+id)||'',day:getMeta('loginDay:'+id)||null }) };
  const followers = followerSummary(ids,now,automatic), accountTraffic = trafficSummary(ids,manual);
  const windowStart = now - windowDays * DAY;
  const recent = episodes().filter(ep=>{
    const pub = Date.parse(ep.schedule||ep.created_at);
    if (!Number.isFinite(pub) || pub > now) return false;
    if (!getTasks(ep.id).some(t=>t.state==='published' && ids.includes(t.platform))) return false;
    // 窗口内新发作品，或其第 1/3/7 天复盘节点落在窗口内（确保默认 7 天摘要不会漏掉刚满第 7 天复盘的作品）。
    const inWindow = pub >= windowStart;
    const reviewInWindow = [1,3,7].some(d => { const due = pub + d * DAY; return due <= now && due >= windowStart; });
    return inWindow || reviewInWindow;
  }).sort((a,b)=>Date.parse(b.schedule||b.created_at)-Date.parse(a.schedule||a.created_at)).map(ep=>episodeSummary(ep,ids,now));
  const week = weekly(now);
  const covText = followers.coverage.total ? `（自动采集覆盖 ${followers.coverage.total}/${automatic.length} 平台）` : '';
  const lines = [`# 麦田近 ${windowDays} 天复盘摘要`, '', '## 账号与粉丝',
    `专用浏览器${health.chromeOnline?'在线':'离线'} · 最近采集 ${health.lastMetricsDay||'待采集'} · 最近体检 ${health.lastDoctorDay||'待检查'}`,
    `已采到的粉丝合计 ${format(followers.totals.total)}${covText}`,
    ...followers.platforms.map((p,i)=>{
      const hp = health.platforms[i];
      if (hp.state === 'manual_only') return `- ${p.name} · ${p.total == null ? '暂无历史数据' : format(p.total) + '（截至 ' + p.day + '）'} · ${hp.reason}`;
      const st = ({ ok:'已登录', out:'需要登录' })[hp.state] || '待检查';
      const why = hp.state !== 'ok' && hp.reason ? `（${hp.reason}）` : '';
      return `- ${p.name} · ${format(p.total)}${p.day?'（截至 '+p.day+'）':''} · 今日变化 ${format(p.today)} · 7 天 ${format(p.week)} · 30 天 ${format(p.month)} · ${st}${why}`;
    }),
    '', '## 小红书与抖音账号作品', `作品 ${format(accountTraffic.count)} · 累计播放 ${format(accountTraffic.views)}`,
    ...accountTraffic.statuses.map(s=>`- ${NAMES[s.id]} · ${s.syncedAt || (manual.includes(s.id) ? '暂无历史数据' : '待同步')}${s.error?' · '+s.error:''}`),
    ...accountTraffic.top5.map(v=>`- ${v.title}（${NAMES[v.platform]}）· ${format(v.views)} 播放${v.url?' · '+v.url:''}`),
    '', '## 已登记作品', ...(recent.length ? recent.flatMap(e=>{
      const manualEpisode = e.platforms.every(p=>manual.includes(p.id));
      const missing = manualEpisode ? '暂无历史数据' : '待采集';
      const perPlat = e.platforms.map(p=>`${p.name} ${format(p.metrics?.views, manual.includes(p.id) ? '暂无历史数据' : '待采集')}`).join('｜');
      return [
        manualEpisode && e.views == null && e.interactions == null ? `- ${e.title} · ${perPlat}` :
        `- ${e.title} · 播放 ${format(e.views,missing)} · 互动 ${format(e.interactions,missing)} · 互动率 ${e.interactionRate==null?missing:(100*e.interactionRate).toFixed(1)+'%'}${perPlat?'（'+perPlat+'）':''}`,
        ...e.reviews.map(r=>`  - 第 ${r.ageDays} 天 · 播放 ${r.cur.rows.length?format(r.cur.views):missing}${r.prev?' · 上期同龄 '+format(r.prev.views):''}`),
      ];
    }) : ['这段时间还没有登记作品。']), '', '## 上周复盘', week.text];
  return redact({ generatedAt:new Date(now).toISOString(),windowDays,readOnly:isReadOnly(),enabledPlatforms:automatic,health,followers,accountTraffic,episodes:recent,weekly:week,markdown:lines.join('\n') });
}
