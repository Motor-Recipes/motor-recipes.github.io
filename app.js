import {recipes,commit} from './catalog.js';
import {icon,logo} from './ui-icons.js?v=2';
import {loadVerifiedIndex,matchVerifiedEntry,verifiedStatusBadge,renderVerifiedSection,openVerificationDrawer} from './verification.js?v=1';

const upstream = 'https://gitcode.com/Ascend/MindIE-Motor';
const FEATURE_COUNT_FALLBACK = 27;
const npuCount = r => ['e','p','d','h'].reduce((sum,k)=>sum+r[k][0]*r[k][1]*r[k][2],0);

let builderModsPromise;
let capacity,docs,script,source,steps;
let groups,features,caches,context,reason,target,toggle,queryFor,setBackend,effective,effects,itemById,deploymentModes,deploymentMode,baseRecipe;
let recovery;
let verifiedIndex = null;

async function ensureBuilderMods() {
  if (!builderModsPromise) {
    builderModsPromise = Promise.all([
      import('./commands.js?v=4'),
      import('./features.js?v=3'),
      import('./reliability.js'),
    ]).then(([cmd, feat, rel]) => {
      ({capacity,docs,script,source,steps} = cmd);
      ({groups,features,caches,context,reason,target,toggle,queryFor,setBackend,effective,effects,itemById,
        deploymentModes,deploymentMode,baseRecipe} = feat);
      ({recovery} = rel);
      $('matrix').href = docs + '/features/supported_features.md';
    });
  }
  return builderModsPromise;
}

const $ = id => document.getElementById(id);
const escape = text => text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const unique = (items,key) => [...new Set(items.map(r => r[key]))];
let ctx;
const defaults = recipes.find(r => r.path==='vllm/models/deepseek_v4.1_flash/A3');
let current = defaults, platform = 'Kubernetes', params = {}, plan, selected = -1, raw, timer;
const permalink = (recipe,mode='Kubernetes') => '#'+(mode==='Docker'?'docker/':'k8s/')+recipe.path;
const status = r => {
  const matched = matchVerifiedEntry(verifiedIndex, r);
  if (matched) return verifiedStatusBadge(matched, icon);
  return r.ready
    ? `<span class="badge" title="Marked complete in Motor documentation">${icon('checked')}Supported</span>`
    : `<span class="badge sample" title="Example from model_configs">${icon('info')}Example</span>`;
};
const link = (text,href) => `<a href="${href}" target="_blank" rel="noopener">${text}${icon('external')}</a>`;

document.querySelectorAll('[data-i]').forEach(el => el.outerHTML = icon(el.dataset.i));
$('version').innerHTML = `Source ${link('MindIE Motor · '+commit.slice(0,8),upstream+'/commit/'+commit)}`;
function toast(text) {
  clearTimeout(timer);
  $('toast').textContent = text;
  $('toast').hidden = false;
  timer = setTimeout(() => $('toast').hidden = true,2500);
}

function theme(dark) {
  document.documentElement.classList.toggle('dark',dark);
  document.querySelector('meta[name=theme-color]').content=dark?'#111622':'#f8faff';
  $('theme').innerHTML = icon(dark?'sun':'moon');
  $('theme').title = dark?'Light mode':'Dark mode';
  $('theme').setAttribute('aria-label',$('theme').title);
}
try { theme(localStorage.getItem('motor-glass-v2')==='dark'); } catch { theme(false); }
$('theme').onclick = () => {
  const dark = !document.documentElement.classList.contains('dark');
  theme(dark);
  try { localStorage.setItem('motor-glass-v2',dark?'dark':'light'); } catch {}
};

const providerName = name => ({'通义千问':'Qwen','智谱 AI':'Zhipu AI'})[name]||name;
const template = name => ({'PD 分离':'PD disaggregation','PD 混部':'PD hybrid','长上下文':'Long context','单容器':'Single container','UCM 多级缓存':'UCM tiered cache'})[name]||name;
const providers = ['DeepSeek','智谱 AI','通义千问','MiniMax'];
const href = state => permalink(state.r,state.platform)+queryFor(state);
const plural = (n,what) => n+' '+what+(n===1?'':'s');
const filter = (r,q) => q.trim().toLowerCase().split(/\s+/).every(term=>
  [r.model,r.provider,providerName(r.provider),template(r.feature),r.feature,'Ascend '+r.hw,r.engine,r.backend,r.path].join(' ').toLowerCase().includes(term));
const best = (list,ref=defaults) => {
  const rank = r => 8*(r.hw===ref.hw)+4*(r.engine===ref.engine)+2*(r.feature===ref.feature)+Number(r.ready);
  return [...list].sort((a,b)=>rank(b)-rank(a))[0];
};
const docUrl=(i,r=current)=>docs+'/features/'+(r?.hw==='950'&&i.doc950?i.doc950:i.doc);
$('stats').innerHTML=[
  ['box',unique(recipes,'model').length,'models'],
  ['file',recipes.length,'recipes','#library'],
  ['layers',FEATURE_COUNT_FALLBACK,'features','#features'],
].map(([symbol,n,label,url])=>{
  const content=`${icon(symbol)}<b>${n}</b> ${label}`;
  return url?`<a href="${url}">${content}</a>`:`<button type="button" id="browse">${content}</button>`;
}).join('');
$('browse').onclick=()=>$('find').focus();

function renderVerifiedBlocks() {
  const html = renderVerifiedSection(verifiedIndex, icon, logo);
  $('verified').innerHTML = html;
  $('verified').hidden = !html;
  $('verifiedCatalog').innerHTML = html;
  $('verifiedCatalog').hidden = !html;
}

loadVerifiedIndex().then((idx) => {
  verifiedIndex = idx;
  if (!idx) return;
  renderVerifiedBlocks();
  if (!$('collection').hidden) library();
  if (!$('builder').hidden && ctx) render();
});

const highlights = [
  {id:'affinity',name:'KV affinity scheduling',tag:'Route by prefix cache hits',
    intro:'KV 亲和调度结合前缀缓存命中情况和实例负载，优先将请求分配给能复用已有缓存的 Prefill 或混部实例，减少重复计算。'},
  {id:'ras',name:'RAS & recovery',tag:'Detect faults and recover',
    intro:'RAS 涵盖可靠性、可用性和可维护性。通过健康探测发现异常，按故障范围选择请求重调度、实例重调度或引擎恢复。可用能力取决于硬件、引擎和部署方式。'},
  {id:'pool',name:'KV cache pooling',tag:'Share KV across instances',
    intro:'KV 缓存池化让多个实例复用已有的前缀缓存，减少重复预填充。选择兼容的 vLLM 配方后，可在部署配置中选择缓存后端并查看对应教程。'},
  {id:'auto',name:'Autoscaling',tag:'Scale replicas with demand',
    intro:'自动扩缩容根据各角色的负载调整副本数，适用于 Kubernetes 上的 InferServiceSet 和 RBG。同一角色只能选择自动或手动扩缩容中的一种。'}
];
const artwork = id => `<img src="./artworks/${id}.svg" width="72" height="72" alt="">`;
$('highlights').innerHTML=highlights.map(({id,name,tag})=>`
  <a href="#features/${id}">${artwork(id)}<span><b>${name}</b><small>${tag}</small></span>${icon('right')}</a>
`).join('');

function landing(){
  const list=recipes.filter(r=>filter(r,$('find').value)&&(!$('hardware').value||r.hw===$('hardware').value)
    &&(!$('engine').value||r.engine===$('engine').value));
  $('matches').textContent=list.length===recipes.length?'':plural(list.length,'recipe');
  $('vendors').innerHTML=providers.map(provider=>{
    const rows=list.filter(r=>r.provider===provider);
    if(!rows.length) return '';
    const models=unique(rows,'model');
    const open=permalink(best(rows.filter(r=>r.model===models[0])));
    return `<article class="vendor" data-brand="${providerName(provider)}">
      <a class="vendorHead" href="${open}">${logo(provider)}<h3>${providerName(provider)}</h3>
        <span>${plural(rows.length,'recipe')}</span>${icon('arrow')}</a>
      <div class="modelRows">${models.map(model=>{
        const items=rows.filter(r=>r.model===model);
        return `<a href="${permalink(best(items))}"><b>${model}</b>
          <span>${unique(items,'hw').sort((a,b)=>['A2','A3','950'].indexOf(a)-['A2','A3','950'].indexOf(b)).map(h=>`<i>${h}</i>`).join('')}</span>
          <small>${items.length}</small>${icon('right')}</a>`;
      }).join('')}</div>
      <div class="vendorFoot">${plural(models.length,'model')}<span>${unique(rows,'engine').join(' · ')}</span></div>
    </article>`;
  }).join('')||'<div class="empty">No matching models. <button id="clear">Clear filters</button></div>';
}
$('filter').oninput=landing;
$('vendors').onclick=e=>{
  if(e.target.id==='clear'){for(const id of ['find','hardware','engine']) $(id).value=''; landing();}
};
function modelList(search=''){
  return providers.map(provider=>{
    const rows=recipes.filter(r=>r.provider===provider&&filter(r,search));
    if(!rows.length) return '';
    return `<h3>${logo(provider)}${providerName(provider)}</h3>`+unique(rows,'model').map(model=>{
      const list=rows.filter(r=>r.model===model);
      const chosen=model===current.model;
      const dest=chosen?current:best(list,current);
      return `<a href="${chosen?href(ctx):permalink(dest,dest.ready?platform:'Kubernetes')}" ${chosen?'aria-current="page"':''}>
        <span>${model}</span><small>${list.length}</small></a>`;
    }).join('');
  }).join('')||'<p>No matches</p>';
}
$('modelSearch').oninput=()=> $('models').innerHTML=modelList($('modelSearch').value);
$('switchModel').onclick=()=>{
  $('more').classList.remove('vDrawer');
  $('detail').innerHTML=`<h2>Choose a model</h2><div class="modelList">${modelList()}</div>`;
  $('more').showModal();
};
function selectBase(next,mode,field) {
  const old=ctx;
  const adjusted=mode==='Docker'&&!next.ready;
  platform=adjusted?'Kubernetes':mode;
  if(next.model!==current.model) params={};
  current=next;
  ctx=context(current,platform,queryFor(old));
  const lost=features.filter(i=>old.on.has(i.id)&&!ctx.on.has(i.id)&&!i.defaultOn?.(old));
  const messages=[];
  if(field) {
    const switched=[['hw','Ascend '+next.hw],['engine',next.engine],['feature',template(next.feature)]]
      .filter(([key])=>key!==field&&old.r[key]!==next[key]).map(([,name])=>name);
    if(switched.length) messages.push('Matched template: '+switched.join(' · ')+'.');
  }
  if(adjusted) messages.push('Switched to Kubernetes.');
  if(old.on.has('pool')&&ctx.on.has('pool')&&ctx.backend!==old.backend)
    messages.push('Using '+caches.find(b=>b.id===ctx.backend).label+' for this template.');
  if(lost.length) messages.push('Removed incompatible features: '+lost.map(i=>i.label).join(', '));
  if(messages.length) toast(messages.join(' '));
  update();
  return messages.length;
}
function config(){
  const list=recipes.filter(r=>r.model===current.model);
  const mode=deploymentMode(current);
  const unavailable=deploymentModes.filter(key=>key!==mode&&!baseRecipe(ctx,key));
  const field=(id,title,choices,selected,disabled=[])=>`<div class="field">
    <h3>${title}</h3><div class="choices">${choices.map(key=>
      `<button data-id="${id}" data-value="${key}" aria-pressed="${selected===key}" ${disabled.includes(key)?'disabled title="No matching Motor template"':''}>
        ${id==='feature'?template(key):id==='hw'?'Ascend '+key:key}</button>`).join('')}</div></div>`;
  $('fields').innerHTML=field('hw','Hardware',['A2','A3','950'],current.hw,['A2','A3','950'].filter(key=>!list.some(r=>r.hw===key)))+
    field('engine','Inference engine',['vLLM','SGLang'],current.engine,['vLLM','SGLang'].filter(key=>!list.some(r=>r.engine===key)))+
    field('platform','Platform',['Kubernetes','Docker'],platform,current.ready?[]:['Docker'])+
    field('feature','Deployment template',deploymentModes,mode,unavailable);
}
$('fields').onclick=e=>{
  const b=e.target.closest('button');
  if(!b||b.getAttribute('aria-pressed')==='true') return;
  const {id,value}=b.dataset;
  if(id==='platform') return selectBase(current,value);
  const next=id==='feature'?baseRecipe(ctx,value):best(recipes.filter(r=>r.model===current.model&&r[id]===value),current);
  if(next) selectBase(next,platform,id);
};
$('meta').onclick=e=>{
  if(!e.target.closest('#clearVariant')) return;
  const base=baseRecipe(ctx,deploymentMode(current));
  if(base) selectBase(base,platform,'feature');
};
$('reset').onclick=()=>{
  params={};ctx=context(current,platform);
  update(); toast('Restored template defaults');
};

function featureLink(item,r,mode){
  const state=context(r,mode);
  if(item.id==='migration') {
    if(!state.on.has('pool')) toggle(state,'pool');
    setBackend(state,'memcache');
  }
  if(!state.on.has(item.id)){
    if(reason(item,state)||['pd','epd'].includes(item.id)) return '';
    toggle(state,item.id);
  }
  return href(state);
}
function compatible(item){
  return recipes.map(r=>[r,featureLink(item,r,'Kubernetes')]).filter(([,url])=>url);
}
async function details(id){
  await ensureBuilderMods();
  const item=itemById(id);
  const live=!$('builder').hidden;
  const active=live&&ctx.on.has(id);
  const note=live&&reason(item,ctx);
  const guide=active&&item.apply?.(ctx)?.guide;
  const saved=live&&id==='standby'&&platform==='Docker'?{...item,doc:'../deployment/docker/ha.md'}:item;
  const available=compatible(item);
  $('more').classList.remove('vDrawer');
  $('detail').innerHTML=`<h2>${item.label}</h2><p>${item.title} · ${item.desc}</p>
    ${note?`<p class="reason">${note}</p>`:''}${guide?`<p>${guide}</p>`:''}
    ${link('Open tutorial',docUrl(saved))}
    <h3>Compatible templates · ${available.length}</h3>
    <div class="alternatives">${available.map(([r,url])=>`<a href="${url}"><b>${r.model}</b><span>Ascend ${r.hw} · ${r.engine} · ${template(r.feature)}</span>${icon('right')}</a>`).join('')}</div>`;
  $('more').showModal(); $('more').scrollTop=0;
}
function guideGroups(list){
  return list.map(([title,symbol,items])=>`<section class="panel">
    <h2>${icon(symbol)}${title} <small>${items.length}</small></h2>
    <div class="guides">${items.map(i=>`<article><b>${i.label}${i.id==='bucket'?' · POC':''}</b>
      <p lang="zh-CN">${i.title} · ${i.desc}</p><div><button data-info="${i.id}">Recipes ${icon('right')}</button>
        ${link('Tutorial',docUrl(i,defaults))}</div></article>`).join('')}</div></section>`).join('');
}
function recipeChoices(item){
  const matches=compatible(item);
  const models=unique(matches.map(([r])=>r),'model');
  return `<section class="panel">
    <h2>${icon('layers')}Compatible recipes <small>${matches.length}</small></h2>
    <div class="guides choicesByModel">${models.map(model=>{
      const rows=matches.filter(([r])=>r.model===model);
      return `<article><h3>${logo(rows[0][0].provider)}${model}</h3>
        ${rows.map(([r,url])=>`<a href="${url}"><span><b>Ascend ${r.hw} · ${r.engine}</b>
          <small>${template(r.feature)}${r.ready?'':' · Example'}</small></span>${icon('right')}</a>`).join('')}
      </article>`;
    }).join('')}</div></section>`;
}
function featureIndex(focus){
  $('guideIntro').hidden=!!focus;
  if(!focus){
    $('featureIndex').innerHTML=guideGroups(groups);
    return;
  }
  const {id,name,intro}=focus;
  const item=itemById(id);
  const ras=id==='ras';
  $('featureIndex').innerHTML=`
    <a class="back" href="#features">${icon('back')}All features</a>
    <div class="featureIntro">
      ${artwork(id)}
      <h1>${name}</h1><p lang="zh-CN">${intro}</p>
      ${ras?link('Support matrix',$('matrix').href):link('Open tutorial',docUrl(item,defaults))}
    </div>
    ${ras?guideGroups(groups.filter(([, ,items])=>items===recovery)):recipeChoices(item)}`;
}
function tile(item){
  const checked=ctx.on.has(item.id), blocked=reason(item,ctx);
  const state=blocked?(checked?'Built in':'Unavailable'):checked?'Enabled':item.id==='bucket'?'POC':(['pd','epd'].includes(item.id)?'Switch template':'');
  return `<div class="tile ${checked?'checked':''} ${blocked?'fixed':''}">
    <button class="toggle" data-toggle="${item.id}" aria-pressed="${checked}" aria-disabled="${!!blocked}" title="${item.label}${state?' · '+state:''}">
      <i>${blocked?icon('lock'):checked?icon('check'):''}</i><span>${item.label}${item.id==='bucket'?'<sup>POC</sup>':''}</span></button>
    <button data-info="${item.id}" aria-label="${item.label} details" title="View requirements and tutorial">${icon('info')}</button></div>`;
}
function backendPanel(){
  if(!ctx.on.has('pool')) return '';
  return `<div class="backend"><h3>KV cache backend</h3><div class="tiles">
    ${caches.map(b=>{
      const blocked=b.disabled(ctx);
      return `<div><button data-backend="${b.id}" aria-pressed="${ctx.backend===b.id}" aria-disabled="${!!blocked}">
        ${ctx.backend===b.id?icon('checked'):blocked?icon('lock'):icon('box')}${b.label}</button>
        ${link('Tutorial',docUrl(b))}</div>`;
    }).join('')}</div><p lang="zh-CN">${caches.find(b=>b.id===ctx.backend).desc}。${caches.filter(b=>b.disabled(ctx)).map(b=>b.label+' · '+b.disabled(ctx)+'。').join('')}</p></div>`;
}
function grid() {
  $('num').textContent=ctx.on.size;
  $('featureGrid').innerHTML=groups.map(([title,symbol,items],i)=>`<section class="group">
    <h3>${icon(symbol)}${title}<small>${items.filter(i=>ctx.on.has(i.id)).length} / ${items.length}</small></h3>
    <div class="tiles">${items.map(tile).join('')}</div>${i===0?backendPanel():''}</section>`).join('');
  $('changes').innerHTML=`<span>${icon('lock')} Template default or unavailable. Select the info icon for details.</span>
    <button data-go="result">View commands ${icon('arrow')}</button>`;
}
document.addEventListener('click',e=>{
  const a=e.target.closest('a');
  if(a&&$('more').contains(a)&&!a.target) $('more').close();
  const b=e.target.closest('button');
  if(!b) return;
  const {info,go,backend,toggle:id,verifyId}=b.dataset;
  if(verifyId) return openVerificationDrawer(verifyId, verifiedIndex, $('more'), $('detail'), icon);
  if(info) return details(info);
  if(go) return $(go).scrollIntoView({block:'start'});
  if(backend){
    if(b.getAttribute('aria-disabled')==='true') return;
    const migrating=ctx.on.has('migration');
    setBackend(ctx,backend);
    if(migrating&&!ctx.on.has('migration')) toast('KV migration turned off. It requires MemCache.');
    update(); $('featureGrid').querySelector(`[data-backend="${backend}"]`).focus({preventScroll:true});
  }
  if(id){
    if(reason(itemById(id),ctx)) return details(id);
    if(['pd','epd'].includes(id)){
      const r=target(itemById(id),ctx);
      const changed=selectBase(r,platform);
      $('config').scrollIntoView();
      if(!changed) toast('Switched to '+template(r.feature)+' · Ascend '+r.hw+' · '+platform);
      return;
    }
    const previous=new Set(ctx.on);
    toggle(ctx,id);
    update();
    const linked=features.filter(i=>i.id!==id&&previous.has(i.id)!==ctx.on.has(i.id));
    if(linked.length) toast(linked.map(i=>i.label+(ctx.on.has(i.id)?' enabled':' disabled')).join(' · '));
    if(id==='pool'&&ctx.on.has(id)) $('featureGrid').querySelector('.backend').scrollIntoView({block:'nearest'});
    $('featureGrid').querySelector(`[data-toggle="${id}"]`).focus({preventScroll:true});
  }
});
function update(){
  history.replaceState(null,'',href(ctx));
  render();
}
function render(){
  const r=current, state=effective(ctx), mods=effects(ctx);
  const {npu,layout}=capacity(state);
  const docker=platform==='Docker';
  const custom=!!queryFor(ctx);
  plan=steps(r,platform,params,ctx);
  $('models').innerHTML=modelList($('modelSearch').value);
  config();
  grid();
  $('paramLabel').textContent=Object.values(params).some(Boolean)?'Environment set':'Environment';
  $('name').innerHTML=`${logo(r.provider)}<h2>${r.model}</h2>${custom?'<span class="badge sample">Custom</span>':status(r)}`;
  const spec=document.createElement('small');
  spec.textContent=['Ascend '+r.hw,r.engine,platform,plural(npu,'NPU')].join('  ·  ');
  $('name').append(spec);
  $('source').href=source(r);
  const matchedVer = matchVerifiedEntry(verifiedIndex, r);
  $('meta').innerHTML=[
    ['chip',plural(npu,'NPU')],['network',layout],['layers',r.weights],
    ['file',r.context?Number(r.context).toLocaleString('en-US')+' tokens':null],
    matchedVer ? ['checked', matchedVer.valid_for_pairing] : null,
  ].filter(Boolean).filter(([,t])=>t).map(([symbol,t])=>`<span>${icon(symbol)}${t}</span>`).join('');
  if(matchedVer){
    $('meta').insertAdjacentHTML('beforeend',`<button type="button" class="vInspect" data-verify-id="${escape(matchedVer.id)}">Verification evidence ${icon('right')}</button>`);
  }
  if(r.feature!==deploymentMode(r)){
    const label=template(r.feature);
    $('meta').insertAdjacentHTML('beforeend',`<button type="button" id="clearVariant" title="Use standard recipe" aria-label="Remove ${label} and use standard recipe">${label}${icon('close')}</button>`);
  }
  $('summary').textContent=[r.model,'Ascend '+r.hw,r.engine,platform,template(r.feature),plural(npu,'NPU'),plural(ctx.on.size,'feature')].join('  ·  ');
  $('featureNotes').innerHTML=`<h3>Feature setup</h3>${custom?'<p>当前组合在原始模板上修改了特性，请在目标环境中预演并验证兼容性。</p>':''}`+
    mods.map(i=>`<div><b>${i.title}</b> ${link('Tutorial',docUrl(i))}<p>${i.guide||i.desc}</p></div>`).join('');
  $('hint').textContent = docker?'Run steps 1–3 in one Bash session on Host 1. Use separate terminals for each role.':'Run all commands or copy each step in order in the same Bash session.';
  $('guideLink').href = docs+'/deployment/'+(docker?'README.md#docker-pd-disaggregation':'k8s/README.md');
  $('tutorial').innerHTML = plan.map((step,i) => `<li>
    <div><h3>${step.title}</h3>${!step.optional?`<button type="button" data-step="${i}">${icon('terminal')}Commands</button>`:''}</div>
    <p>${step.body}</p>
    ${step.optional?`<details><summary>Optional commands</summary>
      <button type="button" data-copy="${i}">${icon('copy')}Copy</button>
      <pre tabindex="0"><code>${escape(step.code)}</code></pre></details>`:''}</li>`).join('');
  const refs = [
    link('Prerequisites',docs+'/environment_preparation.md'),
    link('Images','https://www.hiascend.com/developer/ascendhub'),
    link('Configuration',docs+'/configuration/config_reference.md'),
    link('Security checks',docs+'/deployment/k8s/README.md#deployment-security-precheck'),
    link('Troubleshooting',docs+'/deployment/troubleshooting_guide.md'),
  ];
  if (r.e[0]) refs.unshift(link('EPD guide',source(r).split('/epd_')[0].replace('/tree/','/blob/')+'/README.md'));
  $('references').innerHTML = refs.join('');
  const required=plan.filter(step=>!step.optional);
  $('tabs').innerHTML = docker ?
    `<select aria-label="Host and step"><option value="-1">All commands</option>${required.map((step,i)=>`<option value="${i}">${i+1}. ${step.group||hostLabel(step.title)}</option>`).join('')}</select>` :
    ['All commands',...required.map(step=>step.group)].map((label,i)=>`<button type="button" data-tab="${i-1}">${label}</button>`).join('');
  display(-1);
  markSection();
}

const jumps=[...$('jump').querySelectorAll('button[data-go]')];
let activeSection;
function markSection(){
  if($('builder').hidden) return;
  const edge=$('sticky').getBoundingClientRect().bottom+52;
  const active=['guide','result','options'].find(id=>$(id).getBoundingClientRect().top<=edge)||'config';
  if(active===activeSection) return;
  activeSection=active;
  for(const button of jumps){
    if(button.dataset.go===active) button.setAttribute('aria-current','location');
    else button.removeAttribute('aria-current');
  }
}
window.addEventListener('scroll',markSection,{passive:true});
window.addEventListener('resize',markSection);

function highlight(line) {
  if (line.startsWith('#')) return `<span class="comment">${escape(line)}</span>`;
  const regex = /("[^"]*"|'[^']*'|https?:\/\/\S+|--?[a-z][-\w]*|\b(?:python3|git|kubectl|mkdir|cd|cp|set|docker|source|export|curl|echo|vi|read|import|from|if|else|then|fi|for|in|return|continue|raise)\b|\b[A-Z_]{2,}\b|\$[A-Z_]+)/g;
  return line.split(regex).map((part,i)=>{
    if (i%2===0) return escape(part);
    const style = /^['"]/.test(part)?'string':/^http|^-/.test(part)?'option':/^[A-Z$]/.test(part)?'var':'cmd';
    return `<span class="${style}">${escape(part)}</span>`;
  }).join('');
}
function display(index) {
  selected = index;
  const all=index===-1;
  $('tabs').querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',Number(b.dataset.tab)===index));
  const selector = $('tabs').querySelector('select');
  if (selector) selector.value=String(index);
  const multiple = platform==='Docker' && all;
  $('notice').hidden = !multiple;
  $('copy').hidden = multiple;
  $('copy').innerHTML = icon('copy')+(all?'Copy all':'Copy');
  $('download').innerHTML = icon('download')+(platform==='Docker'?'Download checklist':'Download script');
  raw = script(plan,index);
  $('code').firstElementChild.innerHTML = raw.split('\n').map((line,i)=>`<span class="line" data-line="${i+1}">${highlight(line)}</span>`).join('\n');
  $('code').scrollTop = $('code').scrollLeft = 0;
}
$('tabs').onclick = event => {
  const tab = event.target.closest('button');
  if(tab) display(Number(tab.dataset.tab));
};
$('tabs').onchange = event => display(Number(event.target.value));
$('tutorial').onclick = event => {
  const button = event.target.closest('button');
  if(!button) return;
  if(button.dataset.copy!==undefined) return copy(plan[button.dataset.copy].code,'Commands copied');
  display(Number(button.dataset.step));
  $('terminal').scrollIntoView({block:'start'});
  $('tabs').querySelector('button[aria-pressed=true],select')?.scrollIntoView({block:'nearest',inline:'nearest'});
};
function expand(on) {
  $('terminal').classList.toggle('expanded',on);
  $('expand').innerHTML = icon(on?'shrink':'expand');
  $('expand').title = on?'Collapse commands':'Expand commands';
  $('expand').setAttribute('aria-label',$('expand').title);
  document.body.classList.toggle('lock',on);
}
$('expand').onclick = () => expand(!$('terminal').classList.contains('expanded'));
document.addEventListener('keydown',e=>{ if(e.key==='Escape') expand(false); });
async function copy(text,success) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const input=document.createElement('textarea');
    input.value=text; document.body.append(input); input.select();
    const ok=document.execCommand('copy'); input.remove();
    if (!ok) { toast('Clipboard unavailable. Select the text to copy it.'); return; }
  }
  toast(success);
}
$('copy').onclick = () => copy(raw,selected===-1?'Commands copied':'Step copied');
$('share').onclick = () => copy(new URL(href(ctx),location.href).href,'Recipe link copied without environment values');
$('download').onclick = () => {
  const list=platform==='Docker';
  const content=(list?'':'#!/usr/bin/env bash\n')+script(plan)+'\n';
  const url=URL.createObjectURL(new Blob([content],{type:'text/plain;charset=utf-8'}));
  const a=document.createElement('a');
  a.href=url;
  a.download=`${current.model}-${current.hw}-${current.engine}-${template(current.feature)}-${platform}.${list?'txt':'sh'}`;
  a.click(); setTimeout(()=>URL.revokeObjectURL(url),1000);
};

$('edit').onclick = () => {
  $('encodeField').hidden = !current.e[0];
  for(const input of $('settings').querySelectorAll('input')) input.value=params[input.name]||'';
  $('params').showModal();
};
$('params').querySelector('.close').onclick = () => $('params').close();
$('settings').onsubmit = event => {
  event.preventDefault();
  params=Object.fromEntries(new FormData(event.target));
  $('params').close(); render(); toast('Commands updated');
};

$('filterFeature').append(...unique(recipes,'feature').map(item=>new Option(template(item),item)));
function library() {
  const query=$('query').value.toLowerCase().trim().split(/\s+/);
  const hw=$('filterHw').value, state=$('filterStatus').value, feature=$('filterFeature').value;
  const results=recipes.filter(r=>{
    const value=[r.provider,providerName(r.provider),r.model,r.hw,r.feature,template(r.feature),r.engine,r.backend,r.path].join(' ').toLowerCase();
    return (!hw || hw===r.hw) && (!feature || feature===r.feature)
      && (!state || (state==='ready')===r.ready) && query.every(term=>value.includes(term));
  });
  $('count').textContent = results.length+' / '+recipes.length;
  $('cards').innerHTML=results.map(r=>`<a class="card" href="${permalink(r)}">
    <div>${logo(r.provider)}<b>${r.model}</b></div>
    <p>Ascend ${r.hw} · ${r.engine} · ${npuCount(r)} NPU</p>
    <div>${status(r)}${template(r.feature)}${icon('right')}</div></a>`).join('') || '<p>No matches. Try a different term or filter.</p>';
}
$('searchbar').oninput = library;
function hostLabel(label) {
  return label.replace('服务器','Host').replace(' 至 ','–').replace('核对部署计划','Review plan')
    .replace('同步配置','Sync configuration').replace('启动管理面','Start controller')
    .replace('启动 KV 缓存池','Start KV store')
    .replace('（',' (').replace('）',')');
}
async function route() {
  expand(false);
  for(const d of document.querySelectorAll('dialog[open]')) d.close();
  const [fragment,q]=location.hash.slice(1).split('?');
  const [mode,...parts]=fragment.split('/');
  const r=recipes.find(i=>i.path===parts.join('/'));
  const page=r?'builder':mode==='library'?'collection':mode==='features'?'featurePage':'landing';
  const focus=page==='featurePage'&&highlights.find(h=>h.id===parts[0]);
  document.body.dataset.view=page;
  for(const key of ['builder','collection','featurePage','landing']) $(key).hidden=page!==key;
  for(const [key,id] of [['home','landing'],['library','collection'],['explore','featurePage']]) {
    if(page===id||(key==='home'&&r)) $(key).setAttribute('aria-current','page');
    else $(key).removeAttribute('aria-current');
  }
  if(r){
    await ensureBuilderMods();
    current=r; params={};
    platform=mode==='docker'&&r.ready?'Docker':'Kubernetes';
    ctx=context(r,platform,q);
    $('modelSearch').value='';
    render();
    $('models').querySelector('[aria-current]')?.scrollIntoView({block:'nearest'});
  } else if(page==='collection') {
    renderVerifiedBlocks();
    library();
  } else if(page==='featurePage') {
    await ensureBuilderMods();
    featureIndex(focus);
  } else {
    renderVerifiedBlocks();
    landing();
  }
  document.title=(r?r.model+' · ':page==='collection'?'All recipes · ':page==='featurePage'?(focus?.name||'Feature guide')+' · ':'')+'Motor Recipes';
  window.scrollTo(0,0);
}
document.addEventListener('keydown',e=>{
  if(e.key!=='/'||e.ctrlKey||e.metaKey||e.altKey||document.querySelector('dialog[open]')||e.target.matches('input,select,textarea')) return;
  const input=['find','modelSearch','query'].map($).find(el=>el.offsetWidth);
  if(input){e.preventDefault(); input.focus();}
});
window.addEventListener('hashchange',route);
route();
