// Run with Node.js 22+ and Bash. No deployment command is executed.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {recipes, commit} from '../catalog.js';
import {capacity, steps, script} from '../commands.js';
import {deploymentModes, deploymentMode, baseRecipe} from '../features.js';

assert.match(commit, /^[0-9a-f]{40}$/);
assert.ok(recipes.length && recipes.some(r => r.ready));
const combinations = new Set();
let count = 0;
const programs = [];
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
    const full=script(plan);
    const required=plan.filter(step=>!step.optional);
    assert.doesNotMatch(full,/bash \.\/motor-|case "\$\{1:-\}"|docker image inspect|# Features:/);
    assert.match(full,/\(\nset -euo pipefail\nWORK=\$\(mktemp/);
    assert.equal(full.includes('env_path.write_text'),full.includes('env_cfg.'));
    assert(!full.includes('.configured'));
    assert(full.includes(commit) && full.includes(r.path), r.path);
    assert(full.includes(platform === 'Docker' ? 'docker_deploy.py' : '--dry-run'));
    assert.doesNotMatch(full,/\/chat\/completions|kubectl get pods|--update_instance_num/);
    assert(plan.some(step=>step.optional && step.code.includes('/chat/completions')));
    if(platform==='Docker') {
      assert.equal(required.length,5+Number(!!r.kv)+r.p[0]*r.p[1]+r.d[0]*r.d[1]);
      assert.match(full,/^# Docker/);
      assert(script(plan,3).includes('scp -r'));
      assert(script(plan,4).includes('--role coordinator,controller'));
    } else {
      assert.deepEqual(required.map(s=>s.group),['Prepare','Configure','Deploy']);
      assert(full.includes('--nostep') && full.includes('CONFIRM'));
    }
    for(const [i,step] of required.entries()) {
      const part=script(plan,i);
      assert(part.includes(step.code));
      assert.doesNotMatch(part,/\/chat\/completions|--update_instance_num/);
      if(i>0) assert(!part.includes('git clone'));
      if(i===1||i===2) assert(part.includes('.configured'));
      programs.push(part);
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

// Simulate pasting the commands in Bash without creating a workspace or deploying.
const fixture=['prepare','configure','deploy'].map(title=>({title,code:'echo '+title}));
const mock=`mktemp() { echo /mock; }
cd() { [[ "$1" == /mock/examples/deployer ]]; }
source() { [[ "$1" == /mock/.venv/bin/activate ]]; }
touch() { echo "marker $1"; }
test() { [[ "$2" == /mock/examples/recipe-config/.configured ]]; }
`;
function simulate(code) {
  return spawnSync(process.env.BASH || 'bash',['--noprofile','--norc','-s'],
    {input:mock+code+'\n',encoding:'utf8'});
}
const failed=fixture.map((step,i)=>i===1?{...step,code:'false'}:step);
const resultAll=simulate(script(fixture));
assert.equal(resultAll.stdout,'prepare\nconfigure\ndeploy\n');
assert.equal(simulate(script(failed)).stdout,'prepare\n');
const failedStep=simulate(script(failed,1));
assert.equal(failedStep.status,1);
assert.equal(failedStep.stdout,'');
fixture[1].code='CFG="$WORK/examples/recipe-config"\necho configure';
const split=simulate(fixture.map((_,i)=>script(fixture,i)).join('\n'));
assert.equal(split.status,0,split.stderr);
assert.equal(split.stdout,'prepare\nconfigure\nmarker /mock/examples/recipe-config/.configured\ndeploy\n');
console.log('Combined and step-by-step Bash checks passed');
