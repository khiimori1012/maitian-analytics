import fs from 'node:fs/promises';
import path from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { config } from './feishu.mjs';
import { db, NAMES, getEpisode, getSnapshot, upsertEpisode, saveSnapshot, setTask, log } from './db.mjs';
import { registrablePlatforms } from './cdp-builtin.mjs';
import { extractYoutubeVideoId, extractXhsNoteId, extractDouyinVideoId, extractXPostKey } from './metrics.mjs';
import { wechatArticleIdentity } from './wechat-readonly.mjs';

const error = (status, message, fields = {}) => Object.assign(new Error(message), { status, fields });
const clean = s => typeof s === 'string' ? s.trim() : '';
const hosts = {
  xhs: ['xiaohongshu.com', 'www.xiaohongshu.com'], douyin: ['douyin.com', 'www.douyin.com'],
  x: ['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com'],
  youtube: ['youtu.be', 'youtube.com', 'www.youtube.com', 'm.youtube.com'], wechat: ['mp.weixin.qq.com'],
};
function validUrl(id, link) {
  const u = URL.parse(link);
  if (u?.protocol !== 'https:' || u.username || u.password || u.port || !hosts[id]?.includes(u.hostname)) return false;
  if (id === 'youtube') return !!extractYoutubeVideoId(link);
  if (id === 'x') return !!extractXPostKey(link);
  if (id === 'xhs') return !!extractXhsNoteId(link);
  if (id === 'douyin') return !!extractDouyinVideoId(link);
  if (id === 'wechat') return !!wechatArticleIdentity(link).value;
  return true;
}
export function parseBeijingTime(raw) {
  if (typeof raw !== 'string') return NaN;
  const s = raw.trim();
  if (!s) return NaN;
  const norm = s.replace(' ', 'T');
  if (/[zZ]$|[+-]\d\d:?\d\d$/.test(norm)) return Date.parse(norm);
  if (/^\d{4}-\d{2}-\d{2}$/.test(norm)) return Date.parse(norm + 'T00:00:00+08:00');
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(norm)) return Date.parse(norm + ':00+08:00');
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(norm)) return Date.parse(norm + '+08:00');
  return Date.parse(s);
}
function transaction(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = fn(); db.exec('COMMIT'); return result; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}
const snapshot = id => JSON.parse(getSnapshot(id)?.project || 'null');
export function getRegistration(id) {
  const pj = snapshot(id);
  if (!pj?.registered) throw error(404, '没有这条手工登记');
  return { id, title: pj.name, episode: pj.episode, nick: pj.nick, publishedAt: pj.schedule, kind: pj.kind,
    platforms: Object.fromEntries(Object.entries(pj.platforms).map(([id, p]) => [id, { enabled: !p.skip, title: p.title, url: p.url, articleUrl: p.articleUrl }])) };
}
export function saveRegistration(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw error(400, '请填写作品信息');
  const fields = {}, title = clean(body.title), nick = clean(body.nick);
  const date = body.publishedAt;
  const id = body.id ?? `reg-${new Date().toISOString().slice(0,10).replaceAll('-','')}-${randomUUID().slice(0,8)}`;
  if (typeof id !== 'string' || !/^[\w-]{1,100}$/.test(id)) fields.id = '作品编号只接受字母、数字、短横线和下划线';
  if (!title || [...title].length > 120) fields.title = '作品总标题须为 1 到 120 字';
  if ([...nick].length > 16) fields.nick = '简称最多 16 字';
  if (body.kind != null && !['video','article'].includes(body.kind)) fields.kind = '请选择视频或图文';
  const parsedDate = date == null ? null : parseBeijingTime(date);
  if (date != null && !Number.isFinite(parsedDate)) fields.publishedAt = '请填写有效的发布时间';
  if (body.episode != null && (!Number.isSafeInteger(body.episode) || body.episode < 1)) fields.episode = '期数须为正整数';
  const platforms = {}, enabled = registrablePlatforms(config);
  let count = 0;
  for (const [pid, data] of Object.entries(body.platforms || {})) {
    if (data?.enabled && !enabled.includes(pid)) fields.platforms = '勾选的平台已停用或不受支持';
  }
  for (const pid of enabled) {
    const p = body.platforms?.[pid];
    if (p?.enabled !== true) { platforms[pid] = { title:'', url:'', desc:'', published_at:'', published_title:'', articleUrl:'', skip:'本篇未发此平台' }; continue; }
    const url = clean(p?.url), heading = clean(p?.title), articleUrl = clean(p?.articleUrl);
    if ((url || p?.url) && !validUrl(pid, url)) fields[pid + '.url'] = NAMES[pid] + '需要有效的本平台 HTTPS 作品链接';
    if ((articleUrl || p?.articleUrl) && (pid !== 'x' || !validUrl('x', articleUrl))) fields[pid + '.articleUrl'] = '请填写有效的 X 长文帖子链接';
    if (['x','youtube'].includes(pid) && !url) fields[pid + '.url'] = '请填写已发布作品链接';
    if (pid === 'channels' && !heading) fields[pid + '.title'] = '请填写视频号正文首行或短标题';
    if (!url && !heading && !['channels','x','youtube'].includes(pid)) fields[pid + '.title'] = '请填写作品标题或链接';
    platforms[pid] = { title: heading || title, url, desc: heading, published_title: heading || title, articleUrl, skip: false };
    count++;
  }
  if (!count) fields.platforms = '至少勾选并填写一个平台';
  if (Object.keys(fields).length) throw error(400, '请检查标出的登记信息', fields);
  return transaction(() => {
    const previous = snapshot(id), ep = getEpisode(id);
    if (ep && !previous?.registered) throw error(409, '这个编号已用于已有工程，请换一个编号');
    const episode = body.episode ?? ep?.episode ?? db.prepare('SELECT COALESCE(MAX(episode),0)+1 n FROM episodes').get().n;
    const schedule = new Date(parsedDate ?? (ep?.schedule ? Date.parse(ep.schedule) : Date.now())).toISOString();
    const kind = body.kind ?? previous?.kind ?? 'video';
    // 已经停用的平台保留旧档案，重新启用后仍能看到原始记录。
    const archived = Object.fromEntries(Object.entries(previous?.platforms || {}).filter(([pid]) => !enabled.includes(pid)));
    const pj = { id, episode, name: title, nick: nick || (body.nick == null && previous?.nick) || [...title].slice(0,16).join(''), kind, schedule, registered: true, platforms: { ...archived, ...platforms } };
    upsertEpisode({ ...pj, dir: '' });
    for (const [pid, p] of Object.entries(platforms)) {
      db.prepare('DELETE FROM tasks WHERE episode_id=? AND platform=?').run(id,pid);
      if (p.skip) setTask(id, pid, 'skipped', p.skip);
      else {
        p.published_at = schedule;
        setTask(id, pid, 'published', p.articleUrl ? '长文 ' + p.articleUrl : '手工登记', { url: p.url, publishedAt: schedule, publishedTitle: p.title });
      }
    }
    saveSnapshot(id, pj, true);
    log(id, '', ep ? '编辑登记' : '新建登记', title);
    return { ok: true, id, episode, platformsCount: count };
  });
}
export function deleteRegistration(id, confirmed = false) {
  return transaction(() => {
    const ep = getEpisode(id);
    if (!ep) throw error(404, '没有这条登记');
    if (!snapshot(id)?.registered && confirmed !== true) throw error(409, '删除原有工程需要明确确认');
    for (const table of ['tasks','snapshots','metrics','samples','archive_notes','logs'])
      db.prepare(`DELETE FROM ${table} WHERE episode_id=?`).run(id);
    db.prepare('DELETE FROM episodes WHERE id=?').run(id);
    db.prepare("DELETE FROM meta WHERE key IN (?,?,?,?)").run(...[1,3,7].map(n=>'review:'+id+':'+n),'sample:'+id);
    log('', '', '删除登记', id + ' ' + ep.name);
    return { ok: true };
  });
}

const sourceDefaults = {
  contentPublisherDrafts: '../content-publisher/drafts',
  videoPublisherProjects: '../video-publisher/projects',
};
// 相对路径以麦田的项目目录为准，启动命令所在目录不影响草稿来源。
function draftRoot(dir) {
  if (dir === '~') return homedir();
  if (dir.startsWith('~/') || dir.startsWith('~\\')) return path.resolve(homedir(), dir.slice(2));
  return path.resolve(import.meta.dirname, '..', dir);
}
async function readSmall(dir, file) {
  try {
    const target = path.join(dir,file), stat = await fs.lstat(target);
    if (stat.isFile() && stat.size <= 1024*1024) return await fs.readFile(target,'utf8');
  } catch { /* 可选素材 */ }
  return '';
}
async function readObject(dir,file) {
  try { return JSON.parse(await readSmall(dir,file)); } catch { return null; }
}
function firstLine(text, max = 30) {
  const line = String(text || '').split(/\r?\n/).map(s => s.replace(/^#+\s*/, '').trim()).find(Boolean) || '';
  return [...line].slice(0, max).join('');
}
async function readXhsTitle(dir) {
  const jsonTitle = clean((await readObject(dir, 'xiaohongshu.json'))?.title);
  if (jsonTitle) return jsonTitle;
  const md = await readSmall(dir, 'xiaohongshu.md');
  if (!md) return '';
  const heading = md.match(/^#\s+(.+)$/m)?.[1] || md.match(/^(?:标题|Title)[：:]\s*(.+)$/im)?.[1];
  return clean(heading) || firstLine(md, 40);
}
export async function draftCandidates(sources = config.draftSources) {
  const candidates = [], warnings = [];
  for (const [key, fallback] of Object.entries(sourceDefaults)) {
    const video = key === 'videoPublisherProjects';
    let root, dirs;
    try {
      root = draftRoot(clean(sources?.[key]) || fallback);
      dirs = await fs.readdir(root, { withFileTypes:true });
    } catch { warnings.push(video ? '视频草稿目录不可读' : '图文草稿目录不可读'); continue; }
    for (const entry of dirs) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || /^mock-/i.test(entry.name)) continue;
      const metaFile = video ? 'project.json' : 'meta.json';
      const dir = path.join(root,entry.name), meta = await readObject(dir, metaFile);
      if (!meta || meta.isSyntheticDemo === true || /^mock-/i.test(clean(meta.slug))) continue;
      const title = clean(video ? meta.name : meta.title);
      if (!title) continue;
      let updated = parseBeijingTime(meta.updatedAt || meta.createdAt || meta.date);
      if (!Number.isFinite(updated)) {
        try { updated = (await fs.lstat(path.join(dir, metaFile))).mtimeMs; } catch { /* 留空 */ }
      }
      const platforms = video ? (await readObject(dir,'platforms.json') || {}) : {};
      const h = k => platforms[k]?.enabled === true || (platforms[k] && platforms[k].enabled !== false)
        ? clean(platforms[k]?.title) : '';
      const channelsHint = (() => {
        if (!video) return '';
        const ch = platforms.weixinchannel;
        if (ch?.enabled === false) return '';
        return clean(ch?.title) || firstLine(ch?.description, 30) || title;
      })();
      const xhs = video ? (platforms.xiaohongshu?.enabled === false ? '' : (h('xiaohongshu') || title)) : (await readXhsTitle(dir)) || title;
      const article = video ? '' : (clean((await readSmall(dir,'blog-zhihu.md') || await readSmall(dir,'blog-typecho.md')).match(/^#\s+(.+)$/m)?.[1]) || title);
      candidates.push({ source: video ? 'video' : 'content', slug: clean(meta.slug) || entry.name, title,
        updatedAt: Number.isFinite(updated) ? new Date(updated).toISOString() : '', kind: video ? 'video' : 'article',
        hints: {
          xhsTitle: xhs,
          channelsTitle: channelsHint,
          youtubeTitle: video ? (platforms.youtube?.enabled === false ? '' : (h('youtube') || title)) : '',
          wechatTitle: article,
          douyinTitle: video ? (platforms.douyin?.enabled === false ? '' : (h('douyin') || title)) : '',
        } });
    }
  }
  candidates.sort((a,b) => b.updatedAt.localeCompare(a.updatedAt) || a.slug.localeCompare(b.slug));
  return { candidates: candidates.slice(0,20), warnings };
}
export function registrationArgs(opt) {
  const platforms = {};
  for (const pid of ['xhs','douyin','x','wechat','channels','youtube']) {
    const title = opt('--'+pid+'-title'), url = opt('--'+pid), articleUrl = pid === 'x' ? opt('--x-article') : '';
    if (title || url || articleUrl) platforms[pid] = { enabled: true, title, url, articleUrl };
  }
  return { id: opt('--id') ?? undefined, title: opt('--title'), kind: opt('--kind') ?? undefined, nick: opt('--nick'),
    episode: opt('--episode') == null ? undefined : Number(opt('--episode')), publishedAt: opt('--published-at') ?? undefined, platforms };
}
