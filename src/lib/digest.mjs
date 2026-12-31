import crypto from 'node:crypto';
import canonicalize from 'canonicalize';

function sortUnique(arr) {
  return [...new Set(arr)].sort();
}

function normalizeNewlines(text) {
  return String(text).replace(/\r\n/g, '\n');
}

/**
 * Compute deterministic top-level config_digest per docs/design/02 §1.4:
 *   sha256(RFC 8785 JCS(canonical input object))
 */
export function computeConfigDigest(recipe, deployArtifactContent) {
  const input = {
    constraints: (recipe.constraints ?? []).map((c) => ({
      conflict: sortUnique(c.conflict),
      reason: c.reason,
      required: c.required,
    })),
    deploy_artifact: {
      content: normalizeNewlines(deployArtifactContent),
      type: recipe.deploy_artifact.type,
    },
    features_enabled: sortUnique(recipe.features_enabled ?? []),
    hardware: {
      interconnect: recipe.hardware.interconnect,
      npu_count: recipe.hardware.npu_count,
      series: recipe.hardware.series,
      ...(recipe.hardware.upstream_profile
        ? { upstream_profile: recipe.hardware.upstream_profile }
        : {}),
      ...(recipe.hardware.variant ? { variant: recipe.hardware.variant } : {}),
    },
    images: {
      engine: recipe.deploy_artifact.images.engine,
      overlay: recipe.deploy_artifact.images.overlay,
    },
    model_weights: {
      quant: recipe.model.weights.quant,
      revision: recipe.model.weights.revision,
    },
    required_capabilities: sortUnique(recipe.deploy_artifact.required_capabilities ?? []),
    version_pairing: { ...recipe.version_pairing },
  };

  const jcs = canonicalize(input);
  if (typeof jcs !== 'string') {
    throw new Error('RFC 8785 JCS canonicalization failed');
  }
  const hash = crypto.createHash('sha256').update(jcs, 'utf8').digest('hex');
  return `sha256:${hash}`;
}

/**
 * Format canonical pairing string per docs/design/02 §1.4:
 *   motor<ver>+vllm-ascend<ver>+cann<ver>
 *   vllm-ascend<ver>+cann<ver>   (single-engine without motor)
 */
export function formatPairing(versionPairing, engineName) {
  const parts = [];
  if (engineName === 'motor' && versionPairing.motor) {
    parts.push(`motor${versionPairing.motor}`);
  }
  if (versionPairing.vllm_ascend) {
    parts.push(`vllm-ascend${versionPairing.vllm_ascend}`);
  }
  if (versionPairing.sglang) {
    parts.push(`sglang${versionPairing.sglang}`);
  }
  parts.push(`cann${versionPairing.cann}`);
  return parts.join('+');
}
