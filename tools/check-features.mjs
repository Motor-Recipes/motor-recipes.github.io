// Node 22+ and Bash. Validate links and generated scripts without deploying.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {recipes} from '../catalog.js';
import {steps, script, capacity} from '../commands.js';
import {groups, features, caches, context, reason, toggle, queryFor, setBackend, effective} from '../features.js';

assert.deepEqual(groups.map(g=>g[2].length), [10,4,9,3]);
assert.equal(new Set(features.map(f=>f.id)).size, features.length);
const seen=new Set(), covered=new Set(), scripts=[];
function check(ctx) {
  const {r,platform,on,backend}=ctx;
  const query=queryFor(ctx);
  const key=[platform,r.path,query].join('/');
  const restored=context(r,platform,query);
  assert.deepEqual(restored.on,on,key);
  assert.equal(queryFor(restored),query,key);
  if(on.has('pool')) assert.equal(restored.backend,backend,key);
  if(on.has('migration')) assert(on.has('pool')&&backend==='memcache'&&platform==='Kubernetes',key);
  if(on.has('pmcc')) assert(on.has('render'),key);
  for (const pair of [['auto','manual'],['dp','d2d'],...['pool','d2d','dp','fast'].map(id=>['snapshot',id])]) {
    assert(!pair.every(id=>on.has(id)),key+' conflicts with '+pair);
  }
  if(seen.has(key)) return;
  seen.add(key);
  for(const id of on) covered.add(id);
  const plan=steps(r,platform,{},ctx);
  const raw=script(plan);
  assert(raw.includes(r.path),key);
  assert.doesNotMatch(raw,/\/chat\/completions|--update_instance_num/);
  for(const {code,optional} of plan) {
    if(!optional) continue;
    if(code.includes('$NS')) assert(code.includes('NS="'+r.ns+'"'),key);
    if(code.includes('$CFG')) assert(code.includes('CFG="$WORK/examples/recipe-config"')&&code.includes('.venv/bin/activate'),key);
    scripts.push(code);
  }
  assert.equal(raw,script(steps(r,platform,{},restored)),key);
  scripts.push(raw);
}
for(const r of recipes) {
  for(const platform of r.ready?['Kubernetes','Docker']:['Kubernetes']) {
    const base=()=>context(r,platform);
    check(base());
    for(const item of features) {
      assert(item.label && item.doc && item.desc,item.id);
      const ctx=base();
      const blocked=reason(item,ctx);
      const next=toggle(ctx,item.id);
      if(blocked) assert.deepEqual(next,base());
      else assert(next.on.has(item.id),item.id);
      check(next);
    }
    const ctx=toggle(base(),'pool');
    if(ctx.on.has('pool')) {
      for(const b of caches) {
        const prev=ctx.backend;
        setBackend(ctx,b.id);
        assert.equal(ctx.backend,b.disabled(ctx)?prev:b.id);
        check(ctx);
        if(!ctx.on.has('migration')) toggle(ctx,'migration');
        check(ctx);
      }
    }
    for(const ids of [['auto','scale','trace'],['manual','d2d','dp'],['pmcc','render'],['affinity','bucket','plugin'],['snapshot','fast','pool']]){
      const state=base();
      for(const id of ids) toggle(state,id);
      if(state.on.has('scale')) assert(capacity(effective(state)).npu>=capacity(r).npu);
      check(state);
    }
  }
}
assert.deepEqual(covered,new Set(features.map(f=>f.id)));
const result=spawnSync(process.env.BASH||'bash',['--noprofile','--norc','-n'],{
  input:scripts.join('\n\n')+'\n',encoding:'utf8'
});
if(result.error) throw result.error;
assert.equal(result.status,0,result.stderr);
console.log(covered.size+' features, '+seen.size+' shareable configurations and Bash scripts checked');
