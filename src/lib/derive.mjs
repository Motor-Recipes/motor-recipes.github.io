import { VERIFICATION_PHASES } from './schema.mjs';
import { formatPairing } from './digest.mjs';

/**
 * Evaluate a single phase block into { verdict: 'pass'|'fail'|'untested', untestedItems: string[] }.
 */
function evaluatePhase(block) {
  if (block.phase === 'performance') {
    if (block.verdict === 'fail') return { verdict: 'fail', untestedItems: [] };
    if (block.verdict === 'untested') return { verdict: 'untested', untestedItems: ['performance'] };
    return { verdict: 'pass', untestedItems: [] };
  }

  let hasFail = false;
  const untestedItems = [];
  for (const item of block.checks) {
    if (item.verdict === 'fail') hasFail = true;
    else if (item.verdict === 'untested') untestedItems.push(`${block.phase}:${item.id}`);
  }
  if (hasFail) return { verdict: 'fail', untestedItems };
  if (untestedItems.length > 0) return { verdict: 'untested', untestedItems };
  return { verdict: 'pass', untestedItems: [] };
}

/**
 * Find matching audit corrections in verification/corrections.json.
 */
export function findMatchingCorrections(record, corrections = []) {
  return corrections.filter(
    (c) =>
      c.workflow_run_id === record.run.run_id &&
      c.recipe_id === record.recipe_id &&
      c.params_sha256 === record.config_digest
  );
}

/**
 * Derive verdict_summary, status_effect, recipe.verification, and recipe.lifecycle
 * per docs/design/02 §2.3 & §2.4 (worst-first, UNTESTED != pass).
 */
export function deriveRecipeState(recipe, configDigest, record, corrections = []) {
  const recipePairing = formatPairing(recipe.version_pairing, recipe.engine.name);

  if (!record) {
    return {
      verification: {
        coverage: [],
        status: 'untested',
        last_record: null,
        valid_for_pairing: recipePairing,
      },
      lifecycle: { historical: false },
      recordDerived: null,
    };
  }

  const recordPairing = formatPairing(
    {
      ...(record.environment.stack.motor ? { motor: record.environment.stack.motor } : {}),
      ...(record.environment.stack.vllm_ascend ? { vllm_ascend: record.environment.stack.vllm_ascend } : {}),
      ...(record.environment.stack.sglang ? { sglang: record.environment.stack.sglang } : {}),
      cann: record.environment.stack.cann,
    },
    recipe.engine.name
  );

  const phaseMap = new Map(record.checks.map((b) => [b.phase, b]));
  const phaseVerdicts = {};
  const untested = [];
  const coverage = [];

  for (const phase of VERIFICATION_PHASES) {
    const block = phaseMap.get(phase);
    if (!block) {
      phaseVerdicts[phase] = 'untested';
      untested.push(phase);
    } else {
      coverage.push(phase);
      const res = evaluatePhase(block);
      phaseVerdicts[phase] = res.verdict;
      untested.push(...res.untestedItems);
    }
  }

  // Worst-first aggregation across phases
  let overall = 'pass';
  const verdicts = Object.values(phaseVerdicts);
  if (verdicts.includes('fail')) {
    overall = 'fail';
  } else if (untested.length > 0 || verdicts.includes('untested')) {
    overall = 'partial';
  }

  // Apply matching audit corrections (latest matching correction wins)
  const matched = findMatchingCorrections(record, corrections);
  if (matched.length > 0) {
    const latest = matched[matched.length - 1];
    overall = latest.corrected_verdict;
  }

  const verdict_summary = {
    aggregation: 'worst-first',
    untested,
    overall,
  };

  // Determine version/config staleness
  const pairingMatches = recordPairing === recipePairing;
  const digestMatches = record.config_digest === configDigest;
  const historical = !pairingMatches;

  // Derive 4-state status per 02 §2.3
  let status;
  if (overall === 'fail') {
    // Failed never downgrades to example
    status = 'failed';
  } else if (!pairingMatches || !digestMatches) {
    // Version or config changed -> downgraded until revalidated
    status = phaseVerdicts.deployment === 'pass' ? 'example' : 'untested';
  } else if (recipe.recommended && overall === 'pass' && untested.length === 0) {
    status = 'supported';
  } else if (phaseVerdicts.deployment === 'pass' && phaseVerdicts.functional !== 'fail') {
    status = 'example';
  } else {
    status = 'untested';
  }

  const status_effect = {
    promotes_to: status,
    valid_for_pairing: recordPairing,
  };

  return {
    verification: {
      coverage,
      status,
      last_record: record.record_id,
      valid_for_pairing: recipePairing,
    },
    lifecycle: { historical },
    recordDerived: { verdict_summary, status_effect },
  };
}

/**
 * Aggregate model-level status across all recommended tiers (worst-first).
 */
export function aggregateModelStatus(tierStatuses) {
  if (!tierStatuses.length) return 'untested';
  if (tierStatuses.includes('failed')) return 'failed';
  if (tierStatuses.every((s) => s === 'supported')) return 'supported';
  if (tierStatuses.some((s) => s === 'supported' || s === 'example')) return 'partial';
  return 'untested';
}

/**
 * Export a record's checks to CTRF JSON format (02 §2.3: untested -> pending).
 */
export function exportRecordToCtrf(record, verdictSummary) {
  const mapVerdict = (v) => {
    if (v === 'pass') return 'passed';
    if (v === 'fail') return 'failed';
    return 'pending'; // Frozen contract: untested -> pending
  };

  const tests = [];
  for (const block of record.checks) {
    if (block.phase === 'performance') {
      tests.push({
        name: `performance:${block.workload}`,
        status: mapVerdict(block.verdict),
        duration: Math.round(block.metrics.benchmark_duration_s * 1000),
        suite: 'performance',
        extra: {
          ttft_p99_ms: block.metrics.ttft_ms.p99,
          tpot_p99_ms: block.metrics.tpot_ms.p99,
          goodput: block.metrics.goodput,
        },
      });
    } else {
      for (const item of block.checks) {
        tests.push({
          name: `${block.phase}:${item.id}`,
          status: mapVerdict(item.verdict),
          duration: 0,
          suite: block.phase,
          ...(item.feature ? { tags: [item.feature] } : {}),
        });
      }
    }
  }

  // Also include missing phases explicitly as pending (untested != pass)
  const presentPhases = new Set(record.checks.map((b) => b.phase));
  for (const phase of VERIFICATION_PHASES) {
    if (!presentPhases.has(phase)) {
      tests.push({
        name: `${phase}:missing`,
        status: 'pending',
        duration: 0,
        suite: phase,
      });
    }
  }

  const ts = Date.parse(record.run.timestamp) || Date.now();
  return {
    results: {
      tool: {
        name: 'motor-recipes-workflow',
        version: '0.3.0',
      },
      summary: {
        tests: tests.length,
        passed: tests.filter((t) => t.status === 'passed').length,
        failed: tests.filter((t) => t.status === 'failed').length,
        pending: tests.filter((t) => t.status === 'pending').length,
        skipped: 0,
        other: 0,
        start: ts,
        stop: ts,
      },
      tests,
      extra: {
        record_id: record.record_id,
        recipe_id: record.recipe_id,
        config_digest: record.config_digest,
        overall: verdictSummary?.overall ?? record.verdict_summary?.overall ?? 'partial',
      },
    },
  };
}
