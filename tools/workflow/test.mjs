import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import YAML from 'yaml';
import { RecipeSchema, RecordSchema } from '../../src/lib/schema.mjs';
import { computeConfigDigest, formatPairing } from '../../src/lib/digest.mjs';
import { deriveRecipeState, aggregateModelStatus, exportRecordToCtrf } from '../../src/lib/derive.mjs';
import { validateRepo, checkAscendArtifactSanity } from './validate.mjs';
import { syncRepoState } from './sync-state.mjs';

const SHA_A = 'sha256:' + 'a'.repeat(64);
const SHA_B = 'sha256:' + 'b'.repeat(64);
const SHA_C = 'sha256:' + 'c'.repeat(64);

function makeBaseRecipe(overrides = {}) {
  return {
    recipe_schema_version: '0.3',
    id: 'deepseek-v4.1-flash/a3/motor/pd-disagg/w8a8',
    model: {
      name: 'DeepSeek-V4.1-Flash',
      weights: {
        source: 'https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash',
        revision: 'rev-001',
        quant: 'w8a8',
      },
      accuracy_baseline: {
        reference: 'model-card',
        scores: { gsm8k: 0.87 },
      },
    },
    hardware: {
      series: 'A3',
      npu_count: 32,
      interconnect: 'HCCS',
    },
    engine: { name: 'motor' },
    mode: 'pd-disagg',
    precision: 'w8a8',
    recommended: true,
    recommended_reason: 'MindIE Motor A3 PD disaggregation primary configuration',
    features_enabled: ['kv_pooling', 'kv_affinity'],
    constraints: [
      {
        conflict: ['spec_decode', 'kv_tiering'],
        reason: 'Concurrent conflict in current release',
        required: 'Disable spec_decode when kv_tiering is enabled',
      },
    ],
    known_issues: [],
    version_pairing: {
      motor: '3.2.0',
      vllm_ascend: '0.30.0',
      cann: '9.3.0',
    },
    deploy_artifact: {
      type: 'motor-json',
      path: './deploy.yaml',
      images: {
        engine: SHA_A,
        overlay: SHA_B,
      },
      required_capabilities: ['hccs', 'npu-smi'],
    },
    ...overrides,
  };
}

function makeBaseRecord(recipe, configDigest, overrides = {}) {
  return {
    record_schema_version: '0.3',
    record_id: 'dsv41f-a3-motor-pd-w8a8-20261230-001',
    recipe_id: recipe.id,
    config_digest: configDigest,
    run: {
      verifier: { org: 'motor-team', identity: 'ci-bot' },
      timestamp: '2026-12-30T10:00:00+08:00',
      purpose: 'exemplar',
      run_id: 'manual-20261230-01',
    },
    environment: {
      npu: { model: 'A3', count: 32, interconnect: 'HCCS' },
      stack: {
        motor: '3.2.0',
        vllm_ascend: '0.30.0',
        cann: '9.3.0',
        driver: '26.1.1',
        firmware: null,
        images: { engine: SHA_A, overlay: SHA_B },
      },
      weights: { revision: 'rev-001', quant: 'w8a8' },
      tools: { aisbench: '3.1.20261013', inference_perf: null },
    },
    workload: 'chat-1k1k-c64',
    checks: [
      {
        phase: 'deployment',
        checks: [
          { id: 'service_ready', verdict: 'pass', evidence: 'deploy.log' },
          { id: 'capability_hccs', verdict: 'pass', evidence: 'capability.log' },
        ],
      },
      {
        phase: 'functional',
        checks: [
          { id: 'smoke_chat', verdict: 'pass', evidence: 'smoke.log' },
          { id: 'feature_kv_affinity', feature: 'kv_affinity', verdict: 'pass', evidence: 'kv.log' },
        ],
      },
      {
        phase: 'accuracy',
        checks: [
          {
            id: 'gsm8k',
            dataset: { name: 'gsm8k', version: '50861a', samples: 1319 },
            eval_config_digest: SHA_C,
            comparable: true,
            metrics: { score: 0.865, baseline: 0.87, deviation: -0.005 },
            threshold: { max_deviation: 0.02 },
            verdict: 'pass',
          },
        ],
      },
      {
        phase: 'performance',
        workload: 'chat-1k1k-c64',
        metrics: {
          ttft_ms: { avg: 217.1, median: 211.7, p99: 291.7 },
          tpot_ms: { avg: 22.1, median: 22.0, p99: 24.5 },
          itl_ms: { avg: 21.8, median: 21.7, p99: 24.2 },
          e2el_ms: { avg: 6930.8, median: 6943.5, p99: 7047.7 },
          input_token_throughput: 627.0,
          output_token_throughput: 147.07,
          total_token_throughput: 774.08,
          request_throughput: 1.15,
          total_requests: 16,
          success_requests: 16,
          failed_requests: 0,
          benchmark_duration_s: 13.925,
          concurrency: 7.96,
          max_concurrency: 8,
          goodput: 0.9375,
        },
        thresholds: { ttft_p99_ms: 2000, tpot_ms: 50, itl_ms: 25 },
        verdict: 'pass',
      },
    ],
    artifacts: {
      commands: [{ purpose: 'deploy', argv: ['python3', 'deploy.py'], expected: 'HTTP 200' }],
      artifact_base_url: 'https://example.invalid/artifacts/run-001',
      ci_log_url: null,
      raw_log: 'run.log',
      tool_output: 'aisbench.json',
      tool_csv: 'aisbench.csv',
      accuracy_summary: 'summary.csv',
      details: 'aisbench_details.jsonl.gz',
      details_db: null,
      report_ctrf: 'report.ctrf.json',
      report: 'plot.html',
    },
    ...overrides,
  };
}

// --- 1. Test Zod 9 interlock rules ---
{
  const valid = makeBaseRecipe();
  assert.equal(RecipeSchema.safeParse(valid).success, true);

  // Rule 1: id segment mismatch
  assert.equal(
    RecipeSchema.safeParse(makeBaseRecipe({ id: 'deepseek-v4.1-flash/a2/motor/pd-disagg/w8a8' })).success,
    false
  );

  // Rule 2: precision !== model.weights.quant
  assert.equal(RecipeSchema.safeParse(makeBaseRecipe({ precision: 'fp16' })).success, false);

  // Rule 3: unknown feature name
  assert.equal(
    RecipeSchema.safeParse(makeBaseRecipe({ features_enabled: ['unknown_magic'] })).success,
    false
  );

  // Rule 4: invalid hardware enum (A5 and bare 950 are rejected; 950DT / 950PR / 950PR-DT are valid)
  assert.equal(
    RecipeSchema.safeParse(
      makeBaseRecipe({ hardware: { series: 'A5', npu_count: 16, interconnect: 'UB' } })
    ).success,
    false
  );
  assert.equal(
    RecipeSchema.safeParse(
      makeBaseRecipe({
        id: 'deepseek-v4.1-flash/950/motor/pd-disagg/w8a8',
        hardware: { series: '950', npu_count: 16, interconnect: 'UB' },
      })
    ).success,
    false
  );
  assert.equal(
    RecipeSchema.safeParse(
      makeBaseRecipe({
        id: 'deepseek-v4.1-flash/950dt/motor/pd-disagg/w8a8',
        hardware: {
          series: '950DT',
          npu_count: 16,
          interconnect: 'UB',
          upstream_profile: 'ascend_950dt_8x',
        },
      })
    ).success,
    true
  );
  assert.equal(
    RecipeSchema.safeParse(
      makeBaseRecipe({
        id: 'deepseek-v4.1-flash/950pr/motor/pd-disagg/w8a8',
        hardware: {
          series: '950PR',
          npu_count: 8,
          interconnect: 'UB',
          upstream_profile: 'ascend_950pr_8x',
        },
      })
    ).success,
    true
  );
  assert.equal(
    RecipeSchema.safeParse(
      makeBaseRecipe({
        id: 'deepseek-v4.1-flash/950pr-dt/motor/pd-disagg/w8a8',
        hardware: {
          series: '950PR-DT',
          npu_count: 16,
          interconnect: 'UB',
        },
      })
    ).success,
    true
  );
  // Rule 4b: mismatched upstream_profile for declared hardware.series must fail
  assert.equal(
    RecipeSchema.safeParse(
      makeBaseRecipe({
        id: 'deepseek-v4.1-flash/950dt/motor/pd-disagg/w8a8',
        hardware: {
          series: '950DT',
          npu_count: 16,
          interconnect: 'UB',
          upstream_profile: 'ascend_950pr_8x',
        },
      })
    ).success,
    false
  );

  // Rule 5: motor engine missing version_pairing.motor
  assert.equal(
    RecipeSchema.safeParse(
      makeBaseRecipe({ version_pairing: { vllm_ascend: '0.30.0', cann: '9.3.0' } })
    ).success,
    false
  );

  // Rule 6: deploy_artifact.type mismatch with engine
  assert.equal(
    RecipeSchema.safeParse(
      makeBaseRecipe({
        deploy_artifact: {
          type: 'vllm-serve',
          path: './deploy.yaml',
          images: { engine: SHA_A, overlay: null },
          required_capabilities: [],
        },
      })
    ).success,
    false
  );

  // Rule 8: recommended=true without recommended_reason
  assert.equal(
    RecipeSchema.safeParse(makeBaseRecipe({ recommended: true, recommended_reason: '' })).success,
    false
  );

  // Rule 9: images.overlay omitted (must exist, even if null)
  const missingOverlay = makeBaseRecipe();
  delete missingOverlay.deploy_artifact.images.overlay;
  assert.equal(RecipeSchema.safeParse(missingOverlay).success, false);
}

// --- 2. Test RFC 8785 JCS config_digest determinism & sensitivity ---
{
  const r1 = makeBaseRecipe({ features_enabled: ['kv_pooling', 'kv_affinity'] });
  const r2 = makeBaseRecipe({ features_enabled: ['kv_affinity', 'kv_pooling'] });
  const d1 = computeConfigDigest(r1, 'line1\r\nline2\r\n');
  const d2 = computeConfigDigest(r2, 'line1\nline2\n');
  assert.equal(d1, d2, 'Digest must be invariant to feature order and CRLF/LF');

  const d3 = computeConfigDigest(r1, 'line1\nline2_changed\n');
  assert.notEqual(d1, d3, 'Digest must change when deploy artifact changes');

  const rWithProfile = makeBaseRecipe({
    hardware: { series: 'A3', npu_count: 32, interconnect: 'HCCS', upstream_profile: 'ascend_910c' },
  });
  const d4 = computeConfigDigest(rWithProfile, 'line1\nline2\n');
  assert.notEqual(d1, d4, 'Digest must change when hardware.upstream_profile is added');

  // Rule 10: Ascend deploy_artifact static sanity checks
  const aggRecipe = makeBaseRecipe({
    id: 'qwen3-8b/a3/vllm-ascend/agg/bf16',
    mode: 'agg',
    engine: { name: 'vllm-ascend' },
    hardware: { series: 'A3', npu_count: 2, interconnect: 'HCCS' },
    version_pairing: { vllm_ascend: '0.34.0', cann: '9.3.0' },
    deploy_artifact: {
      type: 'vllm-serve',
      path: './deploy.yaml',
      images: { engine: SHA_A, overlay: null },
      required_capabilities: ['npu-smi'],
    },
  });
  assert.equal(
    checkAscendArtifactSanity(aggRecipe, 'tensor-parallel-size: 2\n', 'deploy.yaml').length,
    0
  );
  assert.ok(
    checkAscendArtifactSanity(aggRecipe, 'image: vllm/vllm-openai:v0.18.0\n', 'deploy.yaml').some((e) =>
      e.includes('NVIDIA/CUDA')
    )
  );
  assert.ok(
    checkAscendArtifactSanity(aggRecipe, 'VLLM_ATTENTION_BACKEND=FLASHINFER\n', 'deploy.yaml').some((e) =>
      e.includes('FLASHINFER')
    )
  );
  assert.ok(
    checkAscendArtifactSanity(aggRecipe, '%%CONFIG:spec_decode%%--flag%%/CONFIG:spec_decode%%\n', 'deploy.yaml').some(
      (e) => e.includes('%%CONFIG')
    )
  );
  assert.ok(
    checkAscendArtifactSanity(aggRecipe, 'tensor-parallel-size: 4\n', 'deploy.yaml').some((e) =>
      e.includes('exceeds hardware.npu_count')
    )
  );

  assert.equal(
    formatPairing({ motor: '3.2.0', vllm_ascend: '0.30.0', cann: '9.3.0' }, 'motor'),
    'motor3.2.0+vllm-ascend0.30.0+cann9.3.0'
  );
  assert.equal(
    formatPairing({ vllm_ascend: '0.30.0', cann: '9.3.0' }, 'vllm-ascend'),
    'vllm-ascend0.30.0+cann9.3.0'
  );
}

// --- 3. Test status derivation, historical downgrade, audit correction, CTRF ---
{
  const recipe = makeBaseRecipe();
  const digest = computeConfigDigest(recipe, 'deploy: ok');

  // No record -> untested
  const sNone = deriveRecipeState(recipe, digest, null, []);
  assert.equal(sNone.verification.status, 'untested');

  // All 4 phases pass + recommended -> supported
  const recPass = makeBaseRecord(recipe, digest);
  assert.equal(RecordSchema.safeParse(recPass).success, true);
  const sPass = deriveRecipeState(recipe, digest, recPass, []);
  assert.equal(sPass.verification.status, 'supported');
  assert.equal(sPass.lifecycle.historical, false);
  assert.equal(sPass.recordDerived.verdict_summary.overall, 'pass');

  // Missing accuracy phase -> untested != pass -> example
  const recPartial = makeBaseRecord(recipe, digest, {
    checks: recPass.checks.filter((c) => c.phase !== 'accuracy'),
  });
  const sPartial = deriveRecipeState(recipe, digest, recPartial, []);
  assert.equal(sPartial.verification.status, 'example');
  assert.deepEqual(sPartial.recordDerived.verdict_summary.untested, ['accuracy']);
  assert.equal(sPartial.recordDerived.verdict_summary.overall, 'partial');

  // CTRF export maps untested -> pending
  const ctrf = exportRecordToCtrf(recPartial, sPartial.recordDerived.verdict_summary);
  assert.equal(ctrf.results.summary.pending, 1);
  assert.equal(
    ctrf.results.tests.find((t) => t.suite === 'accuracy').status,
    'pending'
  );

  // Pairing upgrade -> lifecycle.historical = true, downgraded from supported
  const upgradedRecipe = makeBaseRecipe({
    version_pairing: { motor: '3.3.0', vllm_ascend: '0.31.0', cann: '9.4.0' },
  });
  const upgradedDigest = computeConfigDigest(upgradedRecipe, 'deploy: ok');
  const sHist = deriveRecipeState(upgradedRecipe, upgradedDigest, recPass, []);
  assert.equal(sHist.lifecycle.historical, true);
  assert.equal(sHist.verification.status, 'example');

  // Audit correction overrides pass -> fail (never downgrades to example)
  const corrections = [
    {
      workflow_run_id: recPass.run.run_id,
      recipe_id: recPass.recipe_id,
      params_sha256: digest,
      evidence_url: 'https://example.invalid/audit/log',
      original_verdict: 'pass',
      corrected_verdict: 'fail',
      reason: 'Null content truncated response',
      auditor: { org: 'qa', identity: 'auditor-1' },
      timestamp: '2026-12-30T14:00:00+08:00',
    },
  ];
  const sAudit = deriveRecipeState(recipe, digest, recPass, corrections);
  assert.equal(sAudit.verification.status, 'failed');
  assert.equal(sAudit.recordDerived.verdict_summary.overall, 'fail');

  // Model-level worst-first aggregation
  assert.equal(aggregateModelStatus(['supported', 'supported']), 'supported');
  assert.equal(aggregateModelStatus(['supported', 'example']), 'partial');
  assert.equal(aggregateModelStatus(['supported', 'failed']), 'failed');
  assert.equal(aggregateModelStatus(['untested', 'untested']), 'untested');
}

// --- 4. Test end-to-end sync -> validate -> tamper rejection -> anti-bloat gate ---
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'motor-recipes-test-'));
  try {
    const recipe = makeBaseRecipe();
    const recipeDir = path.join(tmp, 'recipes', ...recipe.id.split('/'));
    fs.mkdirSync(recipeDir, { recursive: true });
    fs.writeFileSync(path.join(recipeDir, 'deploy.yaml'), 'mode: pd-disagg\n', 'utf8');
    fs.writeFileSync(path.join(recipeDir, 'recipe.yaml'), YAML.stringify(recipe), 'utf8');

    const digest = computeConfigDigest(recipe, 'mode: pd-disagg\n');
    const recordDir = path.join(tmp, 'verification', 'latest', ...recipe.id.split('/'));
    fs.mkdirSync(recordDir, { recursive: true });
    fs.writeFileSync(
      path.join(recordDir, 'record.yaml'),
      YAML.stringify(makeBaseRecord(recipe, digest)),
      'utf8'
    );
    fs.writeFileSync(path.join(tmp, 'verification', 'corrections.json'), '[]\n', 'utf8');

    // Before sync, validate fails (missing config_digest & derived fields)
    assert.equal(validateRepo(tmp).ok, false);

    // Sync writes derived state & 3-tier JSON shards, then validate passes
    const syncRes = syncRepoState(tmp, { writeModelsJson: true });
    assert.equal(syncRes.syncedRecipes, 1);
    assert.equal(syncRes.syncedRecords, 1);
    assert.equal(syncRes.apiFilesWritten, 2);
    assert.ok(fs.existsSync(path.join(tmp, 'models.json')));
    assert.ok(fs.existsSync(path.join(tmp, 'api', 'recipes', 'deepseek-v4.1-flash.json')));
    assert.ok(
      fs.existsSync(
        path.join(tmp, 'api', 'verification', ...recipe.id.split('/')) + '.json'
      )
    );

    const valPass = validateRepo(tmp);
    assert.equal(valPass.ok, true, valPass.errors.join('\n'));

    // Hand-editing verification.status must be rejected
    const rPath = path.join(recipeDir, 'recipe.yaml');
    const tampered = YAML.parse(fs.readFileSync(rPath, 'utf8'));
    tampered.verification.status = 'untested';
    fs.writeFileSync(rPath, YAML.stringify(tampered), 'utf8');
    const valTamper = validateRepo(tmp);
    assert.equal(valTamper.ok, false);
    assert.ok(valTamper.errors.some((e) => e.includes('verification is out of sync')));

    // Restore sync, then test anti-bloat gate with forbidden *.db file
    syncRepoState(tmp, { writeModelsJson: false });
    const badDb = path.join(recordDir, 'leak.db');
    fs.writeFileSync(badDb, 'fake sqlite');
    const valBloat = validateRepo(tmp);
    assert.equal(valBloat.ok, false);
    assert.ok(valBloat.errors.some((e) => e.includes('[anti-bloat]')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// --- 5. Test Python aisbench_postprocess.py with real SQLite .npy float64 blobs ---
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aisbench-post-test-'));
  try {
    const perfDir = path.join(tmp, 'perf');
    const dbDir = path.join(perfDir, 'db_data');
    const outDir = path.join(tmp, 'out');
    fs.mkdirSync(dbDir, { recursive: true });

    // Create SQLite DB with numpy_store blobs via Python stdlib
    const pySeed = `
import array, json, sqlite3, struct
from pathlib import Path

perf = Path(${JSON.stringify(perfDir)})
db_path = perf / "db_data" / "abcd1234.db"
con = sqlite3.connect(str(db_path))
con.execute("CREATE TABLE numpy_store (id INTEGER PRIMARY KEY AUTOINCREMENT, arr_blob BLOB NOT NULL)")

def make_npy(values):
    header = "{'descr': '<f8', 'fortran_order': False, 'shape': (" + str(len(values)) + ",), } "
    while (10 + len(header) + 1) % 64 != 0:
        header += " "
    header += "\\n"
    arr = array.array("d", values)
    return b"\\x93NUMPY\\x01\\x00" + struct.pack("<H", len(header)) + header.encode("latin1") + arr.tobytes()

# Request 1: TTFT = 200ms, 5 output tokens, last-first = 160ms -> TPOT = 160/4 = 40ms (PASS SLO 250/50)
con.execute("INSERT INTO numpy_store (arr_blob) VALUES (?)", (make_npy([100.0, 100.20, 100.24, 100.28, 100.32, 100.36]),))
# Request 2: TTFT = 300ms, 5 output tokens, last-first = 240ms -> TPOT = 240/4 = 60ms (FAIL SLO 250/50)
con.execute("INSERT INTO numpy_store (arr_blob) VALUES (?)", (make_npy([100.0, 100.30, 100.36, 100.42, 100.48, 100.54]),))
con.commit()
con.close()

(perf / "synthetic.json").write_text(json.dumps({
    "Benchmark Duration": {"total": "13924.9966 ms"},
    "Total Requests": {"total": 2},
    "Failed Requests": {"total": 0},
    "Success Requests": {"total": 2},
    "Concurrency": {"total": 2.0},
    "Max Concurrency": {"total": 2},
    "Request Throughput": {"total": "1.149 req/s"},
    "Input Token Throughput": {"total": "627.0019 token/s"},
    "Output Token Throughput": {"total": "147.0736 token/s"},
    "Total Token Throughput": {"total": "774.0756 token/s"}
}), encoding="utf-8")

(perf / "synthetic.csv").write_text(
    "Performance Parameters,Stage,Average,Min,Max,Median,P75,P90,P99,N\\n"
    "E2EL,total,450.0 ms,360.0 ms,540.0 ms,450.0 ms,495.0 ms,522.0 ms,538.2 ms,2\\n"
    "TTFT,total,250.0 ms,200.0 ms,300.0 ms,250.0 ms,275.0 ms,290.0 ms,299.0 ms,2\\n"
    "TPOT,total,50.0 ms,40.0 ms,60.0 ms,50.0 ms,55.0 ms,58.0 ms,59.8 ms,2\\n"
    "ITL,total,50.0 ms,40.0 ms,60.0 ms,50.0 ms,55.0 ms,58.0 ms,59.8 ms,2\\n",
    encoding="utf-8"
)

(perf / "synthetic_details.jsonl").write_text(
    json.dumps({"id": "0", "uuid": "u0", "success": "True", "error_info": "", "time_points": {"__db_ref__": 1}, "input_tokens": "512", "output_tokens": "5", "db_name": "abcd1234.db"}) + "\\n" +
    json.dumps({"id": "1", "uuid": "u1", "success": "True", "error_info": "", "time_points": {"__db_ref__": 2}, "input_tokens": "512", "output_tokens": "5", "db_name": "abcd1234.db"}) + "\\n",
    encoding="utf-8"
)

(perf / "summary_acc.csv").write_text(
    "dataset,version,metric,mode,qwen3-8b\\n"
    "gsm8k,50861a,accuracy,gen,87.50\\n",
    encoding="utf-8"
)
`;
    const pyBin = process.platform === 'win32' ? 'python' : 'python3';
    const seedRes = spawnSync(pyBin, ['-c', pySeed], { encoding: 'utf8' });
    assert.equal(seedRes.status, 0, seedRes.stderr);

    const scriptPath = path.resolve('tools/workflow/aisbench_postprocess.py');
    const postRes = spawnSync(
      pyBin,
      [
        scriptPath,
        '--perf-dir',
        perfDir,
        '--accuracy-csv',
        path.join(perfDir, 'summary_acc.csv'),
        '--ttft-slo-ms',
        '250',
        '--tpot-slo-ms',
        '50',
        '--out-dir',
        outDir,
      ],
      { encoding: 'utf8' }
    );
    assert.equal(postRes.status, 0, postRes.stderr);

    const summary = JSON.parse(fs.readFileSync(path.join(outDir, 'metrics_summary.json'), 'utf8'));
    assert.equal(summary.performance_metrics.benchmark_duration_s, 13.925);
    assert.equal(summary.performance_metrics.goodput, 0.5);
    assert.equal(summary.performance_metrics.ttft_ms.p99, 299);
    assert.equal(summary.accuracy[0].score, 0.875);

    const gzLines = zlib
      .gunzipSync(fs.readFileSync(path.join(outDir, 'aisbench_details.jsonl.gz')))
      .toString('utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    assert.equal(gzLines.length, 2);
    assert.equal(gzLines[0].ttft_ms, 200);
    assert.equal(gzLines[0].tpot_ms, 40);
    assert.equal(gzLines[0].slo_ok, true);
    assert.equal(gzLines[1].ttft_ms, 300);
    assert.equal(gzLines[1].slo_ok, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

console.log('All Motor-Recipes workflow tests passed!');
