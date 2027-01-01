const fs = require('fs');
const path = require('path');
const saveFile = require('./saveFile');
const runProject = require('./sogniProject');
const removeImageBgOriginal = require('./removeImageBgOriginal');

const BIREFNET_MODEL_ID = 'birefnet_image_background_removal_fp16';

const TRANSPARENT_STYLE_PROMPT =
  'One big die-cut sticker, thin white border, clean cartoon illustration';

const FLUX_STYLE_PROMPT =
  'One big die-cut sticker, thin white border, clean cartoon illustration, centered on a clean plain white background';

const FLUX_NEGATIVE_PROMPT =
  'Pencil, pen, hands, malformation, bad anatomy, bad hands, missing fingers, cropped, low quality, bad quality, jpeg artifacts, watermark';

const DEFAULT_STICKER_MODEL = 'ming';

const STICKER_MODELS = Object.freeze({
  ming: Object.freeze({
    key: 'ming',
    modelId: 'ming_image_02_design_int8_convrot',
    nativeTransparent: true,
    width: 512,
    height: 512,
    steps: 12,
    guidance: 1,
    sampler: 'euler',
    scheduler: 'simple',
    outputFormat: 'png',
    transparentBackground: true,
    stylePrompt: TRANSPARENT_STYLE_PROMPT,
  }),
  seedream: Object.freeze({
    key: 'seedream',
    modelId: 'seedream-5-5',
    vendor: true,
    nativeTransparent: true,
    width: 1024,
    height: 1024,
    outputFormat: 'png',
    seedreamBackground: 'transparent',
    stylePrompt: TRANSPARENT_STYLE_PROMPT,
  }),
  gpt: Object.freeze({
    key: 'gpt',
    modelId: 'gpt-image-2.6-flare',
    vendor: true,
    nativeTransparent: true,
    width: 1024,
    height: 1024,
    outputFormat: 'png',
    gptImageBackground: 'transparent',
    gptImageQuality: 'medium',
    stylePrompt: TRANSPARENT_STYLE_PROMPT,
  }),
  flux: Object.freeze({
    key: 'flux',
    modelId: 'flux1-schnell-fp8',
    nativeTransparent: false,
    width: 512,
    height: 512,
    steps: 4,
    guidance: 1,
    outputFormat: 'png',
    stylePrompt: FLUX_STYLE_PROMPT,
    negativePrompt: FLUX_NEGATIVE_PROMPT,
  }),
});

const MODEL_FLAGS = Object.freeze({
  '--ming': 'ming',
  '--seedream': 'seedream',
  '--gpt': 'gpt',
  '--flux': 'flux',
});

/**
 * Resolve the configured default sticker model from environment (`STICKER_MODEL`).
 * Defaults to `'ming'` when unset or unrecognized.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {'ming'|'seedream'|'gpt'|'flux'}
 */
function resolveDefaultStickerModel(env = process.env) {
  const configured = String(env.STICKER_MODEL || '').trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(STICKER_MODELS, configured)) {
    return configured;
  }
  return DEFAULT_STICKER_MODEL;
}

/**
 * Parse opt-in model flags (`--seedream`, `--gpt`, `--flux`, `--ming`) from a prompt string.
 * @param {string} rawPrompt
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ prompt: string, modelKey: 'ming'|'seedream'|'gpt'|'flux', explicitFlag: boolean }}
 */
function parseStickerPrompt(rawPrompt, env = process.env) {
  const tokens = String(rawPrompt || '').trim().split(/\s+/).filter(Boolean);
  let selectedModel = null;
  const keptTokens = [];

  for (const token of tokens) {
    const mapped = MODEL_FLAGS[token.toLowerCase()];
    if (mapped) {
      selectedModel = mapped;
    } else {
      keptTokens.push(token);
    }
  }

  return {
    prompt: keptTokens.join(' '),
    modelKey: selectedModel || resolveDefaultStickerModel(env),
    explicitFlag: selectedModel !== null,
  };
}

/**
 * Build the `sogni.createImageProject` parameter payload for a sticker model.
 * @param {{ prompt: string, modelKey?: string, numberOfMedia?: number, tokenType?: string, network?: string }} options
 * @returns {{ params: object, modelKey: string, nativeTransparent: boolean }}
 */
function buildStickerImageParams({
  prompt,
  modelKey = DEFAULT_STICKER_MODEL,
  numberOfMedia = 1,
  tokenType = 'spark',
  network = 'fast',
}) {
  const spec = STICKER_MODELS[modelKey] || STICKER_MODELS[DEFAULT_STICKER_MODEL];

  const params = {
    tokenType,
    network,
    modelId: spec.modelId,
    positivePrompt: prompt,
    stylePrompt: spec.stylePrompt,
    numberOfMedia,
    sizePreset: 'custom',
    width: spec.width,
    height: spec.height,
    outputFormat: spec.outputFormat,
  };

  if (spec.key === 'ming') {
    params.transparentBackground = true;
    params.steps = spec.steps;
    params.guidance = spec.guidance;
    params.sampler = spec.sampler;
    params.scheduler = spec.scheduler;
  } else if (spec.key === 'seedream') {
    params.seedreamBackground = spec.seedreamBackground;
  } else if (spec.key === 'gpt') {
    params.gptImageBackground = spec.gptImageBackground;
    params.gptImageQuality = spec.gptImageQuality;
  } else if (spec.key === 'flux') {
    params.negativePrompt = spec.negativePrompt;
    params.steps = spec.steps;
    params.guidance = spec.guidance;
  }

  return {
    params,
    modelKey: spec.key,
    nativeTransparent: spec.nativeTransparent,
  };
}

/**
 * Build the `sogni.createImageProject` payload for Supernet BiRefNet background removal.
 * @param {{ imageBuffer: Buffer, tokenType?: string, network?: string }} options
 */
function buildBiRefNetParams({ imageBuffer, tokenType = 'spark', network = 'fast' }) {
  return {
    tokenType,
    network,
    modelId: BIREFNET_MODEL_ID,
    positivePrompt: '',
    startingImage: imageBuffer,
    applyMask: true,
    outputFormat: 'png',
    numberOfMedia: 1,
  };
}

/**
 * Returns true if an error is an auth/funds/connection-fatal failure that should NOT
 * trigger an automatic fallback from Ming to Flux+BiRefNet.
 * @param {any} error
 * @returns {boolean}
 */
function isNonFallbackError(error) {
  if (!error) return false;
  const status = error.status ?? error.statusCode ?? error.originalStatusCode ?? error.cause?.status;
  if (status === 401 || status === 403) return true;
  if (error.payload && error.payload.errorCode === 107) return true;
  if (error.name === 'SogniAuthenticationError' || error.code === 'AUTHENTICATION_ERROR') {
    return true;
  }

  const message = String(error.message || '');
  if (/insufficient\s+(funds|balance|credits)/i.test(message)) return true;
  if (/invalid\s+token|unauthorized|authentication\s+failed/i.test(message)) return true;
  if (/websocket\s+not\s+connected/i.test(message)) return true;

  return false;
}

/**
 * Whether default `ming` should automatically fall back to `flux` + BiRefNet on `error`.
 * @param {string} modelKey
 * @param {any} error
 * @param {boolean} [explicitFlag=false]
 */
function shouldFallbackToFlux(modelKey, error, explicitFlag = false) {
  return modelKey === 'ming' && !explicitFlag && !isNonFallbackError(error);
}

/**
 * Generate a batch of sticker image URLs with:
 *  - NSFW retry requesting ONLY `batchSize - allImages.length` remaining images
 *  - Automatic `ming` -> `flux` fallback when default Ming fails due to unavailable
 *    workers or model error (never on insufficient funds or auth failure).
 *  - Cancelling the running project once `signal` aborts.
 *  - Telling `clock` when a project waits in line and when it renders.
 *
 * @param {object} sogni
 * @param {object} options
 * @returns {Promise<{ images: Array<{ url: string, nativeTransparent: boolean }>, modelKey: string, fellBackToFlux: boolean }>}
 */
async function generateStickerBatch(
  sogni,
  {
    prompt,
    batchSize = 1,
    modelKey = resolveDefaultStickerModel(),
    explicitFlag = false,
    maxNsfwRetries = 2,
    signal,
    clock,
    onAttempt,
    onNsfwRetry,
    onFallback,
  }
) {
  let activeModelKey = modelKey;
  let fellBackToFlux = false;
  const allImages = [];
  const create = (params) => sogni.createImageProject(params);

  for (let attempt = 1; attempt <= maxNsfwRetries; attempt++) {
    if (signal.aborted) break;

    const remaining = batchSize - allImages.length;
    if (remaining <= 0) break;

    let built = buildStickerImageParams({
      prompt,
      modelKey: activeModelKey,
      numberOfMedia: remaining,
    });

    let result;
    try {
      result = await runProject(create, built.params, signal, clock);
    } catch (error) {
      if (signal.aborted) break;
      if (shouldFallbackToFlux(activeModelKey, error, explicitFlag)) {
        console.warn(
          `Ming sticker generation failed (${error.message || error}); falling back to flux + BiRefNet`
        );
        activeModelKey = 'flux';
        fellBackToFlux = true;
        if (typeof onFallback === 'function') {
          onFallback(error);
        }
        built = buildStickerImageParams({
          prompt,
          modelKey: activeModelKey,
          numberOfMedia: remaining,
        });
        result = await runProject(create, built.params, signal, clock);
      } else {
        throw error;
      }
    }

    if (signal.aborted) break;

    const attemptUrls = result.urls;
    const needed = batchSize - allImages.length;
    for (const url of attemptUrls.slice(0, needed)) {
      allImages.push({
        url,
        nativeTransparent: built.nativeTransparent,
      });
    }

    if (typeof onAttempt === 'function') {
      onAttempt({
        attempt,
        projectId: result.project.id,
        modelKey: activeModelKey,
        receivedCount: attemptUrls.length,
        totalCount: allImages.length,
        batchSize,
      });
    }

    if (allImages.length >= batchSize) {
      break;
    }

    if (attemptUrls.length === 0 && attempt < maxNsfwRetries && typeof onNsfwRetry === 'function') {
      onNsfwRetry(attempt);
    }
  }

  return {
    images: allImages,
    modelKey: activeModelKey,
    fellBackToFlux,
  };
}

/**
 * Remove background from a non-transparent sticker image via Supernet BiRefNet,
 * falling back to local `removeImageBgOriginal` only if BiRefNet fails.
 *
 * @param {object} sogni
 * @param {string} filePath
 * @param {{ saveFileFn?: Function, removeImageBgFallback?: Function }} [deps]
 * @returns {Promise<{ filePath: string, method: 'birefnet'|'local' }>}
 */
async function removeBackgroundForSticker(
  sogni,
  filePath,
  { saveFileFn = saveFile, removeImageBgFallback = removeImageBgOriginal } = {}
) {
  const dir = path.dirname(filePath);
  const ext = path.extname(filePath);
  const base = path.basename(filePath, ext);
  const bgRemovedFilePath = path.join(dir, `${base}_nobg.png`);

  try {
    const imageBuffer = await fs.promises.readFile(filePath);
    const result = await sogni.createImageProject(buildBiRefNetParams({ imageBuffer }));
    const birefnetUrl = result?.imageUrls?.[0];
    if (!birefnetUrl) {
      throw new Error('BiRefNet returned no image URLs');
    }
    await saveFileFn(bgRemovedFilePath, birefnetUrl);
    return { filePath: bgRemovedFilePath, method: 'birefnet' };
  } catch (error) {
    console.warn(
      `Supernet BiRefNet background removal failed (${error.message || error}); falling back to local removeImageBgOriginal`
    );
    const stickerImage = await removeImageBgFallback(filePath);
    await stickerImage.write(bgRemovedFilePath);
    return { filePath: bgRemovedFilePath, method: 'local' };
  }
}

module.exports = {
  BIREFNET_MODEL_ID,
  DEFAULT_STICKER_MODEL,
  TRANSPARENT_STYLE_PROMPT,
  FLUX_STYLE_PROMPT,
  FLUX_NEGATIVE_PROMPT,
  STICKER_MODELS,
  resolveDefaultStickerModel,
  parseStickerPrompt,
  buildStickerImageParams,
  buildBiRefNetParams,
  isNonFallbackError,
  shouldFallbackToFlux,
  generateStickerBatch,
  removeBackgroundForSticker,
};
