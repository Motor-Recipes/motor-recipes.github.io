import {recipes,commit} from './catalog.js';
import {capacity,docs,script,source,steps,upstream} from './commands.js';
import {icon,logo} from './ui-icons.js';

const $ = id => document.getElementById(id);
const escape = text => text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const unique = (items,key) => [...new Set(items.map(r => r[key]))];
const fields = [
  ['hw','昇腾硬件',['A2','A3','950']],
  ['provider','模型厂商'],
  ['model','模型名称'],
  ['engine','推理引擎',['vLLM','SGLang']],
  ['feature','部署特性'],
  ['platform','部署方式',['Kubernetes','Docker']],
];
const defaults = recipes.find(r => r.path==='vllm/models/deepseek_v4.1_flash/A3');
let current = defaults, platform = 'Kubernetes', params = {}, plan, selected = -1, raw, timer;
const permalink = (recipe,mode='Kubernetes') => '#'+(mode==='Docker'?'docker/':'k8s/')+recipe.path;
const status = r => r.ready
  ? `<span class="badge" title="Motor 部署文档中标为已完成">${icon('checked')}已适配</span>`
  : `<span class="badge sample" title="来自 model_configs，未列入已完成表">${icon('info')}仓库示例</span>`;
const link = (text,href) => `<a href="${href}" target="_blank" rel="noopener">${text}${icon('external')}</a>`;

document.querySelectorAll('[data-i]').forEach(el => el.outerHTML = icon(el.dataset.i));
$('version').innerHTML = `配置来源 ${link('MindIE Motor · '+commit.slice(0,8),upstream+'/commit/'+commit)}`;
function toast(text) {
  clearTimeout(timer);
  $('toast').textContent = text;
  $('toast').hidden = false;
  timer = setTimeout(() => $('toast').hidden = true,2500);
}

function theme(dark) {
  document.documentElement.classList.toggle('dark',dark);
  $('theme').innerHTML = icon(dark?'sun':'moon');
  $('theme').title = dark?'切换浅色模式':'切换深色模式';
  $('theme').setAttribute('aria-label',$('theme').title);
}
try { theme(localStorage.getItem('motor-ui')==='dark'); } catch { theme(false); }
$('theme').onclick = () => {
  const dark = !document.documentElement.classList.contains('dark');
  theme(dark);
  try { localStorage.setItem('motor-ui',dark?'dark':'light'); } catch {}
};

function selectRecipe(key,value) {
  const wanted = {...current,platform,[key]:value};
  let remaining = recipes;
  let controls = '';
  for (const [field,label,choices] of fields) {
    const available = field==='platform' ? (remaining[0].ready?['Kubernetes','Docker']:['Kubernetes']) : unique(remaining,field);
    const chosen = available.includes(wanted[field])?wanted[field]:available[0];
    if (field==='platform') platform = chosen;
    else remaining = remaining.filter(r => r[field]===chosen);

    const id = 'input-'+field;
    let control;
    if (choices) {
      control = `<div class="segment" role="group" aria-labelledby="${id}">` + choices.map(choice => {
        const active = choice===chosen;
        const off = available.includes(choice)?'':'disabled title="当前组合暂无此配置"';
        return `<button type="button" data-field="${field}" value="${choice}" aria-pressed="${active}" ${off}>${field==='hw'&&active?icon('check'):''}${choice}</button>`;
      }).join('')+'</div>';
    } else {
      control = `<div class="select">${field==='provider'?logo(chosen):''}<select data-field="${field}" aria-labelledby="${id}">${available.map(item=>`<option ${chosen===item?'selected':''}>${item}</option>`).join('')}</select>${icon('down')}</div>`;
    }
    controls += `<div class="field"><span id="${id}">${label}</span>${control}</div>`;
  }
  if (current !== remaining[0]) params = {};
  current = remaining[0];
  $('fields').innerHTML = controls;
  if (key) {
    const control = $('fields').querySelector(`select[data-field="${key}"],button[data-field="${key}"][aria-pressed=true]`);
    control?.focus({preventScroll:true});
    history.replaceState(null,'',permalink(current,platform));
  }
  render();
}
$('fields').onchange = event => selectRecipe(event.target.dataset.field,event.target.value);
$('fields').onclick = event => {
  const button = event.target.closest('button');
  if (button && !button.disabled && button.getAttribute('aria-pressed')==='false') selectRecipe(button.dataset.field,button.value);
};
$('reset').onclick = () => {
  current=defaults; platform='Kubernetes'; params={};
  history.replaceState(null,'',location.pathname);
  selectRecipe(); toast('已恢复默认配方');
};

function render() {
  const r = current;
  const {npu,layout,detail} = capacity(r);
  const docker = platform==='Docker';
  plan = steps(r,platform,params);
  $('paramLabel').textContent = Object.values(params).some(Boolean)?'已设置环境参数':'环境参数';
  $('name').innerHTML = `${logo(r.provider)}<h2>${r.model}</h2>${status(r)}`;
  $('source').href = source(r);
  $('meta').innerHTML = [
    ['chip','Ascend '+r.hw],['server',npu+' NPU'],['network',layout],
    ['layers',r.engine],['box',platform],
  ].map(([symbol,text])=>`<span title="${detail}">${icon(symbol)}${text}</span>`).join('');
  $('hint').textContent = docker?'按主机分步执行，保持已启动的终端运行。':'在同一 Bash 终端执行，按提示填写环境参数。';
  $('guideLink').href = docs+'/deployment/'+(docker?'README.md#docker-pd-disaggregation':'k8s/README.md');
  $('tutorial').innerHTML = plan.map((step,i) => `<li>
    <div><h3>${step.title}</h3><button type="button" data-step="${i}">${icon('terminal')}查看命令</button></div>
    <p>${step.body}</p></li>`).join('');
  const refs = [
    link('环境准备',docs+'/environment_preparation.md'),
    link('获取镜像','https://www.hiascend.com/developer/ascendhub'),
    link('配置参数',docs+'/configuration/config_reference.md'),
    link('安全预检',docs+'/deployment/k8s/README.md#deployment-security-precheck'),
    link('故障排查',docs+'/deployment/troubleshooting_guide.md'),
  ];
  if (r.e[0]) refs.unshift(link('EPD 部署说明',source(r).split('/epd_')[0].replace('/tree/','/blob/')+'/README.md'));
  $('references').innerHTML = refs.join('');
  $('tabs').innerHTML = docker ?
    `<select aria-label="选择主机与部署步骤"><option value="-1">全部命令</option>${plan.map((step,i)=>`<option value="${i}">${i+1}. ${step.title}</option>`).join('')}</select>` :
    ['全部命令',...plan.map(step=>step.group)].map((label,i)=>`<button type="button" data-tab="${i-1}">${label}</button>`).join('');
  display(-1);
}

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
  $('copy').innerHTML = icon('copy')+(all?'复制全部':'复制命令');
  $('download').innerHTML = icon('download')+(platform==='Docker'?'下载完整清单':'下载完整脚本');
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
  display(Number(button.dataset.step));
  $('terminal').scrollIntoView({block:'start'});
  $('tabs').querySelector('button[aria-pressed=true],select')?.scrollIntoView({block:'nearest',inline:'nearest'});
};
function expand(on) {
  $('terminal').classList.toggle('expanded',on);
  $('expand').innerHTML = icon(on?'shrink':'expand');
  $('expand').title = on?'收起命令':'展开命令';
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
    if (!ok) { toast('浏览器限制复制，请手动选择文本'); return; }
  }
  toast(success);
}
$('copy').onclick = () => copy(raw,selected===-1?'已复制全部部署命令':'已复制当前步骤');
$('share').onclick = () => copy(new URL(permalink(current,platform),location.href).href,'已复制配方链接，不含环境参数');
$('download').onclick = () => {
  const list=platform==='Docker';
  const content=(list?'':'#!/usr/bin/env bash\n')+script(plan)+'\n';
  const url=URL.createObjectURL(new Blob([content],{type:'text/plain;charset=utf-8'}));
  const a=document.createElement('a');
  a.href=url;
  a.download=`${current.model}-${current.hw}-${current.engine}-${current.feature}-${platform}.${list?'txt':'sh'}`;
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
  $('params').close(); render(); toast('已更新当前配方的命令');
};

$('filterFeature').append(...unique(recipes,'feature').map(item=>new Option(item,item)));
function library() {
  const query=$('query').value.toLowerCase().trim().split(/\s+/);
  const hw=$('filterHw').value, state=$('filterStatus').value, feature=$('filterFeature').value;
  const results=recipes.filter(r=>{
    const value=[r.provider,r.model,r.hw,r.feature,r.engine,r.backend,r.path].join(' ').toLowerCase();
    return (!hw || hw===r.hw) && (!feature || feature===r.feature)
      && (!state || (state==='ready')===r.ready) && query.every(term=>value.includes(term));
  });
  $('count').textContent = results.length+' / '+recipes.length;
  $('cards').innerHTML=results.map(r=>`<a class="card" href="${permalink(r)}">
    <div>${logo(r.provider)}<b>${r.model}</b></div>
    <p>Ascend ${r.hw} · ${r.engine} · ${capacity(r).npu} NPU</p>
    <div>${status(r)}${r.feature}${icon('right')}</div></a>`).join('') || '<p>没有匹配的配方，请更换搜索词或筛选条件。</p>';
}
$('searchbar').oninput = library;
function route() {
  const hash = location.hash;
  const browsing = hash==='#library';
  $('builder').hidden = browsing;
  $('collection').hidden = !browsing;
  $('library').setAttribute('aria-current',browsing?'page':'false');
  $('generator').setAttribute('aria-current',browsing?'false':'page');
  $('generator').href=permalink(current,platform);
  if (browsing) library();
  else {
    const match = recipes.find(r=>permalink(r)===hash || (r.ready && permalink(r,'Docker')===hash));
    if (match!==current) params={};
    current=match||defaults;
    platform=match&&hash.startsWith('#docker/')?'Docker':'Kubernetes';
    selectRecipe();
  }
  window.scrollTo(0,0);
}
$('generator').onclick = e => { if(location.hash!=='#library') {e.preventDefault();window.scrollTo(0,0);} };
window.addEventListener('hashchange',route);
route();
