import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';
import YAML from 'yaml';
import { RecipeSchema, RecordSchema, CorrectionsSchema } from '../../src/lib/schema.mjs';
import { computeConfigDigest } from '../../src/lib/digest.mjs';
import {
  deriveRecipeState,
  aggregateModelStatus,
  findMatchingCorrections,
} from '../../src/lib/derive.mjs';

const MODELS_JSON_GZIP_BUDGET_BYTES = 50 * 1024;

function walkFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...walkFiles(full));
    else if (entry.isFile()) results.push(full);
  }
  return results;
}

function writeYaml(filePath, data) {
  const text = YAML.stringify(data, { lineWidth: 120 });
  fs.writeFileSync(filePath, text, 'utf8');
}

function writeJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const text = JSON.stringify(data, null, 2) + '\n';
  fs.writeFileSync(filePath, text, 'utf8');
  return text;
}

export function syncRepoState(rootDir, { writeModelsJson = true } = {}) {
  const recipesDir = path.join(rootDir, 'recipes');
  const verificationDir = path.join(rootDir, 'verification');
  const latestDir = path.join(verificationDir, 'latest');
  const correctionsPath = path.join(verificationDir, 'corrections.json');

  let corrections = [];
  if (fs.existsSync(correctionsPath)) {
    const raw = JSON.parse(fs.readFileSync(correctionsPath, 'utf8'));
    corrections = CorrectionsSchema.parse(raw);
  }

  // Load latest records
  const latestRecords = new Map();
  for (const file of walkFiles(latestDir)) {
    if (path.basename(file) !== 'record.yaml') continue;
    const raw = YAML.parse(fs.readFileSync(file, 'utf8'));
    const record = RecordSchema.parse(raw);
    latestRecords.set(record.recipe_id, { record, file });
  }

  const recipeFiles = walkFiles(recipesDir)
    .filter((f) => path.basename(f) === 'recipe.yaml')
    .sort();

  const indexEntries = [];
  const modelRecStatuses = new Map();
  const modelDetailBuckets = new Map();
  const verificationApiPayloads = new Map();

  for (const file of recipeFiles) {
    const raw = YAML.parse(fs.readFileSync(file, 'utf8'));
    const recipe = RecipeSchema.parse(raw);
    const modelSlug = recipe.id.split('/')[0];

    const artifactPath = path.resolve(path.dirname(file), recipe.deploy_artifact.path);
    if (!fs.existsSync(artifactPath)) {
      throw new Error(`Missing deploy_artifact "${recipe.deploy_artifact.path}" for ${recipe.id}`);
    }
    const artifactContent = fs.readFileSync(artifactPath, 'utf8').replace(/\r\n/g, '\n');
    const configDigest = computeConfigDigest(recipe, artifactContent);

    const recordEntry = latestRecords.get(recipe.id);
    const derived = deriveRecipeState(
      recipe,
      configDigest,
      recordEntry?.record ?? null,
      corrections
    );

    // Update recipe.yaml derived fields
    const updatedRecipe = {
      ...raw,
      config_digest: configDigest,
      verification: derived.verification,
      lifecycle: derived.lifecycle,
    };
    writeYaml(file, updatedRecipe);

    // Update record.yaml derived fields
    let perfSummary = null;
    if (recordEntry && derived.recordDerived) {
      const { record, file: recordFile } = recordEntry;
      const rawRecord = YAML.parse(fs.readFileSync(recordFile, 'utf8'));
      const updatedRecord = {
        ...rawRecord,
        verdict_summary: derived.recordDerived.verdict_summary,
        status_effect: derived.recordDerived.status_effect,
      };
      writeYaml(recordFile, updatedRecord);

      const perfBlock = record.checks.find((b) => b.phase === 'performance');
      if (perfBlock) {
        perfSummary = {
          ttft_p99_ms: perfBlock.metrics.ttft_ms.p99,
          tpot_p99_ms: perfBlock.metrics.tpot_ms.p99,
          output_token_throughput: perfBlock.metrics.output_token_throughput,
          goodput: perfBlock.metrics.goodput,
        };
      }

      // Tier 3 JSON: /api/verification/<recipe-id>.json (lazy-loaded evidence drawer)
      verificationApiPayloads.set(recipe.id, {
        schema_version: '0.3',
        recipe_id: recipe.id,
        record_id: record.record_id,
        config_digest: record.config_digest,
        current_recipe_digest: configDigest,
        historical: derived.lifecycle.historical,
        run: record.run,
        environment: record.environment,
        workload: record.workload,
        checks: record.checks,
        verdict_summary: derived.recordDerived.verdict_summary,
        status_effect: derived.recordDerived.status_effect,
        artifacts: record.artifacts,
        corrections: findMatchingCorrections(record, corrections),
      });
    }

    if (recipe.recommended) {
      const list = modelRecStatuses.get(recipe.model.name) ?? [];
      list.push(derived.verification.status);
      modelRecStatuses.set(recipe.model.name, list);
    }

    // Tier 2 JSON: /api/recipes/<model-slug>.json
    if (!modelDetailBuckets.has(modelSlug)) {
      modelDetailBuckets.set(modelSlug, {
        schema_version: '0.3',
        model_slug: modelSlug,
        model: recipe.model.name,
        accuracy_baseline: recipe.model.accuracy_baseline,
        tiers: [],
      });
    }
    modelDetailBuckets.get(modelSlug).tiers.push({
      id: recipe.id,
      config_digest: configDigest,
      hardware: recipe.hardware,
      engine: recipe.engine.name,
      mode: recipe.mode,
      precision: recipe.precision,
      recommended: recipe.recommended,
      recommended_reason: recipe.recommended_reason ?? null,
      features_enabled: recipe.features_enabled,
      constraints: recipe.constraints,
      known_issues: recipe.known_issues,
      version_pairing: recipe.version_pairing,
      deploy_artifact: {
        type: recipe.deploy_artifact.type,
        path: recipe.deploy_artifact.path,
        images: recipe.deploy_artifact.images,
        required_capabilities: recipe.deploy_artifact.required_capabilities,
        content: artifactContent,
      },
      verification: derived.verification,
      lifecycle: derived.lifecycle,
      perf_summary: perfSummary,
      verification_api: recordEntry ? `api/verification/${recipe.id}.json` : null,
    });

    // Tier 1 JSON: /models.json (lightweight index; no commands, no checks[], no known_issues)
    indexEntries.push({
      id: recipe.id,
      model_slug: modelSlug,
      model: recipe.model.name,
      hardware: recipe.hardware.series,
      ...(recipe.hardware.upstream_profile
        ? { upstream_profile: recipe.hardware.upstream_profile }
        : {}),
      npu_count: recipe.hardware.npu_count,
      engine: recipe.engine.name,
      mode: recipe.mode,
      precision: recipe.precision,
      recommended: recipe.recommended,
      features_enabled: recipe.features_enabled,
      version_pairing: recipe.version_pairing,
      valid_for_pairing: derived.verification.valid_for_pairing,
      status: derived.verification.status,
      historical: derived.lifecycle.historical,
      last_record: derived.verification.last_record,
      perf_summary: perfSummary,
      recipe_api: `api/recipes/${modelSlug}.json`,
      verification_api: recordEntry ? `api/verification/${recipe.id}.json` : null,
    });
  }

  const modelsSummary = {};
  for (const [modelName, statuses] of modelRecStatuses.entries()) {
    modelsSummary[modelName] = aggregateModelStatus(statuses);
  }

  let modelsJsonGzipBytes = 0;
  let apiFilesWritten = 0;
  if (writeModelsJson) {
    const payload = {
      schema_version: '0.3',
      models_status: modelsSummary,
      recipes: indexEntries,
    };
    const jsonText = JSON.stringify(payload, null, 2) + '\n';
    modelsJsonGzipBytes = zlib.gzipSync(Buffer.from(jsonText, 'utf8')).length;
    if (modelsJsonGzipBytes > MODELS_JSON_GZIP_BUDGET_BYTES) {
      throw new Error(
        `models.json gzipped size (${modelsJsonGzipBytes} B) exceeds 50 KB budget (${MODELS_JSON_GZIP_BUDGET_BYTES} B)`
      );
    }
    fs.writeFileSync(path.join(rootDir, 'models.json'), jsonText, 'utf8');

    // Rebuild clean api/ tree so deleted recipes don't leave stale JSON shards
    const apiDir = path.join(rootDir, 'api');
    fs.rmSync(apiDir, { recursive: true, force: true });

    for (const [slug, detail] of modelDetailBuckets.entries()) {
      writeJson(path.join(apiDir, 'recipes', `${slug}.json`), detail);
      apiFilesWritten++;
    }
    for (const [recipeId, verPayload] of verificationApiPayloads.entries()) {
      writeJson(path.join(apiDir, 'verification', ...recipeId.split('/')) + '.json', verPayload);
      apiFilesWritten++;
    }
  }

  return {
    syncedRecipes: recipeFiles.length,
    syncedRecords: latestRecords.size,
    modelsJsonGzipBytes,
    apiFilesWritten,
  };
}

function parseArgs(argv) {
  let root = process.cwd();
  let writeModelsJson = true;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--root' && argv[i + 1]) root = path.resolve(argv[++i]);
    if (argv[i] === '--no-models-json') writeModelsJson = false;
  }
  return { root, writeModelsJson };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { root, writeModelsJson } = parseArgs(process.argv.slice(2));
  const res = syncRepoState(root, { writeModelsJson });
  console.log(
    `Synced ${res.syncedRecipes} recipe(s), ${res.syncedRecords} latest record(s)` +
      (writeModelsJson
        ? `, models.json (${res.modelsJsonGzipBytes} B gzip), ${res.apiFilesWritten} api shard(s)`
        : '')
  );
}
