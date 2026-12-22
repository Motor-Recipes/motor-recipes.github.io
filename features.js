import {recipes} from './catalog.js';
import {pooling,backends,defaultBackend} from './pool.js';
import {scheduling,scaling} from './scheduling.js';
import {recovery,security,scalePrefill} from './reliability.js';

export const deploymentModes = ['PD 分离','PD 混部'];
// EPD and other specialized recipes still run separate Prefill and Decode instances.
export const deploymentMode = r => r.h[0] ? 'PD 混部' : 'PD 分离';
export function baseRecipe({r,platform},mode) {
  return recipes.find(candidate=>candidate.model===r.model && candidate.hw===r.hw &&
    candidate.engine===r.engine && candidate.feature===mode && (platform!=='Docker'||candidate.ready));
}

const topology = [
  {id:'pd',title:'PD 分离',desc:'分开部署 Prefill 与 Decode，独立配置两类实例的资源和并行策略。',doc:'inference_scheduling/pd_disaggregation.md',
    defaultOn:({r})=>deploymentMode(r)==='PD 分离'},
  {id:'epd',title:'EPD 分离',desc:'在 PD 基础上增加独立的 Encode 实例。切换到 Ascend 950 的多模态模板，另配 Encoder 镜像。',doc:'inference_scheduling/EPD_disaggregation.md',
    defaultOn:({r})=>!!r.e[0]},
];
const labels = {
  pd:'PD disaggregation',epd:'EPD disaggregation',pool:'KV cache pooling',migration:'KV migration',
  bucket:'Dynamic bucketing',plugin:'Scheduler plugin',affinity:'KV cache affinity',render:'Render & tokenize',
  agent:'Agent hint',tokens:'Adaptive max_tokens',auto:'Autoscaling',manual:'Manual scaling',
  snapshot:'Container snapshot',d2d:'D2D weight loading',request:'Request rescheduling',reschedule:'Instance rescheduling',
  relaunch:'Engine restart',fast:'Fast recovery',scale:'ScaleP2D',dp:'DP scale-in',standby:'Active–standby',
  health:'Health checks',limit:'Rate limiting',precision:'Precision check',trace:'Tracing',pmcc:'PMCC obfuscation',
};
export const groups = [
  ['Inference & scheduling','network',[...topology,...pooling,...scheduling]],
  ['Scaling & deployment','server',scaling],
  ['Fault tolerance & recovery','reset',recovery],
  ['Diagnostics & security','shield',security],
];
export const features = groups.flatMap(([, ,items])=>items);
export const caches = backends.map(b=>({...b,label:b.id==='yuanrong'?'Yuanrong':b.title}));
for(const item of features) item.label = labels[item.id];
export const itemById = id => features.find(item=>item.id===id);
const sg = new Set(['pd','plugin','affinity','auto','manual','reschedule','relaunch','standby','health','limit']);
const kubernetes = new Set(['migration','auto','manual','snapshot','reschedule','fast','scale','dp']);
export function target(item,ctx) {
  if(item.id==='pd') return baseRecipe(ctx,'PD 分离');
  return recipes.filter(r=>r.model===ctx.r.model && item.defaultOn({r})).sort((a,b)=>
    Number(b.hw===ctx.r.hw)-Number(a.hw===ctx.r.hw) || Number(b.engine===ctx.r.engine)-Number(a.engine===ctx.r.engine))[0];
}
export function reason(item,ctx) {
  const {r,platform,on} = ctx;
  const id=item.id;
  if(topology.includes(item)){
    if(on.has(id)) return '该拓扑由当前模板决定。可在配置区选择其他模板。';
    return target(item,ctx)?'':'当前配置没有对应拓扑的模板。';
  }
  if(item.defaultOn?.(ctx)) return item.disabled?.(ctx)||'该特性由当前部署模板默认启用。';
  if(r.engine==='SGLang'&&!sg.has(id)) return '本版本仅支持 vLLM 引擎。';
  if(platform==='Docker'&&kubernetes.has(id)) return '本特性需要 Kubernetes 部署。';
  if(['pool','dp','fast','d2d'].includes(id)&&on.has('snapshot')) return '请先关闭容器快照。';
  if(id==='snapshot'&&on.has('fast')) return '请先关闭快速恢复。';
  if((id==='d2d'&&on.has('dp'))||(id==='dp'&&on.has('d2d'))) return 'DP 域缩容与 D2D 权重加载需要不同的模型加载器。';
  return item.disabled?.(ctx)||'';
}
export function context(r,platform,query='') {
  const options=new URLSearchParams(query);
  const ctx={r,platform,on:new Set(),backend:defaultBackend(r)};
  for(const item of features) if(item.defaultOn?.(ctx)) ctx.on.add(item.id);
  const backend=caches.find(b=>b.id===options.get('backend'));
  if(backend && !backend.disabled(ctx)) ctx.backend=backend.id;
  const ids=(options.get('features')||'').split(',');
  for(const item of features) {
    if(!topology.includes(item)&&ids.includes(item.id)&&!reason(item,ctx)){
      ctx.on.add(item.id);
      if(item.id==='pmcc') ctx.on.add('render');
    }
  }
  return ctx;
}
export function toggle(ctx,id) {
  const item=itemById(id);
  if(!item || reason(item,ctx)) return ctx;
  if(topology.includes(item)){
    const r=target(item,ctx);
    return context(r,r.ready?ctx.platform:'Kubernetes');
  }
  if(ctx.on.has(id)) {
    ctx.on.delete(id);
    if(id==='pool') {ctx.on.delete('migration');ctx.backend=defaultBackend(ctx.r);}
    if(id==='render') ctx.on.delete('pmcc');
  } else {
    ctx.on.add(id);
    if(id==='pmcc'||(id==='affinity'&&ctx.r.engine==='vLLM')) ctx.on.add('render');
  }
  return ctx;
}
export function setBackend(ctx,id) {
  const cache=caches.find(b=>b.id===id);
  if(!cache||!ctx.on.has('pool')||cache.disabled(ctx)) return;
  ctx.backend=id;
  if(id!=='memcache') ctx.on.delete('migration');
}
export function queryFor(ctx) {
  const ids=features.filter(i=>ctx.on.has(i.id)&&!i.defaultOn?.(ctx)).map(i=>i.id);
  const query=ids.length?['features='+ids.join(',')]:[];
  if(ctx.on.has('pool')&&ctx.backend!==defaultBackend(ctx.r)) query.push('backend='+ctx.backend);
  return query.length?'?'+query.join('&'):'';
}
export function effective({r,on,backend}) {
  const kv=on.has('pool');
  const p=on.has('scale')?[scalePrefill(r),...r.p.slice(1)]:r.p;
  return {...r,p,kv,backend:kv?(backend==='ucm'?'mooncake':backend):null};
}
export function effects(ctx) {
  return features.filter(i=>ctx.on.has(i.id)).map(i=>({...i,...i.apply?.(ctx)}));
}
