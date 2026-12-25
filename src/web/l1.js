// 只读版的两个页面共用弹窗。来自草稿和登记记录的文字通过 textContent/value 填入。
const L1 = (() => {
  const names = { xhs:'小红书', douyin:'抖音', channels:'微信视频号', x:'X', youtube:'YouTube', wechat:'微信公众号' };
  const links = { xhs:'https://www.xiaohongshu.com/explore/…', douyin:'https://www.douyin.com/video/…', x:'https://x.com/demo_creator/status/…',
    youtube:'https://youtu.be/… 或 https://www.youtube.com/watch?v=…', wechat:'https://mp.weixin.qq.com/s/…' };
  const hints = { xhs:'小红书标题', douyin:'抖音作品标题', channels:'视频号正文首行或短标题', wechat:'公众号文章完整标题', youtube:'视频标题（可选）' };
  const active = () => O.health.platforms.filter(p=>!p.disabled && Object.hasOwn(names,p.id)).map(p=>p.id);
  const manualTask = t => t?.state === 'published' && O.health.platforms.some(p=>p.id===t.platform && p.state==='manual_only');
  function onlyManual(e) {
    const published = e.tasks.filter(t=>t.state==='published');
    return published.length > 0 && published.every(manualTask);
  }
  const hasViews = e => e.tasks.some(t=>t.state==='published' && Number.isFinite(t.m?.views));
  function savedMessage(ids) {
    const automatic = active();
    const manual = ids.filter(id=>!automatic.includes(id)).map(id=>names[id]);
    if (!manual.length) return '已登记，点「采流量」可立即拉取首轮数据';
    const collect = ids.filter(id=>automatic.includes(id)).map(id=>names[id]);
    return '已登记，' + manual.join('、') + '不自动采集' + (collect.length ? '。仅可采集' + collect.join('、') + '的数据' : '');
  }
  const toolbar = on => {
    const nav = [['board','大屏','/'],['traffic','流量','/p#/traffic'],['archive','档案','/p#/archive'],['system','系统','/p#/system']];
    const [state,label] = loginLight(O.health);
    return `<header class="top l1-top"><a class="logo" href="/">麦<i>田</i></a><span class="l1-badge">只读数据模式</span>
      <nav class="nav">${nav.map(([key,text,url])=>`<a href="${url}" class="${key===on?'on':''}">${text}</a>`).join('')}</nav>
      <div class="l1-lights"><span class="light ${O.health.chrome?'ok':'warn'}">浏览器${O.health.chrome?'在线':'离线'}</span><span class="light ${state}">${esc(label)}</span></div>
      <div class="btns"><button class="btn" data-l1="digest">复盘摘要</button><button class="btn pri" data-l1="new">＋ 登记作品</button></div></header>`;
  };
  const empty = () => `<section class="l1-empty"><h2>登记第一篇已发作品</h2><p>已启用 ${active().length} 个平台。登记作品后可以比较发布第 1、3、7 天的表现，也可以先扫描账号历史。</p>
    <div class="btns"><button class="btn pri" data-l1="new">＋ 登记第一篇作品</button><button class="btn" data-l1="scan">扫描已启用账号历史</button></div></section>`;
  const editButtons = e => e.registered ? `<div class="btns l1-edit"><button class="btn" data-l1="edit" data-id="${esc(e.id)}">编辑登记</button><button class="btn danger" data-l1="delete" data-id="${esc(e.id)}">删除登记</button></div>` : '';
  async function request(url, method='GET', body) {
    const r = await fetch(url, method==='GET' ? {} : {method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const data = await r.json().catch(()=>({}));
    if (!r.ok) throw Object.assign(new Error(data.error || (r.status===401?'请重新登录看板':'读取失败，请重试')), {fields:data.fields});
    return data;
  }
  function toast(text) {
    const node = document.createElement('div'); node.className='toast l1-toast'; node.role='status'; node.textContent=text;
    document.body.append(node); setTimeout(()=>node.remove(),3000);
  }
  function dialog(title) {
    const el = document.createElement('dialog');
    el.className = 'l1-dialog'; el.setAttribute('aria-label',title);
    el.innerHTML = `<header><h2></h2><button class="btn l1-close" aria-label="关闭">×</button></header><div class="l1-content"></div>`;
    el.querySelector('h2').textContent=title; document.body.append(el); el.showModal();
    const state = { dirty:false, busy:false, el, body:el.querySelector('.l1-content') };
    function dismiss() {
      if (!state.busy && (!state.dirty || confirm('要放弃还没保存的修改吗？'))) el.close();
    }
    el.oncancel = event=>{event.preventDefault();dismiss();};
    el.onclick = event=>{if(event.target===el){const r=el.getBoundingClientRect(); if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)dismiss();}};
    el.querySelector('.l1-close').onclick=dismiss; el.onclose=()=>el.remove();
    return {dismiss,state};
  }
  // 统一按北京时间（UTC+8）格式化与回传，避免受系统或浏览器时区影响。
  const bjLocalTime = date => new Date(date.getTime() + 8 * 3600000).toISOString().slice(0, 16);
  const parseBjInput = v => {
    const s = String(v || '').trim();
    if (!s) return NaN;
    return Date.parse(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s) ? s + ':00+08:00' : s);
  };
  const validClientUrl = (pid, link) => {
    let u; try { u = new URL(link); } catch { return false; }
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
    const h = u.hostname;
    if (pid === 'xhs') return /^(?:www\.)?xiaohongshu\.com$/.test(h) && /^\/(?:explore|discovery\/item)\/[\w-]+\/?$/.test(u.pathname);
    if (pid === 'douyin') return /^(?:www\.)?douyin\.com$/.test(h) && /^\/(?:video|note)\/\d+\/?$/.test(u.pathname);
    if (pid === 'x') return /^(?:www\.)?(?:x|twitter)\.com$/.test(h) && /^\/(?:\w+|i\/web)\/(?:status|article)\/\d+(?:\/(?:photo|video)\/\d+|\/analytics)?\/?$/.test(u.pathname);
    if (pid === 'youtube') {
      const id = h === 'youtu.be' ? u.pathname.match(/^\/([\w-]+)\/?$/)?.[1] : /^(?:(?:www|m)\.)?youtube\.com$/.test(h) ? (u.pathname === '/watch' ? u.searchParams.get('v') : u.pathname.match(/^\/(?:shorts|live|embed)\/([\w-]+)\/?$/)?.[1]) : '';
      return !!(id && /^[\w-]{6,20}$/.test(id));
    }
    if (pid === 'wechat') return h === 'mp.weixin.qq.com' && (/^\/s\/[\w-]+\/?$/.test(u.pathname) || (u.pathname === '/s' && u.searchParams.has('__biz') && u.searchParams.has('mid')));
    return true;
  };
  const copyText = async text => {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* 退回选区复制 */ }
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
    document.body.append(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  };
  const field = (key,label,attr='')=>`<label class="l1-field">${label}<input name="${key}" ${attr}><small data-error="${key}"></small></label>`;
  function platformCard(pid) {
    return `<div class="l1-platform"><label><input type="checkbox" name="${pid}.enabled"> <i style="background:var(--p-${pid})"></i> ${names[pid]}${active().includes(pid) ? '' : ' · 仅手工登记，不自动抓取'}</label><div class="l1-inputs" hidden>
      ${links[pid]?field(pid+'.url','作品链接',`placeholder="${links[pid]}"`):''}
      ${hints[pid]?field(pid+'.title',hints[pid]):''}
      ${pid==='x'?' <details><summary>同时关联 X 长文链接</summary>'+field('x.articleUrl','长文帖子链接','placeholder="https://x.com/…/status/…"')+'</details>':''}
    </div></div>`;
  }
  async function registration(id) {
    const {state,dismiss} = dialog(id?'编辑登记':'登记已发作品'), {body,el} = state;
    body.textContent='读取登记信息…';
    let original;
    if (id) {
      try { original=await request('/api/register/episode?id='+encodeURIComponent(id)); }
      catch(e){body.textContent=e.message; return;}
    }
    if (!el.open) return;
    const ids=O.registrablePlatforms;
    body.innerHTML = `<form novalidate><p class="l1-alert" role="alert" hidden></p><fieldset>
      <label class="l1-field">从最近草稿一键带入（只读）<select name="source" disabled><option>读取最近草稿…</option></select></label>
      <p class="l1-hint" role="status"></p>${field('title','作品总标题','maxlength="240" autocomplete="off"')}
      <div class="l1-grid"><label class="l1-field">作品类型<select name="kind"><option value="video">视频</option><option value="article">图文</option></select></label>
      ${field('publishedAt','发布时间','type="datetime-local"')}</div>
      <details class="l1-more"><summary>期数与简称（可选）</summary><div class="l1-grid">${field('episode','期数','type="number" min="1"')}${field('nick','简称')}</div></details>
      <h3>已发布的平台</h3><small data-error="platforms"></small>${ids.map(platformCard).join('')}</fieldset>
      <footer><span data-status role="status"></span><button class="btn" type="button" data-cancel>取消</button><button class="btn pri" type="submit">保存登记</button></footer></form>`;
    const form=el.querySelector('form'), input=k=>form.elements.namedItem(k);
    const published = original?.publishedAt ? new Date(original.publishedAt) : new Date();
    input('publishedAt').value=bjLocalTime(published);
    for (const key of ['title','nick','kind','episode']) if(original?.[key]!=null) input(key).value=original[key];
    function expand(pid) {
      const cb=input(pid+'.enabled'); cb.closest('.l1-platform').querySelector('.l1-inputs').hidden=!cb.checked;
    }
    function updateSaveLabel() {
      const selected = ids.filter(pid=>input(pid+'.enabled').checked), automatic = active();
      form.querySelector('[type=submit]').textContent = selected.length && selected.every(pid=>automatic.includes(pid)) ? '保存并加入追踪' : '保存登记';
    }
    let userTouchedPlatforms = !!id;
    for (const pid of ids) {
      const p=original?.platforms[pid];
      input(pid+'.enabled').checked=!!p?.enabled; expand(pid);
      for (const key of ['title','url','articleUrl']) if (input(pid+'.'+key)) input(pid+'.'+key).value=p?.[key]||'';
      input(pid+'.enabled').onchange=()=>{userTouchedPlatforms=true;expand(pid);updateSaveLabel();};
    }
    updateSaveLabel();
    form.oninput=form.onchange=()=>{state.dirty=true;};
    form.querySelector('[data-cancel]').onclick=dismiss;
    const picker=input('source'),hint=form.querySelector('.l1-hint');
    const noDrafts=()=>{picker.replaceChildren(new Option('手工填写','')); picker.disabled=true; hint.textContent='未检测到本地草稿，直接手填即可';};
    request('/api/register/candidates').then(({candidates,warnings})=>{
      if (!candidates.length) return noDrafts();
      picker.replaceChildren(new Option('选择最近草稿…','')); picker.disabled=false;
      for (const [source,name] of [['content','图文草稿'],['video','视频项目']]) {
        const group=document.createElement('optgroup');group.label=name;
        candidates.forEach((c,i)=>{if(c.source===source)group.append(new Option(c.title,String(i)));});
        if (group.children.length) picker.append(group);
      }
      hint.textContent=warnings?.length?'部分草稿目录不可读，可以直接手填':'';
      picker.onchange=()=>{
        if (picker.value==='') return;
        const c=candidates[Number(picker.value)];
        input('title').value=c.title; input('kind').value=c.kind;
        for (const pid of ids) {
          const val = c.hints?.[pid+'Title'] || '';
          if (input(pid+'.title')) input(pid+'.title').value = val;
          if (!userTouchedPlatforms) {
            input(pid+'.enabled').checked = !!val;
            expand(pid);
          }
        }
        updateSaveLabel();
        state.dirty=true;hint.classList.add('success');hint.textContent='已带入标题，核对勾选平台并补贴已发链接即可';
      };
    }).catch(noDrafts);
    // 同一次弹窗始终使用同一编号，断线后再次保存只会更新该条。
    const regId=id||'reg-'+new Date(Date.now()+8*3600000).toISOString().slice(0,10).replaceAll('-','')+'-'+crypto.randomUUID().slice(0,8);
    form.onsubmit=async event=>{
      event.preventDefault();if(state.busy)return;
      const alert=form.querySelector('.l1-alert'), btn=form.querySelector('[type=submit]'), status=form.querySelector('[data-status]');
      const rawTime = input('publishedAt').value;
      const data={id:regId,title:input('title').value,kind:input('kind').value,nick:input('nick').value,
        publishedAt:rawTime,platforms:{}};
      const parsedMs = parseBjInput(rawTime);
      if (rawTime === bjLocalTime(published)) data.publishedAt = published.toISOString();
      else if (Number.isFinite(parsedMs)) data.publishedAt = new Date(parsedMs).toISOString();
      if (input('episode').value) data.episode=Number(input('episode').value);
      for (const pid of ids) if(input(pid+'.enabled').checked) {
        data.platforms[pid]={enabled:true}; for (const k of ['url','title','articleUrl']) if(input(pid+'.'+k))data.platforms[pid][k]=input(pid+'.'+k).value;
      }
      form.querySelectorAll('[aria-invalid]').forEach(n=>n.removeAttribute('aria-invalid'));
      form.querySelectorAll('[data-error]').forEach(n=>n.textContent='');
      state.busy=true;form.querySelector('fieldset').disabled=btn.disabled=true;btn.textContent='保存中…';alert.hidden=true;status.textContent='';
      try {
        const fields = {};
        if (!data.title.trim() || [...data.title.trim()].length > 120) fields.title = '请填写 1 到 120 字的作品总标题';
        if (!Object.keys(data.platforms).length) fields.platforms = '至少勾选一个平台';
        if (!Number.isFinite(Date.parse(data.publishedAt))) fields.publishedAt = '请填写有效的发布时间';
        for (const [pid,p] of Object.entries(data.platforms)) {
          if (pid === 'channels' && !p.title?.trim()) fields['channels.title'] = '请填写视频号正文首行或短标题';
          if (['youtube','x'].includes(pid) && !p.url?.trim()) fields[pid+'.url'] = '请填写作品链接';
          if (!p.title?.trim() && !p.url?.trim() && ['wechat','xhs','douyin'].includes(pid)) fields[pid+'.title'] = '请填写标题或作品链接';
          if (p.url?.trim() && !validClientUrl(pid, p.url.trim())) fields[pid+'.url'] = names[pid] + '需要有效的本平台 HTTPS 作品链接';
          if (p.articleUrl?.trim() && (pid !== 'x' || !validClientUrl('x', p.articleUrl.trim()))) fields[pid+'.articleUrl'] = '请填写有效的 X 长文帖子链接';
        }
        if (Object.keys(fields).length) throw Object.assign(new Error('请检查标出的登记信息'),{fields});
        await request('/api/register/episode','POST',data);el.close();toast(savedMessage(Object.keys(data.platforms)));await load();
      } catch(e) {
        alert.hidden=false;alert.textContent=e.message;status.textContent='未保存';
        for (const [key,message] of Object.entries(e.fields||{})) {
          const node=Array.from(form.querySelectorAll('[data-error]')).find(n=>n.dataset.error===key);
          if(node){node.textContent=message;const details=node.closest('details');if(details)details.open=true;}
          input(key)?.setAttribute('aria-invalid','true');
        }
        alert.scrollIntoView({block:'nearest'});
      } finally {state.busy=false;form.querySelector('fieldset').disabled=btn.disabled=false;updateSaveLabel();}
    };
  }
  async function digest() {
    const {state:{body,el}}=dialog('复盘摘要');
    let currentDays = 7, seq = 0;
    body.innerHTML = `<div class="l1-days" role="group" aria-label="复盘时间窗口">
      ${[7,14,30].map(d=>`<button type="button" class="btn${d===7?' pri':''}" data-days="${d}">近 ${d} 天</button>`).join('')}
    </div><div class="l1-digest-body"></div>`;
    const slot = body.querySelector('.l1-digest-body');
    const dayBtns = [...body.querySelectorAll('[data-days]')];
    async function read(days = currentDays) {
      currentDays = days;
      const mySeq = ++seq;
      dayBtns.forEach(b => b.classList.toggle('pri', Number(b.dataset.days) === days));
      slot.innerHTML = `<div class="l1-skeleton" role="status">正在整理近 ${days} 天的数据…</div>`;
      try {
        const {markdown} = await request('/api/digest?days=' + days);
        if (!el.open || mySeq !== seq) return;
        slot.innerHTML = '<pre class="l1-preview"></pre><footer><button type="button" class="btn pri">一键复制摘要</button></footer>';
        slot.querySelector('pre').textContent = markdown;
        const btn = slot.querySelector('button');
        btn.onclick = async () => {
          if (await copyText(markdown)) {
            btn.textContent = '已复制 ✓';
            setTimeout(() => { if (el.open) btn.textContent = '一键复制摘要'; }, 2000);
          } else toast('复制受限，请选中摘要复制');
        };
      } catch (e) {
        if (!el.open || mySeq !== seq) return;
        slot.innerHTML = '<p role="alert" style="padding:16px 20px"></p><footer><button type="button" class="btn">重试</button></footer>';
        slot.querySelector('p').textContent = e.message;
        slot.querySelector('button').onclick = () => read(currentDays);
      }
    }
    dayBtns.forEach(b => { b.onclick = () => read(Number(b.dataset.days)); });
    await read(7);
  }
  async function remove(id) {
    const e=O.episodes.find(e=>e.id===id); if(!e)return;
    const {state,dismiss}=dialog('删除登记'), {body,el}=state;
    body.innerHTML='<p></p><footer><button class="btn">取消</button><button class="btn danger">确认删除</button></footer>';
    body.querySelector('p').textContent='确定删除《'+e.name+'》及本机历史采集记录？不影响平台已发布内容。';
    const [cancel,confirmButton]=body.querySelectorAll('button');cancel.onclick=dismiss;
    confirmButton.onclick=async()=>{
      state.busy=confirmButton.disabled=true;
      try {await request('/api/register/episode?id='+encodeURIComponent(id),'DELETE',{});el.close();toast('已删除登记');location.hash='/archive';await load();}
      catch(e){body.querySelector('p').textContent=e.message;} finally {state.busy=confirmButton.disabled=false;}
    };
  }
  document.addEventListener('click',async event=>{
    const btn=event.target.closest('[data-l1]');if(!btn)return;
    try {
      switch(btn.dataset.l1){
        case 'new':case 'edit': await registration(btn.dataset.id);break;
        case 'delete':await remove(btn.dataset.id);break;
        case 'digest':await digest();break;
        case 'scan':
          btn.disabled=true;await request('/api/account-traffic','POST',{type:'metricsAccounts'});toast('已开始扫描账号作品');break;
      }
    } catch(e){toast(e.message);} finally {btn.disabled=false;}
  });
  return { toolbar,empty,editButtons,manualTask,onlyManual,hasViews };
})();
