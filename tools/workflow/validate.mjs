import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import YAML from 'yaml';
import { RecipeSchema, RecordSchema, CorrectionsSchema } from '../../src/lib/schema.mjs';
import { computeConfigDigest } from '../../src/lib/digest.mjs';
import { deriveRecipeState } from '../../src/lib/derive.mjs';

const MAX_FILE_BYTES = 512 * 1024;
const FORBIDDEN_SUFFIXES = [
  '.jsonl',
  '.jsonl.gz',
  '.db',
  '.db.gz',
  '.h5',
  '.log',
  '.tar',
  '.tar.gz',
];

function walkFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

function toPosixRel(root, filePath) {
  return path.relative(root, filePath).split(path.sep).join('/');
}

function deepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function parseYamlFile(filePath) {
  return YAML.parse(fs.readFileSync(filePath, 'utf8'));
}

function extractParallelInt(content, keys) {
  for (const key of keys) {
    const yamlMatch = content.match(new RegExp(`(?:^|\\n)\\s*["']?${key}["']?\\s*:\\s*(\\d+)\\b`, 'i'));
    if (yamlMatch) return Number(yamlMatch[1]);
    const flagMatch = content.match(new RegExp(`--${key}(?:=|\\s+)["']?(\\d+)\\b`, 'i'));
    if (flagMatch) return Number(flagMatch[1]);
  }
  return 1;
}

/**
 * Rule 10: Ascend deploy artifact static sanity checks (inspired by upstream ascend-checks.mjs)
 */
export function checkAscendArtifactSanity(recipe, artifactContent, relLabel) {
  const issues = [];
  if (/%%\/?CONFIG:/i.test(artifactContent)) {
    issues.push(
      `[ascend-check] ${relLabel}: legacy %%CONFIG:...%% string macro is forbidden in structured deploy_artifact`
    );
  }
  if (/\bvllm\/vllm-openai\s*:/i.test(artifactContent) || /\bnvcr\.io\/nvidia\//i.test(artifactContent)) {
    issues.push(
      `[ascend-check] ${relLabel}: known NVIDIA/CUDA container image leaked into Ascend deploy_artifact`
    );
  }
  if (/\bdownload\.pytorch\.org\/whl\/cu\d+/i.test(artifactContent)) {
    issues.push(
      `[ascend-check] ${relLabel}: CUDA PyTorch wheel index leaked into Ascend deploy_artifact`
    );
  }
  if (/\bFLASHINFER\b/.test(artifactContent)) {
    issues.push(
      `[ascend-check] ${relLabel}: CUDA-only FLASHINFER backend leaked into Ascend deploy_artifact`
    );
  }
  if (/\bVLLM_(?:USE_)?DEEP_GEMM(?:_WARMUP)?\b/.test(artifactContent)) {
    issues.push(
      `[ascend-check] ${relLabel}: CUDA-only DeepGEMM environment variable leaked into Ascend deploy_artifact`
    );
  }
  if (recipe.mode === 'agg') {
    const tp = extractParallelInt(artifactContent, ['tensor-parallel-size', 'tensor_parallel_size']);
    const dp = extractParallelInt(artifactContent, ['data-parallel-size', 'data_parallel_size']);
    const pp = extractParallelInt(artifactContent, ['pipeline-parallel-size', 'pipeline_parallel_size']);
    const total = tp * dp * pp;
    if (total > recipe.hardware.npu_count) {
      issues.push(
        `[ascend-check] ${relLabel}: single-node parallel size TP(${tp})×DP(${dp})×PP(${pp})=${total} exceeds hardware.npu_count (${recipe.hardware.npu_count})`
      );
    }
  }
  return issues;
}

export function validateRepo(rootDir) {
  const errors = [];
  const recipesDir = path.join(rootDir, 'recipes');
  const verificationDir = path.join(rootDir, 'verification');
  const latestDir = path.join(verificationDir, 'latest');
  const releasesDir = path.join(verificationDir, 'releases');
  const correctionsPath = path.join(verificationDir, 'corrections.json');

  // 1. Git anti-bloat gate (03 §3.2)
  for (const scanDir of [recipesDir, verificationDir]) {
    for (const file of walkFiles(scanDir)) {
      const rel = toPosixRel(rootDir, file);
      const lower = rel.toLowerCase();
      for (const suffix of FORBIDDEN_SUFFIXES) {
        if (lower.endsWith(suffix)) {
          errors.push(`[anti-bloat] Forbidden artifact file in Git repo: ${rel}`);
        }
      }
      const stat = fs.statSync(file);
      if (stat.size > MAX_FILE_BYTES) {
        errors.push(
          `[anti-bloat] File exceeds 512 KB limit (${Math.round(stat.size / 1024)} KB): ${rel}`
        );
      }
    }
  }

  // 2. Validate corrections.json
  let corrections = [];
  if (fs.existsSync(correctionsPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(correctionsPath, 'utf8'));
      const parsed = CorrectionsSchema.safeParse(raw);
      if (!parsed.success) {
        errors.push(
          `[corrections] verification/corrections.json invalid: ${parsed.error.issues
            .map((i) => `${i.path.join('.')}: ${i.message}`)
            .join('; ')}`
        );
      } else {
        corrections = parsed.data;
      }
    } catch (err) {
      errors.push(`[corrections] Failed to parse verification/corrections.json: ${err.message}`);
    }
  }

  // 3. Load & validate all verification/latest/**/record.yaml
  const latestRecords = new Map();
  for (const file of walkFiles(latestDir)) {
    if (path.basename(file) !== 'record.yaml') continue;
    const rel = toPosixRel(latestDir, file);
    const expectedRecipeId = path.dirname(rel).split(path.sep).join('/');
    let raw;
    try {
      raw = parseYamlFile(file);
    } catch (err) {
      errors.push(`[record] YAML parse error in verification/latest/${rel}: ${err.message}`);
      continue;
    }
    const parsed = RecordSchema.safeParse(raw);
    if (!parsed.success) {
      errors.push(
        `[record] verification/latest/${rel}: ${parsed.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ')}`
      );
      continue;
    }
    const record = parsed.data;
    if (record.recipe_id !== expectedRecipeId) {
      errors.push(
        `[record] verification/latest/${rel}: recipe_id "${record.recipe_id}" does not match path "${expectedRecipeId}"`
      );
    }
    latestRecords.set(record.recipe_id, { record, file });
  }

  // 4. Validate verification/releases/**/record.yaml (schema + path check)
  for (const file of walkFiles(releasesDir)) {
    if (path.basename(file) !== 'record.yaml') continue;
    const rel = toPosixRel(releasesDir, file);
    const parts = rel.split('/');
    // <valid_for_pairing>/<model>/<hw>/<engine>/<mode>/<precision>/record.yaml
    if (parts.length !== 7) {
      errors.push(
        `[release-record] verification/releases/${rel}: expected <pairing>/<5-dim-id>/record.yaml`
      );
      continue;
    }
    const expectedRecipeId = parts.slice(1, 6).join('/');
    try {
      const raw = parseYamlFile(file);
      const parsed = RecordSchema.safeParse(raw);
      if (!parsed.success) {
        errors.push(
          `[release-record] verification/releases/${rel}: ${parsed.error.issues
            .map((i) => `${i.path.join('.')}: ${i.message}`)
            .join('; ')}`
        );
      } else if (parsed.data.recipe_id !== expectedRecipeId) {
        errors.push(
          `[release-record] verification/releases/${rel}: recipe_id "${parsed.data.recipe_id}" does not match path "${expectedRecipeId}"`
        );
      }
    } catch (err) {
      errors.push(`[release-record] YAML parse error in verification/releases/${rel}: ${err.message}`);
    }
  }

  // 5. Validate all recipes/**/recipe.yaml + interlock with config_digest & derived state
  const recipeFiles = walkFiles(recipesDir).filter((f) => path.basename(f) === 'recipe.yaml');
  const seenIds = new Set();

  for (const file of recipeFiles) {
    const rel = toPosixRel(recipesDir, file);
    const expectedId = path.dirname(rel).split(path.sep).join('/');
    let raw;
    try {
      raw = parseYamlFile(file);
    } catch (err) {
      errors.push(`[recipe] YAML parse error in recipes/${rel}: ${err.message}`);
      continue;
    }

    const parsed = RecipeSchema.safeParse(raw);
    if (!parsed.success) {
      errors.push(
        `[recipe] recipes/${rel}: ${parsed.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ')}`
      );
      continue;
    }

    const recipe = parsed.data;
    // Rule 1: id === directory path
    if (recipe.id !== expectedId) {
      errors.push(
        `[recipe] recipes/${rel}: id "${recipe.id}" does not match directory path "${expectedId}"`
      );
    }
    if (seenIds.has(recipe.id)) {
      errors.push(`[recipe] Duplicate recipe id: ${recipe.id}`);
    }
    seenIds.add(recipe.id);

    // Check deploy_artifact.path exists
    const artifactPath = path.resolve(path.dirname(file), recipe.deploy_artifact.path);
    if (!fs.existsSync(artifactPath)) {
      errors.push(
        `[recipe] recipes/${rel}: deploy_artifact.path "${recipe.deploy_artifact.path}" not found`
      );
      continue;
    }

    // Rule 6: config_digest must match computed RFC 8785 JCS digest
    const artifactContent = fs.readFileSync(artifactPath, 'utf8');
    errors.push(
      ...checkAscendArtifactSanity(
        recipe,
        artifactContent,
        `recipes/${path.dirname(rel).split(path.sep).join('/')}/${recipe.deploy_artifact.path}`
      )
    );
    const expectedDigest = computeConfigDigest(recipe, artifactContent);
    if (recipe.config_digest !== expectedDigest) {
      errors.push(
        `[recipe] recipes/${rel}: config_digest mismatch (got "${recipe.config_digest ?? '<missing>'}", expected "${expectedDigest}"). Run "npm run recipe:sync".`
      );
    }

    // Rule 7: verification.* and lifecycle.historical must match derived state
    const recordEntry = latestRecords.get(recipe.id);
    const derived = deriveRecipeState(
      recipe,
      expectedDigest,
      recordEntry?.record ?? null,
      corrections
    );

    if (!deepEqual(recipe.verification, derived.verification)) {
      errors.push(
        `[recipe] recipes/${rel}: verification is out of sync or hand-edited (expected ${JSON.stringify(derived.verification)}). Run "npm run recipe:sync".`
      );
    }
    if (!deepEqual(recipe.lifecycle, derived.lifecycle)) {
      errors.push(
        `[recipe] recipes/${rel}: lifecycle is out of sync or hand-edited (expected ${JSON.stringify(derived.lifecycle)}). Run "npm run recipe:sync".`
      );
    }

    if (recordEntry && derived.recordDerived) {
      const { record } = recordEntry;
      if (!deepEqual(record.verdict_summary, derived.recordDerived.verdict_summary)) {
        errors.push(
          `[record] verification/latest/${recipe.id}/record.yaml: verdict_summary mismatch (expected ${JSON.stringify(derived.recordDerived.verdict_summary)}). Run "npm run recipe:sync".`
        );
      }
      if (!deepEqual(record.status_effect, derived.recordDerived.status_effect)) {
        errors.push(
          `[record] verification/latest/${recipe.id}/record.yaml: status_effect mismatch (expected ${JSON.stringify(derived.recordDerived.status_effect)}). Run "npm run recipe:sync".`
        );
      }
    }
  }

  // Ensure no orphan latest record without a matching recipe
  for (const recipeId of latestRecords.keys()) {
    if (!seenIds.has(recipeId)) {
      errors.push(
        `[record] verification/latest/${recipeId}/record.yaml has no matching recipes/${recipeId}/recipe.yaml`
      );
    }
  }

  return {
    ok: errors.length === 0,
    recipeCount: recipeFiles.length,
    recordCount: latestRecords.size,
    correctionCount: corrections.length,
    errors,
  };
}

function parseArgs(argv) {
  let root = process.cwd();
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--root' && argv[i + 1]) {
      root = path.resolve(argv[++i]);
    }
  }
  return { root };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { root } = parseArgs(process.argv.slice(2));
  const res = validateRepo(root);
  if (!res.ok) {
    console.error(`Validation FAILED (${res.errors.length} error(s)):`);
    for (const e of res.errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  console.log(
    `Validation PASSED: ${res.recipeCount} recipe(s), ${res.recordCount} latest record(s), ${res.correctionCount} correction(s).`
  );
}
