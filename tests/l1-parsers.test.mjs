import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'maitian-parse-'));
process.env.MAITIAN_CONFIG=path.join(dir,'config.json');process.env.MAITIAN_DB=path.join(dir,'db');
fs.writeFileSync(process.env.MAITIAN_CONFIG,'{"readOnly":true,"batches":[["wechat"]]}',{mode:0o600});
const { num, parseXMetricsAriaLabel:parse, collectXMetrics, readXPostAriaLabel, buildXPostLabelExpr, extractYoutubeVideoId, extractXhsNoteId, extractDouyinVideoId, collectors }=await import('../src/metrics.mjs');
const { parseXFollowersText,parseYoutubeSubscribersText,followerCollectors }=await import('../src/followers.mjs');
const { parseWechatPublishPayload,parseWechatFollowerText,matchWechatArticle,registerWechatReadOnly }=await import('../src/wechat-readonly.mjs');
after(async()=>{(await import('../src/db.mjs')).db.close();fs.rmSync(dir,{recursive:true,force:true});});

test('英文、简体和繁体互动数与中文大数在相同口径下可比较',()=>{
  const expected={views:12000,likes:5000,comments:6,favorites:12,shares:8};
  for (const label of ['12,000 views, 5K likes, 6 replies, 12 bookmarks, 8 reposts',
    '1.2 万次浏览，5K次喜欢，6 条回复，12 次书签，8 次转帖','1.2萬 次觀看，5K 個喜歡，6 則回覆，12 個書籤，8 次轉發'])
    assert.deepEqual(parse(label),expected);
  assert.deepEqual(parse('1 reply, 1 bookmark, 2.1M views'),{views:2100000,likes:0,comments:1,favorites:1,shares:0});
  assert.deepEqual(parse('1.5億 次瀏覽，9 個讚，3 條回覆，2 個書籤，4 次轉推'),{views:150000000,likes:9,comments:3,favorites:2,shares:4});
  assert.equal(num('.'),null);assert.equal(num('1.5億'),150000000);
  assert.equal(parse(''),null);assert.equal(parse('账号已登录'),null);assert.equal(parse('0 views').views,0);
});
test('X 长文与引用视频合计，兼容 photo/article 后缀且同帖只算一次',async()=>{
  const url='https://x.com/test/status/123',article='https://x.com/test/article/456';
  const options={readLabel:async u=>u.includes('123')?'125 views, 3 likes':'20 次查看，1 个赞',pause:async()=>{}};
  const m=await collectXMetrics({url:url+'/photo/1',detail:'长文 '+article},options);
  assert.equal(m.views,145);assert.equal(m.likes,4);assert.equal(m.extra.长文播放,20);
  assert.equal((await collectXMetrics({url,p:{articleUrl:url+'/photo/1?s=20'}},options)).views,125);
});
test('识别多语粉丝和多种视频链接边界',()=>{
  for (const [s,n] of [['1.2K Followers',1200],['1.2万 关注者',12000],['356 位关注者',356],['356 追隨者',356],['账号资料',null]]) assert.equal(parseXFollowersText(s),n);
  assert.equal(parseYoutubeSubscribersText('Current subscribers\n1,234'),1234);assert.equal(parseYoutubeSubscribersText('当前订阅人数：1.2万'),12000);
  for (const kind of ['video','note']) assert.equal(extractDouyinVideoId(`https://www.douyin.com/${kind}/12345?from=test`),'12345');
  const id='a-b_Cde7890';
  for(const u of [`https://youtu.be/${id}?si=1`,`https://youtu.be/${id}/`,`https://m.youtube.com/watch?t=5&v=${id}`,`https://www.youtube.com/shorts/${id}?feature=share`,`https://www.youtube.com/live/${id}`,`https://www.youtube.com/embed/${id}`])
    assert.equal(extractYoutubeVideoId(u),id);
  assert.equal(extractYoutubeVideoId('https://youtu.be/a'),'');
  assert.equal(extractYoutubeVideoId('https://example.org/watch?v=test'),'');
  for (const p of ['explore','discovery/item'])assert.equal(extractXhsNoteId('https://www.xiaohongshu.com/'+p+'/aa123?xsec_token=demo#abc'),'aa123');
});
test('公众号嵌套记录、异常 ret 抛错、HTTP/短链兼容和粉丝表去重',()=>{
  const item={title:'文章',content_url:'http://mp.weixin.qq.com/s?__biz=MzA1&mid=100&idx=1&sn=abc',read_num:'1,234',like_num:7,old_like_num:2,comment_num:3,is_deleted:'0'};
  const page={publish_list:[{publish_info:JSON.stringify({appmsg_info:[item,{...item,title:'已删',is_deleted:1}]})}]};
  for(const data of [{publish_page:page},JSON.stringify({publish_page:JSON.stringify(page)})]){
    const rows=parseWechatPublishPayload(data);assert.equal(rows.length,1);assert.equal(rows[0].views,1234);assert.equal(rows[0].extra.在看,2);
  }
  assert.throws(()=>parseWechatPublishPayload({base_resp:{ret:200003,err_msg:'invalid session'}}),/ret=200003/);
  assert.deepEqual(parseWechatPublishPayload('网页'),[]);
  const arts=parseWechatPublishPayload({publish_page:page});
  assert.equal(matchWechatArticle(arts,{url:'https://mp.weixin.qq.com/s?__biz=MzA1&mid=100&idx=1&sn=xyz'})?.views,1234);
  assert.equal(matchWechatArticle(arts,{url:'https://mp.weixin.qq.com/s/ShortSlug123',title:'文章'})?.views,1234);
  assert.equal(matchWechatArticle([...arts,{...arts[0],url:'http://mp.weixin.qq.com/s?__biz=MzA1&mid=200&idx=1&sn=def'}],{url:'https://mp.weixin.qq.com/s/ShortSlug123',title:'文章'}),null);
  assert.deepEqual(parseWechatFollowerText('累计关注人数：1,008\n2026-12-08\t1\t3\t-2\t1,009\n2026-12-08\t1\t3\t-2\t1,009'),{total:1008,history:[{day:'2026-12-08',total:1009,gain:1,loss:3}]});
  assert.equal(parseWechatFollowerText('等待登录'),null);
  registerWechatReadOnly();assert.equal(typeof collectors.wechat,'function');assert.equal(typeof followerCollectors.wechat,'function');
});

function makeArticleDom(children) {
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
  const matchSelector = (el, sel) => String(sel || '').split(',').some(s => s.trim() && matchSimple(el, s.trim()));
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
  const root = build({ tag: 'document', children });
  return {
    querySelectorAll: sel => root.querySelectorAll(sel),
    querySelector: sel => root.querySelector(sel),
  };
}

test('X 2026 新版无 <time> 多卡片精准锁定主帖、防引用推文串帖并兼容旧版与长文', () => {
  const runExpr = (url, doc, pathname) => {
    const expr = buildXPostLabelExpr(url);
    assert.ok(expr);
    return new Function('document', 'location', 'return ' + expr)(doc, { pathname });
  };

  // 1) 多 <article> 无 <time>：通过 /analytics 强命中主帖，跳过上级与回复卡片
  const multi2026 = makeArticleDom([
    {
      tag: 'article',
      children: [
        { tag: 'a', attrs: { href: '/other/status/100' } },
        { tag: 'a', attrs: { href: '/other/status/100/analytics' } },
        { tag: 'div', attrs: { role: 'group', 'aria-label': '9 replies, 10 likes, 500 views' } },
      ],
    },
    {
      tag: 'article',
      children: [
        { tag: 'a', attrs: { href: '/demo_creator/status/200' } },
        { tag: 'a', attrs: { href: '/demo_creator/status/200/photo/1' } },
        { tag: 'a', attrs: { href: '/demo_creator/status/200/analytics' } },
        { tag: 'div', attrs: { role: 'group', 'aria-label': 'Media gallery' } },
        { tag: 'div', attrs: { role: 'group', 'aria-label': '58 replies, 44 likes, 3 bookmarks, 3362 views' } },
      ],
    },
    {
      tag: 'article',
      children: [
        { tag: 'a', attrs: { href: '/replyuser/status/300/analytics' } },
        { tag: 'div', attrs: { role: 'group', 'aria-label': '1 reply, 2 likes, 80 views' } },
      ],
    },
  ]);
  const label2026 = runExpr('https://x.com/demo_creator/status/200/photo/1', multi2026, '/demo_creator/status/200');
  assert.equal(label2026, '58 replies, 44 likes, 3 bookmarks, 3362 views');
  assert.deepEqual(parse(label2026), { views: 3362, likes: 44, comments: 58, favorites: 3, shares: 0 });

  // 2) 防引用串帖（Quote Tweet）：评论卡片排在前面且自身有 /status/999/analytics，内部引用目标 200（含 role=link 与正文裸链接）
  const quoteReplyFirst = makeArticleDom([
    {
      tag: 'article',
      children: [
        { tag: 'a', attrs: { href: '/commenter/status/999/analytics' } },
        { tag: 'a', attrs: { href: '/demo_creator/status/200' } },
        {
          tag: 'div',
          attrs: { role: 'link' },
          children: [
            { tag: 'a', attrs: { href: '/demo_creator/status/200' }, children: [{ tag: 'time' }] },
          ],
        },
        { tag: 'div', attrs: { role: 'group', 'aria-label': '99999 views, 888 likes' } },
      ],
    },
    {
      tag: 'article',
      children: [
        { tag: 'a', attrs: { href: '/demo_creator/status/200' } },
        { tag: 'div', attrs: { role: 'group', 'aria-label': '120 次查看，8 次喜欢，2 条回复' } },
      ],
    },
  ]);
  assert.equal(readXPostAriaLabel(quoteReplyFirst, '200', '/demo_creator/status/200'), '120 次查看，8 次喜欢，2 条回复');

  // 3) 页面仅有异主 /analytics 评论卡片（单卡片）时，即便 URL 匹配目标 200 也必须强排除返回 null
  const wrongSingle = makeArticleDom([
    {
      tag: 'article',
      children: [
        { tag: 'a', attrs: { href: '/commenter/status/999/analytics' } },
        { tag: 'div', attrs: { role: 'link' }, children: [{ tag: 'a', attrs: { href: '/demo_creator/status/200' } }] },
        { tag: 'div', attrs: { role: 'group', 'aria-label': '99999 views' } },
      ],
    },
  ]);
  assert.equal(readXPostAriaLabel(wrongSingle, '200', '/demo_creator/status/200'), null);

  // 4) 无 /analytics 无 <time> 场景：评论卡片含自身 status/999 与引用 status/200（无论是否包裹 role=link）均不误命中；主帖引用他人 777（在 role=link 内）仍精准命中
  const pureLinkDoc = makeArticleDom([
    {
      tag: 'article',
      children: [
        { tag: 'a', attrs: { href: '/commenter/status/999' } },
        { tag: 'div', attrs: { role: 'link' }, children: [{ tag: 'a', attrs: { href: '/demo_creator/status/200' } }] },
        { tag: 'div', attrs: { role: 'group', 'aria-label': '111 views' } },
      ],
    },
    {
      tag: 'article',
      children: [
        { tag: 'a', attrs: { href: '/commenter2/status/998' } },
        { tag: 'a', attrs: { href: '/demo_creator/status/200' } },
        { tag: 'div', attrs: { role: 'group', 'aria-label': '222 views' } },
      ],
    },
    {
      tag: 'article',
      children: [
        { tag: 'a', attrs: { href: '/demo_creator/status/200', role: 'link' } },
        {
          tag: 'div',
          attrs: { role: 'link' },
          children: [
            { tag: 'a', attrs: { href: '/other/status/777' } },
            { tag: 'div', attrs: { role: 'group', 'aria-label': '77777 views' } },
          ],
        },
        { tag: 'div', attrs: { role: 'group', 'aria-label': '333 views, 12 likes' } },
      ],
    },
  ]);
  assert.equal(readXPostAriaLabel(pureLinkDoc, '200', '/demo_creator/status/200'), '333 views, 12 likes');

  // 5) 旧版 <time> 锚点回归 + 忽略引用容器内的 <time>
  const legacyTimeDoc = makeArticleDom([
    {
      tag: 'article',
      children: [
        { tag: 'a', attrs: { href: '/reply/status/555' }, children: [{ tag: 'time' }] },
        {
          tag: 'div',
          attrs: { role: 'link' },
          children: [{ tag: 'a', attrs: { href: '/demo_creator/status/200' }, children: [{ tag: 'time' }] }],
        },
        { tag: 'div', attrs: { role: 'group', 'aria-label': '555 views' } },
      ],
    },
    {
      tag: 'article',
      children: [
        { tag: 'a', attrs: { href: '/i/web/status/200' }, children: [{ tag: 'time' }] },
        { tag: 'div', attrs: { role: 'group', 'aria-label': '1.2 萬次瀏覽，50 個讚' } },
      ],
    },
  ]);
  assert.equal(readXPostAriaLabel(legacyTimeDoc, '200', '/demo_creator/status/200'), '1.2 萬次瀏覽，50 個讚');

  // 6) X Articles (/article/<id>) 多卡片无 <time> 与单卡片详情页兜底回归
  const articleDoc = makeArticleDom([
    {
      tag: 'article',
      children: [
        { tag: 'a', attrs: { href: '/demo_creator/article/456/analytics' } },
        { tag: 'div', attrs: { role: 'group', 'aria-label': '2.1K views, 18 bookmarks, 30 likes' } },
      ],
    },
    {
      tag: 'article',
      children: [
        { tag: 'a', attrs: { href: '/reader/status/789/analytics' } },
        { tag: 'div', attrs: { role: 'group', 'aria-label': '10 views' } },
      ],
    },
  ]);
  assert.equal(runExpr('https://x.com/demo_creator/article/456', articleDoc, '/demo_creator/article/456'), '2.1K views, 18 bookmarks, 30 likes');

  const singleFallbackDoc = makeArticleDom([
    {
      tag: 'article',
      children: [{ tag: 'div', attrs: { role: 'group', 'aria-label': '66 views, 3 likes' } }],
    },
  ]);
  assert.equal(readXPostAriaLabel(singleFallbackDoc, '456', '/demo_creator/article/456'), '66 views, 3 likes');
  assert.equal(readXPostAriaLabel(singleFallbackDoc, '456', '/demo_creator/article/999'), null);
});
