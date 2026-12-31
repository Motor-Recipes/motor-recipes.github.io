const escapeHtml = (text) =>
  String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

let indexPromise;
const recipeApiCache = new Map();
const verificationApiCache = new Map();

export function loadVerifiedIndex() {
  if (!indexPromise) {
    indexPromise = fetch('./models.json')
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null);
  }
  return indexPromise;
}

async function fetchJsonCached(cache, url) {
  if (!url) return null;
  if (!cache.has(url)) {
    cache.set(
      url,
      fetch(`./${url}`)
        .then((res) => (res.ok ? res.json() : null))
        .catch(() => null)
    );
  }
  return cache.get(url);
}

const FEATURE_TO_MODE = {
  'PD 分离': 'pd-disagg',
  'PD 混部': 'pd-hybrid',
  '单容器': 'agg',
  'UCM 多级缓存': 'pd-disagg',
};

export function matchVerifiedEntry(index, catalogRow) {
  if (!index?.recipes?.length || !catalogRow) return null;
  const mode = FEATURE_TO_MODE[catalogRow.feature];
  return (
    index.recipes.find((entry) => {
      if (entry.model !== catalogRow.model) return false;
      const hwMatch =
        entry.hardware === catalogRow.hw ||
        (catalogRow.hw === '950' && entry.hardware.startsWith('950'));
      if (!hwMatch) return false;
      if (mode && entry.mode !== mode) return false;
      if (catalogRow.engine === 'SGLang' && entry.engine !== 'sglang' && entry.engine !== 'motor') {
        return false;
      }
      return entry.engine === 'motor';
    }) || null
  );
}

export function verifiedStatusBadge(entry, icon) {
  const status = entry.status;
  const map = {
    supported: ['badge', 'checked', 'Supported', 'All 4 verification phases passed for current pairing'],
    example: ['badge sample', 'info', 'Example', 'Deployment/functional checked; accuracy or perf pending or non-recommended'],
    failed: ['badge failed', 'close', 'Failed', 'One or more verification checks failed or audited as fail'],
    untested: ['badge untested', 'info', 'Untested', 'No verification record yet'],
  };
  const [cls, sym, label, title] = map[status] || map.untested;
  const hist = entry.historical
    ? '<span class="badge hist" title="Recorded against an older software pairing">Historical</span>'
    : '';
  return `<span class="${cls}" title="${title}">${icon(sym)}${label}</span>${hist}`;
}

function fmtNum(v, unit = '') {
  if (v === null || v === undefined) return '—';
  return `${Number(v).toLocaleString('en-US', { maximumFractionDigits: 2 })}${unit}`;
}

function fmtPct(v) {
  if (v === null || v === undefined) return '—';
  return `${(Number(v) * 100).toFixed(1)}%`;
}

export function renderVerifiedSection(index, icon, logo) {
  if (!index?.recipes?.length) return '';
  const cards = index.recipes
    .map((entry) => {
      const perf = entry.perf_summary;
      const provider = entry.model.startsWith('Qwen')
        ? '通义千问'
        : entry.model.startsWith('GLM')
          ? '智谱 AI'
          : entry.model.startsWith('MiniMax')
            ? 'MiniMax'
            : 'DeepSeek';
      return `<article class="vCard">
        <div class="vHead">
          ${logo(provider)}
          <div>
            <b>${escapeHtml(entry.model)}</b>
            <code class="vKey">${escapeHtml(entry.id)}</code>
          </div>
          <div class="vBadges">${verifiedStatusBadge(entry, icon)}</div>
        </div>
        <div class="vMeta">
          <span>${icon('chip')}Ascend ${escapeHtml(entry.hardware)} · ${entry.npu_count} NPU</span>
          <span>${icon('layers')}${escapeHtml(entry.engine)} · ${escapeHtml(entry.mode)} · ${escapeHtml(entry.precision.toUpperCase())}</span>
          <span class="vPair" title="Software pairing">${escapeHtml(entry.valid_for_pairing)}</span>
        </div>
        ${
          perf
            ? `<div class="vMetrics">
                <div><small>TTFT P99</small><b>${fmtNum(perf.ttft_p99_ms, ' ms')}</b></div>
                <div><small>TPOT P99</small><b>${fmtNum(perf.tpot_p99_ms, ' ms')}</b></div>
                <div><small>Output</small><b>${fmtNum(perf.output_token_throughput, ' tok/s')}</b></div>
                <div><small>Goodput</small><b>${fmtPct(perf.goodput)}</b></div>
              </div>`
            : ''
        }
        <div class="vFoot">
          <small>${entry.recommended ? 'Recommended tier' : 'Non-recommended probe exemplar'} · Record ${escapeHtml(entry.last_record || 'none')}</small>
          <button type="button" class="vInspect" data-verify-id="${escapeHtml(entry.id)}">Inspect evidence ${icon('right')}</button>
        </div>
      </article>`;
    })
    .join('');

  return `<div class="heading browser vHeading">
      <h2>${icon('checked')}Verified records <small>${index.recipes.length} schema-validated · derived from 4-layer checks</small></h2>
      <a class="vApiLink" href="./models.json" target="_blank" rel="noopener">models.json ${icon('external')}</a>
    </div>
    <div class="vGrid">${cards}</div>`;
}

function verdictPill(v) {
  const cls = v === 'pass' ? 'pass' : v === 'fail' ? 'fail' : 'untested';
  const label = v === 'pass' ? 'PASS' : v === 'fail' ? 'FAIL' : 'UNTESTED';
  return `<span class="vPill ${cls}">${label}</span>`;
}

export async function openVerificationDrawer(recipeId, index, dialogEl, detailEl, icon) {
  const entry = index?.recipes?.find((r) => r.id === recipeId);
  if (!entry) return;

  detailEl.innerHTML = `<div class="vLoading">Loading verification evidence for <code>${escapeHtml(recipeId)}</code>…</div>`;
  dialogEl.classList.add('vDrawer');
  dialogEl.showModal();
  dialogEl.scrollTop = 0;

  const [recipeData, verData] = await Promise.all([
    fetchJsonCached(recipeApiCache, entry.recipe_api),
    fetchJsonCached(verificationApiCache, entry.verification_api),
  ]);

  const tier = recipeData?.tiers?.find((t) => t.id === recipeId);
  if (!verData) {
    detailEl.innerHTML = `<h2>${escapeHtml(entry.model)}</h2><p>No structured verification record found for <code>${escapeHtml(recipeId)}</code>.</p>`;
    return;
  }

  const perfBlock = verData.checks.find((c) => c.phase === 'performance');
  const phasesHtml = verData.checks
    .map((block) => {
      if (block.phase === 'performance') {
        const m = block.metrics;
        return `<section class="vPhase">
          <div class="vPhaseHead"><h4>4. Performance · <code>${escapeHtml(block.workload)}</code></h4>${verdictPill(block.verdict)}</div>
          <table class="vTable">
            <thead><tr><th>Metric</th><th>Avg</th><th>Median</th><th>P99</th></tr></thead>
            <tbody>
              <tr><td>TTFT (ms)</td><td>${fmtNum(m.ttft_ms.avg)}</td><td>${fmtNum(m.ttft_ms.median)}</td><td>${fmtNum(m.ttft_ms.p99)}</td></tr>
              <tr><td>TPOT (ms)</td><td>${fmtNum(m.tpot_ms.avg)}</td><td>${fmtNum(m.tpot_ms.median)}</td><td>${fmtNum(m.tpot_ms.p99)}</td></tr>
              <tr><td>ITL (ms)</td><td>${fmtNum(m.itl_ms.avg)}</td><td>${fmtNum(m.itl_ms.median)}</td><td>${fmtNum(m.itl_ms.p99)}</td></tr>
              <tr><td>E2EL (ms)</td><td>${fmtNum(m.e2el_ms.avg)}</td><td>${fmtNum(m.e2el_ms.median)}</td><td>${fmtNum(m.e2el_ms.p99)}</td></tr>
            </tbody>
          </table>
          <div class="vKv">
            <span>Output: <b>${fmtNum(m.output_token_throughput, ' tok/s')}</b></span>
            <span>Total: <b>${fmtNum(m.total_token_throughput, ' tok/s')}</b></span>
            <span>Req/s: <b>${fmtNum(m.request_throughput)}</b></span>
            <span>Success: <b>${m.success_requests}/${m.total_requests}</b></span>
            <span>Concurrency: <b>${fmtNum(m.concurrency)}</b></span>
            <span>Goodput (per-req): <b>${fmtPct(m.goodput)}</b></span>
          </div>
        </section>`;
      }
      const rows = block.checks
        .map((c) => {
          const extra =
            block.phase === 'accuracy'
              ? `dataset=${escapeHtml(c.dataset.name)} (n=${c.dataset.samples}, score=${c.metrics.score === null ? 'untested' : fmtPct(c.metrics.score)})`
              : [c.feature ? `feature:${escapeHtml(c.feature)}` : '', c.note ? escapeHtml(c.note) : '']
                  .filter(Boolean)
                  .join(' · ');
          return `<li>
            <span><code>${escapeHtml(c.id)}</code>${extra ? `<small>${extra}</small>` : ''}</span>
            ${verdictPill(c.verdict)}
          </li>`;
        })
        .join('');
      const idx = { deployment: '1. Deployment', functional: '2. Functional', accuracy: '3. Accuracy' }[block.phase] || block.phase;
      return `<section class="vPhase">
        <div class="vPhaseHead"><h4>${idx}</h4></div>
        <ul class="vCheckList">${rows}</ul>
      </section>`;
    })
    .join('');

  const env = verData.environment;
  const knownIssuesHtml = tier?.known_issues?.length
    ? `<section class="vPhase">
        <div class="vPhaseHead"><h4>Known issues</h4></div>
        <ul class="vIssues">${tier.known_issues
          .map(
            (k) =>
              `<li><b>${escapeHtml(k.symptom)}</b><p>Root cause: ${escapeHtml(k.root_cause)}</p><p>Workaround: ${escapeHtml(k.workaround)}</p></li>`
          )
          .join('')}</ul>
      </section>`
    : '';

  const artifactYaml = tier?.deploy_artifact?.content
    ? `<details class="vDetails"><summary>Deploy artifact (${escapeHtml(tier.deploy_artifact.type)} · ${escapeHtml(tier.deploy_artifact.path)})</summary><pre><code>${escapeHtml(tier.deploy_artifact.content)}</code></pre></details>`
    : '';

  const untestedNote = verData.verdict_summary?.untested?.length
    ? `<p class="vNotice">Untested items (<code>UNTESTED ≠ pass</code>): ${verData.verdict_summary.untested.map((u) => `<code>${escapeHtml(u)}</code>`).join(', ')}</p>`
    : '';

  detailEl.innerHTML = `
    <div class="vDrawerHead">
      <div>
        <h2>${escapeHtml(entry.model)}</h2>
        <code class="vKey">${escapeHtml(entry.id)}</code>
      </div>
      <div class="vBadges">${verifiedStatusBadge(entry, icon)}</div>
    </div>
    <div class="vSummaryBar">
      <span>Overall: <b>${escapeHtml(verData.verdict_summary?.overall || '—')}</b> (${escapeHtml(verData.verdict_summary?.aggregation || 'worst-first')})</span>
      <span>Pairing: <code>${escapeHtml(entry.valid_for_pairing)}</code></span>
      <span title="${escapeHtml(verData.config_digest)}">Digest: <code>${escapeHtml(verData.config_digest.slice(0, 19))}…</code></span>
      <span>Verified: <b>${escapeHtml(verData.run.timestamp.slice(0, 10))}</b> (${escapeHtml(verData.run.purpose)})</span>
    </div>
    ${untestedNote}
    ${phasesHtml}
    <section class="vPhase">
      <div class="vPhaseHead"><h4>Environment snapshot</h4></div>
      <div class="vKv">
        <span>NPU: <b>Ascend ${escapeHtml(env.npu.model)} × ${env.npu.count} (${escapeHtml(env.npu.interconnect)})</b></span>
        <span>CANN: <code>${escapeHtml(env.stack.cann)}</code></span>
        ${env.stack.motor ? `<span>Motor: <code>${escapeHtml(env.stack.motor)}</code></span>` : ''}
        ${env.stack.vllm_ascend ? `<span>vLLM-Ascend: <code>${escapeHtml(env.stack.vllm_ascend)}</code></span>` : ''}
        <span>Driver: <code>${escapeHtml(env.stack.driver)}</code></span>
        <span>Firmware: <code>${escapeHtml(env.stack.firmware ?? 'null')}</code></span>
        <span>AISBench: <code>${escapeHtml(env.tools.aisbench ?? 'null')}</code></span>
      </div>
    </section>
    ${knownIssuesHtml}
    ${artifactYaml}
    <div class="vDrawerFoot">
      <a href="${escapeHtml(verData.artifacts.artifact_base_url)}" target="_blank" rel="noopener">External artifacts ${icon('external')}</a>
      <a href="./${escapeHtml(entry.verification_api)}" target="_blank" rel="noopener">JSON API ${icon('external')}</a>
      ${perfBlock ? '' : ''}
    </div>
  `;
}
