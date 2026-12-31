import { z } from 'zod';

export const HARDWARE_SERIES = ['A2', 'A3', '950DT', '950PR', '950PR-DT'];
export const UPSTREAM_HARDWARE_PROFILES = [
  'ascend_310p3',
  'ascend_910b',
  'ascend_910b3',
  'ascend_910b4',
  'ascend_910b4_1_4x',
  'ascend_910c',
  'ascend_950dt',
  'ascend_950dt_8x',
  'ascend_950pr',
  'ascend_950pr_8x',
];
const SERIES_ALLOWED_UPSTREAM_PREFIXES = {
  A2: ['ascend_910b'],
  A3: ['ascend_910c'],
  '950DT': ['ascend_950dt'],
  '950PR': ['ascend_950pr'],
  '950PR-DT': ['ascend_950pr', 'ascend_950dt'],
};
export const ENGINE_NAMES = ['motor', 'vllm-ascend', 'sglang'];
export const MODES = ['agg', 'agg-multinode', 'pd-disagg', 'pd-hybrid'];
export const ARTIFACT_TYPES = ['motor-json', 'vllm-serve', 'sglang'];
export const VERIFICATION_STATUS = ['supported', 'example', 'untested', 'failed'];
export const VERIFICATION_PHASES = ['deployment', 'functional', 'accuracy', 'performance'];
export const CHECK_VERDICTS = ['pass', 'fail', 'untested'];

export const FEATURES_VOCAB = [
  'kv_affinity',
  'rate_limit',
  'ha_failover',
  'spec_decode',
  'kv_pooling',
  'kv_tiering',
  'kv_migration',
  'prefix_caching',
  'async_scheduling',
];

export const ENGINE_TO_ARTIFACT_TYPE = {
  motor: 'motor-json',
  'vllm-ascend': 'vllm-serve',
  sglang: 'sglang',
};

const Sha256Schema = z
  .string()
  .regex(/^sha256:[0-9a-f]{64}$/, 'Must be a lowercase sha256:<64 hex chars> digest');

const FeatureSchema = z.enum(FEATURES_VOCAB);
const NonEmptyString = z.string().min(1);
const IsoTimestamp = z.string().datetime({ offset: true });
const HttpsUrl = z.string().url().startsWith('https://', 'Must be an HTTPS URL');

export const ImagesSchema = z
  .object({
    engine: Sha256Schema,
    overlay: Sha256Schema.nullable(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (!Object.prototype.hasOwnProperty.call(val, 'overlay')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['overlay'],
        message: 'images.overlay key must be explicitly present (use null when unused)',
      });
    }
  });

export const ConstraintSchema = z
  .object({
    conflict: z.array(FeatureSchema).min(2),
    reason: NonEmptyString,
    required: NonEmptyString,
  })
  .strict();

export const KnownIssueSchema = z
  .object({
    symptom: NonEmptyString,
    root_cause: NonEmptyString,
    workaround: NonEmptyString,
  })
  .strict();

export const VersionPairingSchema = z
  .object({
    motor: NonEmptyString.optional(),
    vllm_ascend: NonEmptyString.optional(),
    sglang: NonEmptyString.optional(),
    cann: NonEmptyString,
  })
  .strict();

export const RecipeSchema = z
  .object({
    recipe_schema_version: z.literal('0.3'),
    id: z
      .string()
      .regex(
        /^[a-z0-9._-]+\/(a2|a3|950dt|950pr|950pr-dt)\/(motor|vllm-ascend|sglang)\/(agg|agg-multinode|pd-disagg|pd-hybrid)\/[a-z0-9._-]+$/,
        'id must match <model>/<hardware(a2|a3|950dt|950pr|950pr-dt)>/<engine>/<mode>/<precision> in lowercase'
      ),
    config_digest: Sha256Schema.optional(),
    model: z
      .object({
        name: NonEmptyString,
        weights: z
          .object({
            source: NonEmptyString,
            revision: NonEmptyString,
            quant: NonEmptyString,
          })
          .strict(),
        accuracy_baseline: z
          .object({
            reference: z.enum(['model-card', 'gpu-measured']),
            scores: z.record(z.string(), z.number().min(0).max(1)),
          })
          .strict(),
      })
      .strict(),
    hardware: z
      .object({
        series: z.enum(HARDWARE_SERIES),
        npu_count: z.number().int().positive(),
        interconnect: NonEmptyString,
        variant: NonEmptyString.optional(),
        upstream_profile: z.enum(UPSTREAM_HARDWARE_PROFILES).optional(),
      })
      .strict(),
    engine: z
      .object({
        name: z.enum(ENGINE_NAMES),
      })
      .strict(),
    mode: z.enum(MODES),
    precision: NonEmptyString,
    recommended: z.boolean(),
    recommended_reason: z.string().optional(),
    features_enabled: z.array(FeatureSchema),
    constraints: z.array(ConstraintSchema).default([]),
    known_issues: z.array(KnownIssueSchema).default([]),
    version_pairing: VersionPairingSchema,
    deploy_artifact: z
      .object({
        type: z.enum(ARTIFACT_TYPES),
        path: NonEmptyString,
        images: ImagesSchema,
        required_capabilities: z.array(NonEmptyString),
      })
      .strict(),
    verification: z
      .object({
        coverage: z.array(z.enum(VERIFICATION_PHASES)),
        status: z.enum(VERIFICATION_STATUS),
        last_record: NonEmptyString.nullable(),
        valid_for_pairing: NonEmptyString,
      })
      .strict()
      .optional(),
    lifecycle: z
      .object({
        historical: z.boolean(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((recipe, ctx) => {
    // Rule 1: id segments must match hardware / engine / mode / precision
    const [, idHw, idEngine, idMode, idPrecision] = recipe.id.split('/');
    if (idHw !== recipe.hardware.series.toLowerCase()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['id'],
        message: `id hardware segment "${idHw}" does not match hardware.series "${recipe.hardware.series}"`,
      });
    }
    if (idEngine !== recipe.engine.name) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['id'],
        message: `id engine segment "${idEngine}" does not match engine.name "${recipe.engine.name}"`,
      });
    }
    if (idMode !== recipe.mode) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['id'],
        message: `id mode segment "${idMode}" does not match mode "${recipe.mode}"`,
      });
    }
    if (idPrecision !== recipe.precision) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['id'],
        message: `id precision segment "${idPrecision}" does not match precision "${recipe.precision}"`,
      });
    }

    // Rule 2: precision === model.weights.quant
    if (recipe.precision !== recipe.model.weights.quant) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['precision'],
        message: `precision "${recipe.precision}" must equal model.weights.quant "${recipe.model.weights.quant}"`,
      });
    }

    // Rule 5: version_pairing must include engine main version + cann
    if (recipe.engine.name === 'motor') {
      if (!recipe.version_pairing.motor) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['version_pairing', 'motor'],
          message: 'version_pairing.motor is required when engine.name is "motor"',
        });
      }
      if (!recipe.version_pairing.vllm_ascend && !recipe.version_pairing.sglang) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['version_pairing'],
          message: 'version_pairing must include vllm_ascend or sglang alongside motor',
        });
      }
    } else if (recipe.engine.name === 'vllm-ascend' && !recipe.version_pairing.vllm_ascend) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['version_pairing', 'vllm_ascend'],
        message: 'version_pairing.vllm_ascend is required when engine.name is "vllm-ascend"',
      });
    } else if (recipe.engine.name === 'sglang' && !recipe.version_pairing.sglang) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['version_pairing', 'sglang'],
        message: 'version_pairing.sglang is required when engine.name is "sglang"',
      });
    }

    // Rule 6: deploy_artifact.type must match engine.name
    const expectedType = ENGINE_TO_ARTIFACT_TYPE[recipe.engine.name];
    if (recipe.deploy_artifact.type !== expectedType) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['deploy_artifact', 'type'],
        message: `deploy_artifact.type "${recipe.deploy_artifact.type}" does not match engine "${recipe.engine.name}" (expected "${expectedType}")`,
      });
    }

    // Rule 8: recommended === true requires non-empty recommended_reason
    if (recipe.recommended && (!recipe.recommended_reason || !recipe.recommended_reason.trim())) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['recommended_reason'],
        message: 'recommended_reason must be a non-empty string when recommended is true',
      });
    }

    // Rule 4b: upstream_profile (when provided) must belong to the declared hardware.series family
    if (recipe.hardware.upstream_profile) {
      const allowedPrefixes = SERIES_ALLOWED_UPSTREAM_PREFIXES[recipe.hardware.series] ?? [];
      const ok = allowedPrefixes.some((prefix) => recipe.hardware.upstream_profile.startsWith(prefix));
      if (!ok) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['hardware', 'upstream_profile'],
          message: `upstream_profile "${recipe.hardware.upstream_profile}" does not match hardware.series "${recipe.hardware.series}"`,
        });
      }
    }
  });

const LatencyStatSchema = z
  .object({
    avg: z.number().nonnegative(),
    median: z.number().nonnegative(),
    p99: z.number().nonnegative(),
  })
  .strict();

const SimpleCheckItemSchema = z
  .object({
    id: NonEmptyString,
    feature: FeatureSchema.optional(),
    verdict: z.enum(CHECK_VERDICTS),
    evidence: NonEmptyString.nullable().optional(),
    note: z.string().optional(),
  })
  .strict();

const AccuracyCheckItemSchema = z
  .object({
    id: NonEmptyString,
    dataset: z
      .object({
        name: NonEmptyString,
        version: NonEmptyString.nullable(),
        samples: z.number().int().nonnegative(),
      })
      .strict(),
    eval_config_digest: Sha256Schema.nullable(),
    comparable: z.union([z.boolean(), z.literal('unknown')]),
    metrics: z
      .object({
        score: z.number().min(0).max(1).nullable(),
        baseline: z.number().min(0).max(1).nullable(),
        deviation: z.number().min(-1).max(1).nullable(),
      })
      .strict(),
    threshold: z
      .object({
        max_deviation: z.number().min(0).max(1).nullable(),
      })
      .strict(),
    verdict: z.enum(CHECK_VERDICTS),
    evidence: NonEmptyString.nullable().optional(),
  })
  .strict();

const PhaseBlockSchema = z.discriminatedUnion('phase', [
  z
    .object({
      phase: z.literal('deployment'),
      checks: z.array(SimpleCheckItemSchema).min(1),
    })
    .strict(),
  z
    .object({
      phase: z.literal('functional'),
      checks: z.array(SimpleCheckItemSchema).min(1),
    })
    .strict(),
  z
    .object({
      phase: z.literal('accuracy'),
      checks: z.array(AccuracyCheckItemSchema).min(1),
    })
    .strict(),
  z
    .object({
      phase: z.literal('performance'),
      workload: NonEmptyString,
      metrics: z
        .object({
          ttft_ms: LatencyStatSchema,
          tpot_ms: LatencyStatSchema,
          itl_ms: LatencyStatSchema,
          e2el_ms: LatencyStatSchema,
          input_token_throughput: z.number().nonnegative().optional(),
          output_token_throughput: z.number().nonnegative(),
          total_token_throughput: z.number().nonnegative(),
          request_throughput: z.number().nonnegative(),
          total_requests: z.number().int().positive(),
          success_requests: z.number().int().nonnegative(),
          failed_requests: z.number().int().nonnegative(),
          benchmark_duration_s: z.number().positive(),
          concurrency: z.number().positive(),
          max_concurrency: z.number().int().positive().optional(),
          goodput: z.number().min(0).max(1),
        })
        .strict(),
      thresholds: z
        .object({
          ttft_p99_ms: z.number().positive().nullable().optional(),
          tpot_ms: z.number().positive().nullable().optional(),
          itl_ms: z.number().positive().nullable().optional(),
          min_goodput: z.number().min(0).max(1).nullable().optional(),
        })
        .strict(),
      verdict: z.enum(CHECK_VERDICTS),
    })
    .strict(),
]);

export const RecordSchema = z
  .object({
    record_schema_version: z.literal('0.3'),
    record_id: NonEmptyString,
    recipe_id: NonEmptyString,
    config_digest: Sha256Schema,
    run: z
      .object({
        verifier: z
          .object({
            org: NonEmptyString,
            identity: NonEmptyString,
          })
          .strict(),
        timestamp: IsoTimestamp,
        purpose: z.enum(['exemplar', 'regression', 'revalidation']),
        run_id: NonEmptyString,
      })
      .strict(),
    environment: z
      .object({
        npu: z
          .object({
            model: z.enum(HARDWARE_SERIES),
            count: z.number().int().positive(),
            interconnect: NonEmptyString,
          })
          .strict(),
        stack: z
          .object({
            motor: NonEmptyString.nullable().optional(),
            vllm: NonEmptyString.optional(),
            vllm_ascend: NonEmptyString.optional(),
            sglang: NonEmptyString.optional(),
            cann: NonEmptyString,
            driver: NonEmptyString,
            firmware: NonEmptyString.nullable(),
            images: ImagesSchema,
          })
          .strict(),
        weights: z
          .object({
            revision: NonEmptyString,
            quant: NonEmptyString,
          })
          .strict(),
        tools: z
          .object({
            aisbench: NonEmptyString.nullable(),
            inference_perf: NonEmptyString.nullable(),
          })
          .strict(),
      })
      .strict(),
    workload: NonEmptyString,
    checks: z.array(PhaseBlockSchema).min(1),
    verdict_summary: z
      .object({
        aggregation: z.literal('worst-first'),
        untested: z.array(NonEmptyString),
        overall: z.enum(['pass', 'partial', 'fail']),
      })
      .strict()
      .optional(),
    artifacts: z
      .object({
        commands: z.array(
          z
            .object({
              purpose: NonEmptyString,
              argv: z.array(NonEmptyString).min(1),
              expected: NonEmptyString,
            })
            .strict()
        ),
        artifact_base_url: HttpsUrl,
        ci_log_url: HttpsUrl.nullable(),
        raw_log: NonEmptyString,
        tool_output: NonEmptyString.nullable(),
        tool_csv: NonEmptyString.nullable().optional(),
        accuracy_summary: NonEmptyString.nullable().optional(),
        details: NonEmptyString.nullable(),
        details_db: NonEmptyString.nullable().optional(),
        report_ctrf: NonEmptyString.nullable(),
        report: NonEmptyString.nullable(),
      })
      .strict(),
    status_effect: z
      .object({
        promotes_to: z.enum(VERIFICATION_STATUS),
        valid_for_pairing: NonEmptyString,
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((record, ctx) => {
    const seen = new Set();
    for (const block of record.checks) {
      if (seen.has(block.phase)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['checks'],
          message: `Duplicate phase "${block.phase}" in checks`,
        });
      }
      seen.add(block.phase);
    }
  });

export const CorrectionItemSchema = z
  .object({
    workflow_run_id: NonEmptyString,
    recipe_id: NonEmptyString,
    params_sha256: Sha256Schema,
    evidence_url: HttpsUrl,
    original_verdict: z.enum(['pass', 'partial', 'fail']),
    corrected_verdict: z.enum(['pass', 'partial', 'fail']),
    reason: NonEmptyString,
    auditor: z
      .object({
        org: NonEmptyString,
        identity: NonEmptyString,
      })
      .strict(),
    timestamp: IsoTimestamp,
  })
  .strict();

export const CorrectionsSchema = z.array(CorrectionItemSchema);
