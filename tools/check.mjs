// Run with Node.js 22+ and Bash. No deployment command is executed.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {recipes, commit} from '../catalog.js';
import {capacity, steps, deployment, script} from '../commands.js';
import {deploymentModes, deploymentMode, baseRecipe} from '../features.js';

assert.match(commit, /^[0-9a-f]{40}$/);
assert.ok(recipes.length && recipes.some(r => r.ready));
const combinations = new Set();
let count = 0;
const programs = [];
const filenames = new Set();
assert.deepEqual(deploymentModes,['PD 分离','PD 混部']);
for (const r of recipes) {
  const id = [r.hw, r.provider, r.model, r.engine, r.feature].join('/');
  assert(!combinations.has(id), 'Ambiguous selection ' + id);
  combinations.add(id);
  assert(capacity(r).npu > 0, r.path);
  for (const platform of r.ready ? ['Kubernetes','Docker'] : ['Kubernetes']) {
    const plan = steps(r, platform);
    const mode=deploymentMode(r);
    assert.equal(mode,r.h[0]?'PD 混部':'PD 分离');
    assert.ok(baseRecipe({r,platform},mode), r.path);
    for(const choice of deploymentModes) {
      const match=baseRecipe({r,platform},choice);
      if(!match) continue;
      assert.equal(match.model,r.model);
      assert.equal(match.hw,r.hw);
      assert.equal(match.engine,r.engine);
      assert.equal(match.feature,choice);
      if(platform==='Docker') assert(match.ready);
    }
    const {content:full,commands,name} = deployment(r,plan);
    assert(!filenames.has(name),name);
    filenames.add(name);
    assert.match(full,/^#!\/usr\/bin\/env bash\n\(\nset -euo pipefail/);
    assert(full.includes(commit) && full.includes(r.path), r.path);
    assert(full.includes(platform === 'Docker' ? 'docker_deploy.py' : '--dry-run'));
    assert.doesNotMatch(full,/\/chat\/completions|kubectl get pods|--update_instance_num/);
    assert(plan.some(step=>step.optional && step.code.includes('/chat/completions')));
    const args=commands.map(c=>c.arg);
    assert.equal(new Set(args).size,args.length);
    if(platform==='Docker') {
      assert.deepEqual(args.slice(0,3),['setup','sync','ctrl']);
      assert.equal(args.length,3+Number(!!r.kv)+r.p[0]*r.p[1]+r.d[0]*r.d[1]);
    } else {
      assert.deepEqual(args,['']);
      assert(full.includes('--nostep') && full.includes('CONFIRM'));
    }
    for(const {command,arg} of commands) {
      assert.match(command,/^bash \.\/[A-Za-z0-9.-]+\.sh( [a-z0-9-]+)?$/);
      assert.equal(command,'bash ./'+name+(arg?' '+arg:''));
      if(arg) assert(full.includes('\n'+arg+')\n'));
      programs.push(command);
    }
    count++;
    programs.push(full);
    for (const step of plan) {
      assert(step.title && step.body && step.code, r.path);
      assert.equal(full.includes(step.code),!step.optional);
      if(step.optional) programs.push(step.code);
    }
  }
}
const result = spawnSync(process.env.BASH || 'bash', ['--noprofile','--norc','-n'], {
  input: programs.join('\n\n') + '\n', encoding: 'utf8'
});
if (result.error) throw result.error;
assert.equal(result.status,0,result.stderr);
console.log(`${combinations.size} unique recipes, ${count} deployment plans, ${programs.length} Bash checks passed`);

// Exercise the dispatcher using only inert stand-ins for deployment steps.
const fixture = steps(recipes.find(r=>r.ready && r.kv),'Docker').map((step,i)=>({
  arg:step.arg, optional:step.optional, title:'Test', code:`echo ${i}`
}));
function simulate(plan,arg) {
  return spawnSync(process.env.BASH || 'bash',['--noprofile','--norc','-s','--',arg],
    {input:script(plan),encoding:'utf8'});
}
for(const [i,step] of fixture.entries()) {
  if(!step.arg) continue;
  const {status,stdout,stderr}=simulate(fixture,step.arg);
  assert.equal(status,0,stderr);
  assert.equal(stdout.trim(),i===0?'0\n1\n2':String(i));
}
assert.equal(simulate(fixture,'unknown').status,2);
const failingDocker=fixture.map((step,i)=>i===1?{...step,code:'false'}:step);
const failingK8s=[{...fixture[0],arg:''},failingDocker[1],fixture[2]];
for(const plan of [failingDocker,failingK8s]) {
  const {status,stdout}=simulate(plan,plan[0].arg);
  assert.equal(status,1);
  assert.equal(stdout.trim(),'0');
}
console.log('Mock entry points and fail-fast checks passed');
