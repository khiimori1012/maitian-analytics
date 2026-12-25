import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'maitian-register-')), source=path.join(dir,'drafts');
fs.mkdirSync(source);const draft=path.join(source,'example');fs.mkdirSync(draft);
const file=path.join(draft,'meta.json');
fs.writeFileSync(file,JSON.stringify({title:'离线样稿',slug:'sample',updatedAt:'2026-12-08'}));
const cfg=JSON.parse(fs.readFileSync(new URL('../config.maitian-l1.example.json',import.meta.url)));
cfg.web={...cfg.web,key:'private-test-key-6b00',port:0};cfg.chromePort=1;cfg.rootPath=dir;
cfg.draftSources={contentPublisherDrafts:source,videoPublisherProjects:path.join(dir,'missing')};
process.env.MAITIAN_CONFIG=path.join(dir,'settings.json');process.env.MAITIAN_DB=path.join(dir,'test.db');
fs.writeFileSync(process.env.MAITIAN_CONFIG,JSON.stringify(cfg),{mode:0o600});
const D=await import('../src/db.mjs');
const { saveRegistration,deleteRegistration }=await import('../src/register.mjs');
const { collectMetrics,collectors }=await import('../src/metrics.mjs');
const { startWeb }=await import('../src/web.mjs');
const server=startWeb();if(!server.listening)await once(server,'listening');
const base='http://127.0.0.1:'+server.address().port;
const headers={cookie:'mt_key='+cfg.web.key,origin:base,'content-type':'application/json'};
const req=(route,method='GET',body,extra={})=>fetch(base+route,{method,headers:{...headers,...extra},body:body===undefined?undefined:JSON.stringify(body)});
const route='/api/register/episode', payload={title:'秋日作品',platforms:{wechat:{enabled:true,title:'公众号标题'}}};
after(async()=>{await new Promise(resolve=>server.close(resolve));D.db.close();fs.rmSync(dir,{recursive:true,force:true});});

test('登录、同源、请求体上限和只读命令在入口生效',async()=>{
  for (const p of ['/api/register/candidates',route,'/api/digest','/api/overview']) assert.equal((await fetch(base+p)).status,401);
  for (const method of ['POST','DELETE']) {
    assert.equal((await req(route,method,payload,{origin:'https://example.org'})).status,403);
    assert.equal((await req(route,method,payload,{'sec-fetch-site':'same-site'})).status,403);
    assert.equal((await req(route,method,payload,{'content-type':'text/plain'})).status,415);
    assert.equal((await req(route,method,{title:'字'.repeat(23000)})).status,413);
  }
  for(const type of ['submit','run','sync','plan','mark','board']) assert.equal((await req('/api/action','POST',{type})).status,403);
  assert.equal((await req('/api/schedules','POST',{})).status,403);
  assert.equal(D.episodes().length,0);
});
test('目录缺失可手填，草稿候选读取后内容与时间不变',async()=>{
  const evidence=()=>[...([source,draft,file].map(p=>fs.statSync(p,{bigint:true}).mtimeNs)),fs.readFileSync(file,'utf8')];
  const before=evidence();
  const data=await (await req('/api/register/candidates')).json();assert.equal(data.candidates[0].title,'离线样稿');
  assert.equal(data.candidates[0].source,'content');assert.equal(data.warnings.length,1);assert.deepEqual(evidence(),before);
});
test('逐字段校验白名单、必填项与编号',async()=>{
  for (const [pid,p,field] of [['wechat',{},'title'],['channels',{},'title'],['x',{url:'https://example.org/post'},'url'],
    ['youtube',{url:'https://youtube.com/channel/other'},'url'],['xhs',{url:'https://xiaohongshu.com.example.org/a'},'url'],
    ['douyin',{url:'http://www.douyin.com/note/123'},'url'],['x',{url:'https://x.com/a/status/1',articleUrl:'https://example.org/'},'articleUrl']]){
    const r=await req(route,'POST',{...payload,platforms:{[pid]:{...p,enabled:true}}});assert.equal(r.status,400);assert.ok((await r.json()).fields[pid+'.'+field]);
  }
  const r=await req(route,'POST',{title:'',platforms:{}});const data=await r.json();assert.ok(data.fields.title && data.fields.platforms);
});
test('无工程登记、采样、复盘、摘要和删除通过实际网页入口闭环',async t=>{
  const publishedAt=new Date(Date.now()-8*86400000).toISOString();
  const resp=await req(route,'POST',{...payload,publishedAt});assert.equal(resp.status,200);
  const result=await resp.json(),id=result.id;assert.equal(result.platformsCount,1);assert.equal(D.getEpisode(id).dir,'');
  assert.equal(D.getTasks(id).length,6);assert.equal(D.getTask(id,'x').detail,'本篇未发此平台');
  const sample={views:73,likes:4,comments:1};
  t.mock.method(collectors,'wechat',async({p})=>{assert.equal(p.title,'公众号标题');return sample;});
  await collectMetrics(D.getEpisode(id),{ensureBrowser:async()=>{},pause:async()=>{}});
  assert.equal(D.db.prepare('SELECT views FROM samples WHERE episode_id=?').get(id).views,73);
  const r=await req(route,'POST',{...payload,id,publishedAt,title:'秋日作品修订'});assert.equal(r.status,200);
  const form=await (await req(route+'?id='+id)).json();assert.equal(form.title,'秋日作品修订');assert.equal(form.platforms.wechat.enabled,true);
  const detail=await (await req('/api/episode?id='+id)).json();assert.equal(detail.views,73);assert.equal(detail.registered,true);
  for(const age of [1,3,7]){
    const d=new Date(Date.parse(publishedAt)+age*86400000).toISOString().slice(0,10);
    D.saveMetric(d,id,'wechat',{views:age*10,likes:age});
  }
  D.setMeta('loginReason:wechat','测试 '+cfg.web.key);
  const digest=await (await req('/api/digest?days=10')).json();assert.equal(digest.enabledPlatforms.length,5);
  assert.equal(digest.readOnly,true);assert.equal(digest.followers.platforms.length,6);
  assert.equal(digest.accountTraffic.statuses.length,2);assert.match(digest.weekly.text,/周报/);
  assert.equal(digest.episodes[0].reviews.length,3);assert.ok(digest.episodes[0].reviews.every(r=>r.cur.rows.some(row=>row.p==='wechat')));
  assert.match(digest.markdown,/秋日作品修订/);assert.ok(!JSON.stringify(digest).includes(cfg.web.key));
  assert.equal((await req(route+'?id='+id,'DELETE',{})).status,200);
  for(const table of ['tasks','snapshots','samples','logs','metrics'])assert.equal(D.db.prepare('SELECT COUNT(*) n FROM '+table+' WHERE episode_id=?').get(id).n,0);
  assert.ok(D.db.prepare("SELECT 1 FROM logs WHERE action='删除登记' AND episode_id=''").get());
  assert.equal((await req(route+'?id='+id,'DELETE',{})).status,404);
});
test('登记删除与正在返回的采样并发时不能复活旧数据',async t=>{
  const {id}=saveRegistration(payload);
  t.mock.method(collectors,'wechat',async()=>{deleteRegistration(id);return {views:10};});
  await collectMetrics(D.getEpisode(id),{ensureBrowser:async()=>{},pause:async()=>{}});
  assert.equal(D.db.prepare('SELECT 1 FROM metrics WHERE episode_id=?').get(id),undefined);
});
test('原有工程无确认不能删除，也不能被登记覆盖',async()=>{
  D.upsertEpisode({id:'legacy',name:'原有工程',dir});
  assert.equal((await req(route,'POST',{...payload,id:'legacy'})).status,409);
  assert.equal((await req(route+'?id=legacy','DELETE',{})).status,409);
  assert.equal((await req(route+'?id=legacy','DELETE',{confirmed:true})).status,200);
});
test('命令行可登记和导出两种格式',()=>{
  const cli=(...args)=>{const r=spawnSync(process.execPath,['src/hub.mjs',...args],{encoding:'utf8',timeout:5000});assert.equal(r.status,0,r.stderr);return r.stdout;};
  const ep=JSON.parse(cli('register','--title','命令行作品','--id','from-cli','--channels-title','已发首行','--json'));assert.equal(ep.id,'from-cli');
  assert.match(cli('digest','--format','markdown'),/命令行作品/);assert.equal(JSON.parse(cli('digest','--days','2')).windowDays,2);
  deleteRegistration('from-cli');
});

test('交叉评审回归：禁止裸根域名、未勾选草稿不拦提交、北京时间解析、草稿过滤与默认 7 天复盘口径',async()=>{
  // 1. 禁止裸根域名；允许 X /photo/1 和 /article/；未勾选平台的脏链接不阻断提交
  for (const [pid,url] of [['xhs','https://www.xiaohongshu.com/'],['douyin','https://www.douyin.com/'],['wechat','https://mp.weixin.qq.com/']]){
    const r=await req(route,'POST',{title:'裸根拦截',platforms:{[pid]:{enabled:true,url}}});
    assert.equal(r.status,400);assert.ok((await r.json()).fields[pid+'.url']);
  }
  const okX=await req(route,'POST',{title:'X兼容与未勾选忽略',publishedAt:'2026-12-01T08:00',platforms:{
    x:{enabled:true,url:'https://x.com/demo_creator/status/999001/photo/1',articleUrl:'https://x.com/demo_creator/article/999002'},
    xhs:{enabled:false,url:'not-a-valid-url'},
  }});
  assert.equal(okX.status,200);
  const savedX=await okX.json();
  assert.equal(D.getEpisode(savedX.id).schedule,'2026-12-01T00:00:00.000Z');
  deleteRegistration(savedX.id);

  // 2. 草稿扫描支持 xiaohongshu.md、跳过 mock-* 且按类型隔离 hints
  const videoRoot=path.join(dir,'videos');fs.mkdirSync(videoRoot);
  const mockDir=path.join(videoRoot,'mock-v1-final-fast');fs.mkdirSync(mockDir);
  fs.writeFileSync(path.join(mockDir,'project.json'),JSON.stringify({slug:'mock-v1-final-fast',name:'模拟视频'}));
  const realVid=path.join(videoRoot,'real-video-1');fs.mkdirSync(realVid);
  fs.writeFileSync(path.join(realVid,'project.json'),JSON.stringify({slug:'real-video-1',name:'真实视频',updatedAt:'2026-12-09T10:00:00+08:00'}));
  fs.writeFileSync(path.join(realVid,'platforms.json'),JSON.stringify({weixinchannel:{enabled:true,title:'',description:'第一行正文\n第二行'},douyin:{enabled:false,title:'停用抖音'}}));
  fs.writeFileSync(path.join(draft,'xiaohongshu.md'),'# 小红书专属标题\n正文内容');
  const { draftCandidates }=await import('../src/register.mjs');
  const scanned=await draftCandidates({contentPublisherDrafts:source,videoPublisherProjects:videoRoot});
  assert.ok(!scanned.candidates.some(c=>c.slug.startsWith('mock-')));
  const contentItem=scanned.candidates.find(c=>c.source==='content');
  const videoItem=scanned.candidates.find(c=>c.source==='video');
  assert.equal(contentItem.hints.xhsTitle,'小红书专属标题');
  assert.equal(contentItem.hints.douyinTitle,'');
  assert.equal(videoItem.hints.channelsTitle,'第一行正文');
  assert.equal(videoItem.hints.douyinTitle,'');
  assert.equal(videoItem.hints.wechatTitle,'');

  // 3. 默认 7 天摘要包含刚满第 7 天复盘的作品、排除 20 天前旧作，且 10:00 前与缺采 1 天仍可算 7 天涨粉、不拿陈旧数据充数
  const { buildDigest }=await import('../src/digest.mjs');
  const now=Date.parse('2026-12-10T09:30:00+08:00');
  const ep7=saveRegistration({title:'满7天作品',publishedAt:'2026-12-03T08:00:00+08:00',platforms:{wechat:{enabled:true,title:'满7天'}}});
  const ep20=saveRegistration({title:'20天前旧作',publishedAt:'2026-11-20T08:00:00+08:00',platforms:{wechat:{enabled:true,title:'旧作'}}});
  D.db.prepare('INSERT OR REPLACE INTO followers(day,platform,total,source) VALUES (?,?,?,?)').run('2026-12-01','xhs',1000,'t');
  D.db.prepare('INSERT OR REPLACE INTO followers(day,platform,total,source) VALUES (?,?,?,?)').run('2026-12-09','xhs',1050,'t');
  D.db.prepare('INSERT OR REPLACE INTO followers(day,platform,total,source) VALUES (?,?,?,?)').run('2026-12-01','douyin',200,'t');
  D.db.prepare('INSERT OR REPLACE INTO followers(day,platform,total,source) VALUES (?,?,?,?)').run('2026-12-02','douyin',202,'t');
  const d7=await buildDigest(7,now);
  assert.ok(d7.episodes.some(e=>e.id===ep7.id && e.reviews.length===3));
  assert.ok(!d7.episodes.some(e=>e.id===ep20.id));
  const xhsF=d7.followers.platforms.find(p=>p.id==='xhs');
  const dyF=d7.followers.platforms.find(p=>p.id==='douyin');
  assert.equal(xhsF.today,null);assert.equal(xhsF.week,50);
  assert.equal(dyF.today,null);assert.equal(dyF.week,null);
  assert.equal(d7.followers.coverage.total,1);
  deleteRegistration(ep7.id);deleteRegistration(ep20.id);
});
