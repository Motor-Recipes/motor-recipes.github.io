// Run with Node.js 22+ and Bash. No deployment command is executed.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {recipes, commit} from '../catalog.js';
import {capacity, steps, script} from '../commands.js';

assert.match(commit, /^[0-9a-f]{40}$/);
assert.ok(recipes.length && recipes.some(r => r.ready));
const combinations = new Set();
let count = 0;
const programs = [];
for (const r of recipes) {
  const id = [r.hw, r.provider, r.model, r.engine, r.feature].join('/');
  assert(!combinations.has(id), 'Ambiguous selection ' + id);
  combinations.add(id);
  assert(capacity(r).npu > 0, r.path);
  for (const platform of r.ready ? ['Kubernetes','Docker'] : ['Kubernetes']) {
    const plan = steps(r, platform);
    const full = script(plan);
    assert(full.includes(commit) && full.includes(r.path), r.path);
    assert(full.includes(platform === 'Docker' ? 'docker_deploy.py' : '--dry-run'));
    assert(full.includes('/chat/completions'), r.path);
    count++;
    programs.push(full);
    for (const [i, step] of plan.entries()) {
      const part = script(plan,i);
      assert(step.title && step.body && step.code && full.includes(part), r.path);
      programs.push(part);
    }
  }
}
const result = spawnSync(process.env.BASH || 'bash', ['--noprofile','--norc','-n'], {
  input: programs.join('\n\n') + '\n', encoding: 'utf8'
});
if (result.error) throw result.error;
assert.equal(result.status,0,result.stderr);
console.log(`${combinations.size} unique recipes, ${count} deployment plans, ${programs.length} Bash checks passed`);
