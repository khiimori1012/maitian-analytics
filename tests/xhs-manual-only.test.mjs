import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maitian-manual-'));
const file = name => path.join(dir, name);
const cfg = JSON.parse(fs.readFileSync(new URL('../config.maitian-l1.example.json', import.meta.url)));
Object.assign(cfg, { rootPath:dir, chromePort:1, chromeProfile:file('profile'), draftSources:{contentPublisherDrafts:file('drafts'),videoPublisherProjects:file('videos')}, web:{port:0,key:'test-only'} });
process.env.MAITIAN_CONFIG = file('settings.json');
process.env.MAITIAN_DB = file('test.db');
for (const folder of Object.values(cfg.draftSources)) fs.mkdirSync(folder);
fs.writeFileSync(process.env.MAITIAN_CONFIG, JSON.stringify(cfg), {mode:0o600});
fs.cpSync(new URL('../src/', import.meta.url), file('src'), {recursive:true});
// 用替身记录所有浏览器入口，禁止测试进程接触真实浏览器。
fs.writeFileSync(file('src/chrome-shim.mjs'), `
  import fs from 'node:fs';
  export const PROFILE = process.env.MAITIAN_DB + ".profile";
  const record = what => fs.appendFileSync(process.env.MAITIAN_DB+'.calls',what+'\\n');
  export const chrome = { tabs:{create:({url})=>record(url)} };
  export const launchChrome = () => record('launch');
  export const withBrowser = () => record('traffic');
  export const closeConnection = () => {};
`);
const source = name => import(file('src/'+name+'.mjs'));
const C = await source('cdp-builtin'), D = await source('db');
const { accountTargets } = await source('account-targets');
const { collectFollowers, followerCollectors } = await source('followers');
const { collectTraffic } = await source('account-collect');
const { collectMetrics, collectors } = await source('metrics');
const { saveRegistration } = await source('register');
const { startWeb } = await source('web');
const driver = await source('driver');
const calls = () => fs.existsSync(file('test.db.calls')) ? fs.readFileSync(file('test.db.calls'),'utf8').trim().split('\n') : [];
const cli = (...args) => spawnSync(process.execPath, [file('src/hub.mjs'), ...args], {encoding:'utf8', timeout:4000});
const other = ['douyin','channels','wechat','youtube','x'];
const url = 'https://www.xiaohongshu.com/explore/abc123';
const blocked = /小红书已停用自动采集（仅保留历史与手工登记）/;
after(() => { D.db.close(); fs.rmSync(dir, {recursive:true,force:true}); });

test('只采五家，手工登记和复盘保留六家，误加回采集批次仍然拦截', () => {
  assert.deepEqual(cfg.batches, [['douyin'],['channels','wechat'],['youtube','x']]);
  assert.deepEqual(cfg.disabled, ['bilibili','instagram','kuaishou','threads','xhs','zhihu']);
  assert.deepEqual(cfg.manualOnly, ['xhs']);
  for (const c of [cfg, {...cfg, batches:[['xhs',...other]], disabled:[], manualOnly:['xhs','xhs','bad']}]) {
    assert.deepEqual(C.manualOnlyPlatforms(c), ['xhs']);
    assert.deepEqual(C.enabledPlatforms(c), other);
    assert.deepEqual(C.registrablePlatforms(c), [...other,'xhs']);
    assert.deepEqual(C.historyPlatforms(c), [...other,'xhs']);
    assert.deepEqual(accountTargets(c).map(t=>t.id), ['douyin']);
  }
  assert.deepEqual(C.historyPlatforms({...cfg,disabled:['xhs','x']}), [...other.slice(0,-1),'xhs']);
});

test('强选或混选在浏览器启动前拒绝，定时检查也不能绕过', () => {
  for (const cmd of ['login','doctor','metrics','metrics-accounts','followers','daemon','metrics-login']) {
    const result = cli(cmd, ...(cmd==='metrics-login' ? ['xhs'] : ['--only','xhs']));
    assert.equal(result.status,1,cmd);
    assert.match(result.stderr,blocked);
  }
  assert.match(cli('login','--only=douyin,xhs').stderr,blocked);
  assert.match(cli('doctor','--only','douyin,xhs').stderr,blocked);
  assert.deepEqual(calls(),[]);
});

test('底层体检、登录、采集与直接打开页面均零请求',async () => {
  const ids = ['douyin','xhs'];
  const seen = [];
  await assert.rejects(C.checkLoginReadOnly(ids,{config:cfg,withTab:u=>seen.push(u)}),blocked);
  await assert.rejects(driver.checkLogin(ids),blocked);
  await assert.rejects(driver.openForLogin([C.readPages(cfg).douyin,url]),blocked);
  await assert.rejects(driver.openTrafficLogin({platform:'xhs'}),blocked);
  await assert.rejects(driver.withTrafficBrowser({platform:'xhs'}),blocked);
  await assert.rejects((await source('account-xhs')).collectXhsVideos(),blocked);
  await assert.rejects(collectFollowers(ids),blocked);
  await assert.rejects(collectTraffic([],ids),blocked);
  await assert.rejects(collectMetrics({}, {only:ids}),blocked);
  await assert.rejects(collectors.xhs({}),blocked);
  await assert.rejects(followerCollectors.xhs(),blocked);
  assert.deepEqual(seen,[]);
  assert.deepEqual(calls(),[]);
});

test('已登记小红书不会触发采样，其他五家仍会采集粉丝和作品',async t => {
  const platforms = {xhs:{enabled:true,url}};
  const ep = saveRegistration({title:'手工作品',platforms});
  const ensureBrowser = t.mock.fn(), pause = async()=>{};
  assert.equal(await collectMetrics(D.getEpisode(ep.id),{ensureBrowser,pause}),null);
  assert.equal(ensureBrowser.mock.callCount(),0);
  assert.deepEqual(await collectTraffic(['douyin']),[]);
  const visits = [];
  for (const id of [...other,'xhs']) {
    t.mock.method(followerCollectors,id,async()=>({total:10}));
    t.mock.method(collectors,id,async()=>{visits.push(id);return {views:2};});
    if (id!=='xhs') platforms[id] = {enabled:true,title:'测试'};
  }
  platforms.x.url = 'https://x.com/test/status/123';
  platforms.youtube.url = 'https://youtu.be/abcdefghijk';
  const all = saveRegistration({title:'六家作品',platforms});
  await collectMetrics(D.getEpisode(all.id),{ensureBrowser,pause});
  assert.deepEqual(visits.sort(),[...other].sort());
  assert.deepEqual(Object.keys(await collectFollowers()).sort(),[...other].sort());
  assert.deepEqual(calls(),[]);
});

test('网页拒绝登录、检查、采集与开启，允许登记和查看历史，忽略旧登录告警',async t=>{
  const {saveAccountVideos} = await source('account-traffic');
  saveAccountVideos(D.db,'xhs',[{id:'abc123',url,title:'历史笔记',views:88}]);
  D.db.exec("INSERT INTO followers(day,platform,total) VALUES (date('now','-1 day'),'xhs',123); UPDATE account_traffic_state SET error='需要登录' WHERE platform='xhs'");
  D.setMeta('login:xhs','out'); D.setMeta('loginReason:xhs','需要登录');
  const server = startWeb();
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  if (!server.listening) await once(server,'listening');
  const base = 'http://127.0.0.1:'+server.address().port;
  const req = (route,body) => fetch(base+'/api/'+route,{method:body?'POST':'GET',body:JSON.stringify(body),
    headers:{cookie:'mt_key='+cfg.web.key,origin:base,'content-type':'application/json'}});
  for (const [route,body] of [
    ...['login','doctor','followers','metrics'].map(type=>['action',{type,platform:'xhs'}]),
    ['platform-toggle',{platform:'xhs',on:true}],['account-traffic',{type:'metricsLogin',id:'xhs'}],
    ['account-traffic',{type:'metricsAccounts',only:['xhs']}],
  ]) {
    const r = await req(route,body);
    assert.equal(r.status,403);
    assert.match((await r.json()).error,blocked);
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(process.env.MAITIAN_CONFIG)),cfg);
  const saved = await req('register/episode',{title:'网页登记',platforms:{xhs:{enabled:true,url}}});
  assert.equal(saved.status,200);
  const {id} = await saved.json();
  D.saveMetric('2025-01-01',id,'xhs',{views:77});
  const O = await (await req('overview')).json(), digest = await (await req('digest')).json();
  assert.equal(O.actions.length,0);
  assert.deepEqual(O.registrablePlatforms,[...other,'xhs']);
  const cards = vm.runInNewContext(fs.readFileSync(file('src/web/l1.js'),'utf8')
    .replace('return { toolbar,empty,editButtons,manualTask,onlyManual,hasViews };','return O.registrablePlatforms.map(platformCard);')+';L1',{O,document:{addEventListener(){}}});
  assert.match(cards.at(-1),/小红书 · 仅手工登记，不自动抓取/);
  for (const data of [O,digest]) {
    const health = data.health.platforms.find(p=>p.id==='xhs');
    assert.equal(health.state,'manual_only');
    assert.equal(health.reason,'已停用自动采集 · 仅保留历史与手工登记');
    assert.equal(data.episodes.find(e=>e.id===id).views,77);
  }
  assert.ok(O.followers.some(p=>p.platform==='xhs' && p.total===123));
  assert.equal(digest.followers.platforms.find(p=>p.id==='xhs').total,123);
  assert.equal(digest.accountTraffic.top5[0].views,88);
  assert.match(digest.markdown,/历史笔记/);
  assert.match(digest.markdown,/已停用自动采集 · 仅保留历史与手工登记/);
  assert.doesNotMatch(digest.markdown,/需要登录|覆盖 \d+\/6/);
  const traffic = await (await req('account-traffic')).json();
  assert.equal(traffic.videos[0].title,'历史笔记');
  assert.equal(traffic.statuses.find(s=>s.id==='xhs').error,'');
  assert.deepEqual(calls(),[]);
});

test('大份复盘摘要写入管道时保留完整内容',()=>{
  for (let i = 0; i < 70; i++) saveRegistration({
    title:'长摘要'+i+'作品'.repeat(40), platforms:{xhs:{enabled:true,url}},
  });
  const result = cli('digest','--days','30','--format','json');
  assert.equal(result.status,0,result.stderr);
  assert.ok(Buffer.byteLength(result.stdout)>65536);
  const digest = JSON.parse(result.stdout);
  assert.equal(digest.episodes.filter(ep=>ep.title.startsWith('长摘要')).length,70);
  assert.match(digest.markdown,/长摘要69/);
});

test('命令行可以手工登记，默认登录只打开其余五家',()=>{
  const saved = cli('register','--title','示例','--xhs',url);
  assert.equal(saved.status,0,saved.stderr);
  assert.match(saved.stdout,/仅手工登记，不自动抓取/);
  assert.deepEqual(calls(),[]);
  const result = cli('login');
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(calls(),['launch',...other.map(id=>C.readPages(cfg)[id])]);
});

const formScript = fs.readFileSync(file('src/web/l1.js'),'utf8');
const overview = {
  readOnly:true, registrablePlatforms:[...other,'xhs'],
  health:{platforms:[...other.map(id=>({id,disabled:false})),{id:'xhs',disabled:true,state:'manual_only'}]},
};

// 运行网页实际的勾选、提交与提示逻辑，草稿请求只回空数组。
async function submitForm(selected) {
  const controls = new Map(), notes = [];
  let click, saved;
  function field(key) {
    if (!controls.has(key)) controls.set(key,{value:'',closest:()=>form,replaceChildren(){}});
    return controls.get(key);
  }
  const form = {elements:{namedItem:field},querySelector:field,querySelectorAll:()=>[]};
  const dialog = {setAttribute(){},showModal(){this.open=true;},close(){this.open=false;},
    querySelector:key=>key==='form'?form:field(key)};
  const document = {addEventListener:(_,fn)=>{click=fn;},createElement:tag=>tag==='dialog'?dialog:{},
    body:{append(node){if(node.role==='status')notes.push(node.textContent);}}};
  vm.runInNewContext(formScript,{O:overview,document,crypto,Option:class {},setTimeout(){},load(){},
    async fetch(route,options) {
      if (route==='/api/register/candidates') return {ok:true,json:async()=>({candidates:[]})};
      assert.equal(route,'/api/register/episode');
      saved=JSON.parse(options.body);
      return {ok:true,json:async()=>({ok:true})};
    }});
  await click({target:{closest:()=>({dataset:{l1:'new'}})}});
  field('title').value='样稿';
  for (const id of selected) {
    const checkbox=field(id+'.enabled');
    checkbox.checked=true; checkbox.onchange();
    field(id+'.title').value='笔记标题';
  }
  await form.onsubmit({preventDefault(){}});
  assert.deepEqual(Object.keys(saved.platforms).sort(),[...selected].sort());
  assert.equal(notes.length,1);
  return {note:notes[0],markup:field('.l1-content').innerHTML,button:field('[type=submit]').textContent};
}

test('只勾小红书保存不引导采集或追踪',async()=>{
  const {note,markup,button}=await submitForm(['xhs']);
  assert.match(note,/已登记.*不自动采集/);
  assert.doesNotMatch(note+markup+button,/采流量|加入追踪|首轮数据/);
});
test('混选只提示已勾选的可采平台',async()=>{
  const {note}=await submitForm(['xhs','douyin']);
  assert.match(note,/仅.*抖音/);
  assert.match(note,/小红书.*不自动采集/);
  assert.doesNotMatch(note,/视频号|公众号|首轮数据/);
});
test('纯自动平台保持原有采集提示',async()=>{
  const {note,button}=await submitForm(['douyin']);
  assert.equal(note,'已登记，点「采流量」可立即拉取首轮数据');
  assert.equal(button,'保存并加入追踪');
});

test('复盘区分手工无数据、零播放、已有数据与混合登记',async()=>{
  const {buildDigest}=await source('digest');
  const platforms={xhs:{enabled:true,title:'标题'}};
  const publishedAt=new Date(Date.now()-2*86400000).toISOString();
  for (const views of [null,0,999]) {
    const {id}=saveRegistration({title:'手工-'+views,publishedAt,platforms});
    if (views!==null) D.saveMetric(publishedAt.slice(0,10),id,'xhs',{views});
  }
  saveRegistration({title:'混选样稿',platforms:{...platforms,douyin:{enabled:true,title:'抖音标题'}}});
  const digest=await buildDigest();
  const lines=digest.markdown.split('\n');
  for (const views of [null,0,999]) {
    const title='手工-'+views, i=lines.findIndex(l=>l.startsWith('- '+title+' '));
    assert.equal(digest.episodes.find(e=>e.title===title).views,views);
    assert.ok(lines[i].includes('小红书 '+(views??'暂无历史数据')),lines[i]);
    assert.doesNotMatch(lines[i]+lines[i+1],/待采集/);
  }
  const mixed=lines.find(l=>l.startsWith('- 混选样稿 '));
  assert.match(mixed,/小红书 暂无历史数据/);
  assert.match(mixed,/抖音 待采集/);
});

test('网页档案中无读数与真实的零、999 分开显示',()=>{
  const page=fs.readFileSync(file('src/web/pages.html'),'utf8');
  const archive=page.slice(page.indexOf('function vArchive()'),page.indexOf('\n}',page.indexOf('function vArchive()'))+2);
  for (const views of [null,0,999]) {
    const e={views:views??0,covers:[],tasks:[{platform:'xhs',state:'published',m:views==null?null:{views}}]};
    const html=vm.runInNewContext(formScript+'\n'+archive+'\nvArchive()',{
      O:{...overview,episodes:[e]},document:{addEventListener(){}},fmt:String,esc:String,when:()=>''});
    assert.ok(html.includes(views===null?'暂无历史数据':views+' 播放'),html);
  }
});

test('大屏、详情和当日复盘不把没有读数当成零播放',async()=>{
  const page=fs.readFileSync(file('src/web/pages.html'),'utf8');
  const board=fs.readFileSync(file('src/web/board.html'),'utf8');
  const detail=page.slice(page.indexOf('async function vEpisode('),page.indexOf('function settingsHTML('));
  const stats=board.slice(board.indexOf('const METR ='),board.indexOf('function gain3P('));
  for (const views of [null,0,999]) {
    const t={platform:'xhs',state:'published',m:views===null?null:{views},copy:{title:'样稿',tags:[]}};
    const e={views:views??0,name:'样稿',covers:[],files:[],logs:[],tasks:[t],
      reviews:[{age:1,views:views??0,rows:views===null?[]:[{p:'xhs',views}]}]};
    const context=vm.createContext({O:overview,document:{addEventListener(){}},cur:e,api:()=>e,PL:['xhs'],PN:{xhs:'小红书'},
      fmt:n=>String(n??'–'),esc:String,sec:String,safeUrl:()=>'',chip:()=>'',logo:()=>'',pct:()=>'',inter:()=>0});
    vm.runInContext([formScript,detail,stats].join('\n'),context);
    const hero=vm.runInContext('numsHTML(cur)',context);
    const html=await vm.runInContext('vEpisode(1)',context);
    assert.doesNotMatch(hero+html,/还没采到播放|采这一期的流量/);
    assert.ok(hero.includes(views===null?'暂无历史数据':'class="val">'+views+'<'));
    assert.ok(html.includes('<b>'+(views??'暂无历史数据')+'</b>'));
    assert.ok(html.split('第 1 天</b>')[1].startsWith('</td><td class="n"><b>'+(views??'暂无历史数据')+'</b>'));
  }
});

test('隔离网页和摘要按实际读数区分未采、全空、零值与部分有值',async t=>{
  const before=calls();
  const server=startWeb();
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  if (!server.listening) await once(server,'listening');
  const api=async route=>{
    const r=await fetch('http://127.0.0.1:'+server.address().port+route,{headers:{cookie:'mt_key='+cfg.web.key}});
    assert.equal(r.status,200);
    return r.json();
  };
  const now=Date.now();
  const make=(title,minutes,metrics,mixed=false)=>{
    const publishedAt=new Date(now-minutes*60000).toISOString();
    const ids=mixed?['xhs','douyin','channels']:['xhs'];
    const platforms=Object.fromEntries(ids.map(p=>[p,{enabled:true,title}]));
    const {id}=saveRegistration({title,publishedAt,platforms});
    for (const [platform,m] of Object.entries(metrics)) D.saveMetric(publishedAt.slice(0,10),id,platform,m);
    return id;
  };
  const first=make('最早一篇',6*1440,{xhs:{views:999,likes:1}});
  const missingViews=make('仅互动',1490,{xhs:{likes:4}},true);
  const history=make('前日读数',1500,{xhs:{views:999}});
  const ref=make('对照篇',10,{xhs:{views:999}});
  const absent=make('混选未采',9,{},true);
  const empty=make('混选全空',8,{xhs:{},douyin:{}},true);
  const zero=make('真实零',7,{douyin:{views:0,likes:0}},true);
  const noInteractions=make('只有播放',6,{xhs:{views:999}});
  const zeroInteractions=make('零互动',5,{xhs:{views:999,comments:0}});
  const partial=make('部分有数',4,{xhs:{views:999},douyin:{views:1,likes:3,shares:2},channels:{}},true);
  const O=await api('/api/overview'), digest=await api('/api/digest');
  const page=fs.readFileSync(file('src/web/pages.html'),'utf8');
  const shared=fs.readFileSync(file('src/web/mt.js'),'utf8');
  const context=vm.createContext({O,document:{addEventListener(){}},api,sec:String,abtn:()=>''});
  vm.runInContext([shared.slice(0,shared.indexOf('const delta =')),formScript,
    page.slice(page.indexOf('async function vEpisode('),page.indexOf('function settingsHTML('))].join('\n'),context);
  async function inspect(id) {
    const e=await api('/api/episode?id='+id), summary=digest.episodes.find(p=>p.id===id);
    const html=await vm.runInContext('vEpisode('+JSON.stringify(id)+')',context);
    const head=[...html.matchAll(/class="val">([^<]*)/g)].slice(0,3).map(m=>m[1]);
    const day=html.split('第 1 天</b>')[1].split('</tr>')[0];
    const cells=[...day.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map(m=>m[1].replace(/<[^>]*>/g,''));
    return {e,summary,html,head,cells,review:e.reviews[0]};
  }
  for(const [id,label] of [[absent,'无行'],[empty,'播放全空']]) await t.test(label+'不显示零播放、不和对照篇相除',async()=>{
    const {e,summary,review,cells}=await inspect(id);
    assert.equal(review.partial,true);
    assert.equal(review.prev.views,999);
    assert.deepEqual(cells.slice(0,4),['待采集','–','「对照篇」999','–']);
    assert.deepEqual([e.views,review.views,summary.views,e.inter,review.ints],[null,null,null,null,null]);
  });
  await t.test('有播放无互动时，平台、当日、详情和摘要都没有互动率',async()=>{
    const {e,summary,html,head,cells,review}=await inspect(noInteractions);
    assert.deepEqual(head,['999','–','–']);
    assert.deepEqual(cells.slice(0,2),['999','–']);
    assert.equal(review.prev.views,0);
    assert.equal(cells[3],'–');
    assert.doesNotMatch(html,/0\.0%|Infinity|NaN/);
    assert.deepEqual([e.inter,review.ints,review.rows[0].inter,summary.interactions,summary.interactionRate],[null,null,null,null,null]);
    const old=await inspect(history);
    assert.equal(old.summary.reviews[0].cur.ints,null);
    assert.equal(old.review.ints,null);
  });
  await t.test('真实零值正常显示，零分母不算互动率',async()=>{
    const z=await inspect(zero);
    assert.deepEqual(z.head,['0','0','–']);
    assert.deepEqual(z.cells.slice(0,4),['0','–','「对照篇」999','0%']);
    assert.equal(z.summary.interactionRate,null);
    const n=await inspect(zeroInteractions);
    assert.deepEqual(n.head,['999','0','0.0%']);
    assert.deepEqual(n.cells.slice(0,2),['999','0.0%']);
    assert.equal(n.summary.interactionRate,0);
  });
  await t.test('无对照时不算对比，无播放时保留互动但不算互动率',async()=>{
    const earliest=await inspect(first);
    assert.equal(earliest.review.prev,null);
    assert.equal(earliest.cells[3],'–');
    const {head,cells,review,summary}=await inspect(missingViews);
    assert.deepEqual(head,['待采集','4','–']);
    assert.deepEqual(cells.slice(0,2),['待采集','–']);
    assert.equal(cells[3],'–');
    assert.deepEqual([review.views,review.ints,summary.views,summary.interactions,summary.interactionRate],[null,4,null,4,null]);
    assert.deepEqual([summary.reviews[0].cur.views,summary.reviews[0].cur.ints],[null,4]);
  });
  await t.test('混选有部分读数时按已有值合计',async()=>{
    const {e,summary,review,head,cells}=await inspect(partial);
    assert.deepEqual(head,['1,000','5','0.5%']);
    assert.deepEqual(cells.slice(0,2),['1,000','0.5%']);
    assert.deepEqual([e.views,e.inter,review.views,review.ints],[1000,5,1000,5]);
    assert.deepEqual([summary.views,summary.interactions,summary.interactionRate],[1000,5,0.005]);
  });
  assert.equal((await inspect(ref)).e.views,999);
  assert.match(digest.markdown,/只有播放 · 播放 999 · 互动 暂无历史数据 · 互动率 暂无历史数据/);
  assert.match(digest.markdown,/零互动 · 播放 999 · 互动 0 · 互动率 0\.0%/);
  assert.deepEqual(calls(),before);
});
