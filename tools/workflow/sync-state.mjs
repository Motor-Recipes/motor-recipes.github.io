import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';
import YAML from 'yaml';
import { RecipeSchema, RecordSchema, CorrectionsSchema } from '../../src/lib/schema.mjs';
import { computeConfigDigest } from '../../src/lib/digest.mjs';
import { deriveRecipeState, aggregateModelStatus } from '../../src/lib/derive.mjs';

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

  for (const file of recipeFiles) {
    const raw = YAML.parse(fs.readFileSync(file, 'utf8'));
    const recipe = RecipeSchema.parse(raw);

    const artifactPath = path.resolve(path.dirname(file), recipe.deploy_artifact.path);
    if (!fs.existsSync(artifactPath)) {
      throw new Error(`Missing deploy_artifact "${recipe.deploy_artifact.path}" for ${recipe.id}`);
    }
    const artifactContent = fs.readFileSync(artifactPath, 'utf8');
    const configDigest = computeConfigDigest(recipe, artifactContent);

    const recordEntry = latestRecords.get(recipe.id);
    const derived = deriveRecipeState(
      recipe,
      configDigest,
      recordEntry?.record ?? null,
      corrections
    );

    // Update recipe.yaml derived fields in canonical order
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
    }

    if (recipe.recommended) {
      const list = modelRecStatuses.get(recipe.model.name) ?? [];
      list.push(derived.verification.status);
      modelRecStatuses.set(recipe.model.name, list);
    }

    // Lightweight /models.json entry (03 §2.3: no commands, no checks[], no known_issues)
    indexEntries.push({
      id: recipe.id,
      model: recipe.model.name,
      hardware: recipe.hardware.series,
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
    });
  }

  const modelsSummary = {};
  for (const [modelName, statuses] of modelRecStatuses.entries()) {
    modelsSummary[modelName] = aggregateModelStatus(statuses);
  }

  let modelsJsonGzipBytes = 0;
  if (writeModelsJson) {
    const payload = {
      schema_version: '0.3',
      generated_at: new Date().toISOString(),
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
  }

  return {
    syncedRecipes: recipeFiles.length,
    syncedRecords: latestRecords.size,
    modelsJsonGzipBytes,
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
      (writeModelsJson ? `, models.json (${res.modelsJsonGzipBytes} B gzip)` : '')
  );
}
