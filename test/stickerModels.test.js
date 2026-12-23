const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { mkdtemp, rm } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const convertImageToSticker = require('../lib/convertImageToSticker');
const { convertToStickerPngBuffer } = convertImageToSticker;
const {
  BIREFNET_MODEL_ID,
  parseStickerPrompt,
  resolveDefaultStickerModel,
  buildStickerImageParams,
  buildBiRefNetParams,
  shouldFallbackToFlux,
  generateStickerBatch,
  removeBackgroundForSticker,
} = require('../lib/stickerModels');

test('parseStickerPrompt resolves default model, STICKER_MODEL env, and opt-in prompt flags', () => {
  assert.deepEqual(parseStickerPrompt('cute Shiba Inu', {}), {
    prompt: 'cute Shiba Inu',
    modelKey: 'ming',
    explicitFlag: false,
  });

  assert.equal(resolveDefaultStickerModel({ STICKER_MODEL: 'seedream' }), 'seedream');
  assert.equal(resolveDefaultStickerModel({ STICKER_MODEL: 'GPT' }), 'gpt');
  assert.equal(resolveDefaultStickerModel({ STICKER_MODEL: 'flux' }), 'flux');
  assert.equal(resolveDefaultStickerModel({ STICKER_MODEL: 'unknown' }), 'ming');

  assert.deepEqual(parseStickerPrompt('--seedream glowing crystal dragon', {}), {
    prompt: 'glowing crystal dragon',
    modelKey: 'seedream',
    explicitFlag: true,
  });

  assert.deepEqual(parseStickerPrompt('happy red panda --gpt', {}), {
    prompt: 'happy red panda',
    modelKey: 'gpt',
    explicitFlag: true,
  });

  assert.deepEqual(parseStickerPrompt('retro arcade --flux robot', { STICKER_MODEL: 'seedream' }), {
    prompt: 'retro arcade robot',
    modelKey: 'flux',
    explicitFlag: true,
  });
});

test('buildStickerImageParams constructs exact Ming Image 0.2 Design payload without negativePrompt', () => {
  const { params, modelKey, nativeTransparent } = buildStickerImageParams({
    prompt: 'smiling avocado',
    modelKey: 'ming',
    numberOfMedia: 3,
  });

  assert.equal(modelKey, 'ming');
  assert.equal(nativeTransparent, true);
  assert.equal(params.modelId, 'ming_image_02_design_int8_convrot');
  assert.equal(params.transparentBackground, true);
  assert.equal(params.outputFormat, 'png');
  assert.equal(params.width, 512);
  assert.equal(params.height, 512);
  assert.equal(params.steps, 12);
  assert.equal(params.guidance, 1);
  assert.equal(params.sampler, 'euler');
  assert.equal(params.scheduler, 'simple');
  assert.equal(params.numberOfMedia, 3);
  assert.equal(Object.prototype.hasOwnProperty.call(params, 'negativePrompt'), false);
  assert.doesNotMatch(params.stylePrompt, /green screen/i);
});

test('buildStickerImageParams constructs exact Seedream 5.5 transparent 1024x1024 payload', () => {
  const { params, modelKey, nativeTransparent } = buildStickerImageParams({
    prompt: 'cyberpunk cat',
    modelKey: 'seedream',
    numberOfMedia: 2,
  });

  assert.equal(modelKey, 'seedream');
  assert.equal(nativeTransparent, true);
  assert.equal(params.modelId, 'seedream-5-5');
  assert.equal(params.seedreamBackground, 'transparent');
  assert.equal(params.outputFormat, 'png');
  assert.equal(params.width, 1024);
  assert.equal(params.height, 1024);
  assert.equal(params.numberOfMedia, 2);
  assert.equal(Object.prototype.hasOwnProperty.call(params, 'negativePrompt'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(params, 'transparentBackground'), false);
  assert.doesNotMatch(params.stylePrompt, /green screen/i);
});

test('buildStickerImageParams constructs exact GPT Image 2.6 Flare transparent 1024x1024 payload', () => {
  const { params, modelKey, nativeTransparent } = buildStickerImageParams({
    prompt: 'sleepy sloth',
    modelKey: 'gpt',
    numberOfMedia: 1,
  });

  assert.equal(modelKey, 'gpt');
  assert.equal(nativeTransparent, true);
  assert.equal(params.modelId, 'gpt-image-2.6-flare');
  assert.equal(params.gptImageBackground, 'transparent');
  assert.equal(params.gptImageQuality, 'medium');
  assert.equal(params.outputFormat, 'png');
  assert.equal(params.width, 1024);
  assert.equal(params.height, 1024);
  assert.equal(Object.prototype.hasOwnProperty.call(params, 'negativePrompt'), false);
  assert.doesNotMatch(params.stylePrompt, /green screen/i);
});

test('buildStickerImageParams constructs Flux fallback payload with clean white background (no green screen)', () => {
  const { params, modelKey, nativeTransparent } = buildStickerImageParams({
    prompt: 'space frog',
    modelKey: 'flux',
    numberOfMedia: 1,
  });

  assert.equal(modelKey, 'flux');
  assert.equal(nativeTransparent, false);
  assert.equal(params.modelId, 'flux1-schnell-fp8');
  assert.equal(params.width, 512);
  assert.equal(params.height, 512);
  assert.equal(params.steps, 4);
  assert.equal(params.guidance, 1);
  assert.equal(params.outputFormat, 'png');
  assert.match(params.stylePrompt, /plain white background/i);
  assert.doesNotMatch(params.stylePrompt, /green screen/i);
  assert.equal(typeof params.negativePrompt, 'string');
});

test('buildBiRefNetParams constructs exact Supernet BiRefNet payload with applyMask: true', () => {
  const imageBuffer = Buffer.from([1, 2, 3, 4]);
  const params = buildBiRefNetParams({ imageBuffer });

  assert.deepEqual(params, {
    tokenType: 'spark',
    network: 'fast',
    modelId: BIREFNET_MODEL_ID,
    positivePrompt: '',
    startingImage: imageBuffer,
    applyMask: true,
    outputFormat: 'png',
    numberOfMedia: 1,
  });
});

test('shouldFallbackToFlux triggers on unavailable workers/timeout/model errors but NOT on auth or funds errors', () => {
  assert.equal(shouldFallbackToFlux('ming', new Error('No workers available for model')), true);
  assert.equal(shouldFallbackToFlux('ming', new Error('Project timed out')), true);
  assert.equal(shouldFallbackToFlux('ming', new Error('Model ming_image_02_design_int8_convrot not found')), true);

  assert.equal(shouldFallbackToFlux('ming', new Error('Insufficient funds to run project')), false);
  assert.equal(shouldFallbackToFlux('ming', Object.assign(new Error('Unauthorized'), { status: 401 })), false);
  assert.equal(shouldFallbackToFlux('ming', Object.assign(new Error('Forbidden'), { statusCode: 403 })), false);
  assert.equal(
    shouldFallbackToFlux('ming', Object.assign(new Error('Invalid token'), { payload: { errorCode: 107 } })),
    false
  );
  assert.equal(shouldFallbackToFlux('ming', new Error('WebSocket not connected')), false);
  assert.equal(shouldFallbackToFlux('seedream', new Error('No workers available')), false);
});

const finishedProject = (id, urls) => ({ project: { id, waitForCompletion: async () => urls } });

test('generateStickerBatch falls back from default Ming to Flux on worker failure and requests only remaining count on NSFW retry', async () => {
  const calls = [];
  const fakeSogni = {
    async createImageProject(params) {
      calls.push(params);
      if (calls.length === 1) {
        throw new Error('No workers available for ming_image_02_design_int8_convrot');
      }
      if (calls.length === 2) {
        // Return 2 out of 5 images (3 removed by NSFW)
        return finishedProject('p-flux-1', ['https://cdn/1.png', 'https://cdn/2.png']);
      }
      // Second attempt should only ask for the remaining 3!
      return finishedProject('p-flux-2', ['https://cdn/3.png', 'https://cdn/4.png', 'https://cdn/5.png']);
    },
  };

  let fallbackTriggered = false;
  const result = await generateStickerBatch(fakeSogni, {
    prompt: 'happy dinosaur',
    batchSize: 5,
    modelKey: 'ming',
    explicitFlag: false,
    signal: new AbortController().signal,
    onFallback: () => {
      fallbackTriggered = true;
    },
  });

  assert.equal(fallbackTriggered, true);
  assert.equal(result.fellBackToFlux, true);
  assert.equal(result.modelKey, 'flux');
  assert.equal(result.images.length, 5);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].modelId, 'ming_image_02_design_int8_convrot');
  assert.equal(calls[0].numberOfMedia, 5);
  assert.equal(calls[1].modelId, 'flux1-schnell-fp8');
  assert.equal(calls[1].numberOfMedia, 5);
  assert.equal(calls[2].modelId, 'flux1-schnell-fp8');
  assert.equal(calls[2].numberOfMedia, 3);
  assert.equal(result.images.every((img) => img.nativeTransparent === false), true);
});

test('generateStickerBatch does NOT fall back on Insufficient funds', async () => {
  const calls = [];
  const fakeSogni = {
    async createImageProject(params) {
      calls.push(params);
      throw new Error('Insufficient funds');
    },
  };

  await assert.rejects(
    generateStickerBatch(fakeSogni, {
      prompt: 'happy cat',
      batchSize: 1,
      modelKey: 'ming',
      signal: new AbortController().signal,
    }),
    /Insufficient funds/
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].modelId, 'ming_image_02_design_int8_convrot');
});

test('removeBackgroundForSticker calls Supernet BiRefNet first and falls back to local remover only on BiRefNet failure', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sogni-birefnet-test-'));
  try {
    const inputPath = path.join(dir, 'input.png');
    await sharp({
      create: { width: 16, height: 16, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } },
    })
      .png()
      .toFile(inputPath);

    // 1. Success path: BiRefNet succeeds, local fallback is NOT called
    let birefnetPayload = null;
    let localCalled = false;
    const savedCalls = [];
    const okSogni = {
      async createImageProject(params) {
        birefnetPayload = params;
        return { imageUrls: ['https://cdn/birefnet-cutout.png'] };
      },
    };

    const okResult = await removeBackgroundForSticker(okSogni, inputPath, {
      saveFileFn: async (dest, url) => {
        savedCalls.push({ dest, url });
        fs.copyFileSync(inputPath, dest);
      },
      removeImageBgFallback: async () => {
        localCalled = true;
        throw new Error('should not be called');
      },
    });

    assert.equal(okResult.method, 'birefnet');
    assert.equal(localCalled, false);
    assert.equal(birefnetPayload.modelId, BIREFNET_MODEL_ID);
    assert.equal(birefnetPayload.applyMask, true);
    assert.equal(birefnetPayload.positivePrompt, '');
    assert.equal(Buffer.isBuffer(birefnetPayload.startingImage), true);
    assert.equal(savedCalls.length, 1);
    assert.equal(savedCalls[0].url, 'https://cdn/birefnet-cutout.png');

    // 2. Failure path: BiRefNet throws, local fallback IS called
    const failSogni = {
      async createImageProject() {
        throw new Error('BiRefNet worker unavailable');
      },
    };
    const fallbackResult = await removeBackgroundForSticker(failSogni, inputPath, {
      removeImageBgFallback: async () => {
        localCalled = true;
        return {
          async write(dest) {
            fs.copyFileSync(inputPath, dest);
          },
        };
      },
    });

    assert.equal(fallbackResult.method, 'local');
    assert.equal(localCalled, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('PNG->WebP and PNG->PNG conversion preserves pure black outline pixels adjacent to transparent edges', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sogni-alpha-test-'));
  try {
    // Construct a 64x64 transparent PNG with:
    // - Outer border (x < 16 or x >= 48 or y < 16 or y >= 48): transparent (0, 0, 0, 0)
    // - Black cartoon outline ring right next to transparent edges: pure black (0, 0, 0, 255)
    // - Inner fill: bright yellow (255, 220, 0, 255)
    const width = 64;
    const height = 64;
    const pixels = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        const inSticker = x >= 16 && x < 48 && y >= 16 && y < 48;
        const inCenter = x >= 20 && x < 44 && y >= 20 && y < 44;
        if (!inSticker) {
          pixels[i] = 0;
          pixels[i + 1] = 0;
          pixels[i + 2] = 0;
          pixels[i + 3] = 0;
        } else if (!inCenter) {
          // Pure black outline directly touching transparent pixels!
          pixels[i] = 0;
          pixels[i + 1] = 0;
          pixels[i + 2] = 0;
          pixels[i + 3] = 255;
        } else {
          pixels[i] = 255;
          pixels[i + 1] = 220;
          pixels[i + 2] = 0;
          pixels[i + 3] = 255;
        }
      }
    }

    const inputPath = path.join(dir, 'transparent_black_outline.png');
    await sharp(pixels, { raw: { width, height, channels: 4 } }).png().toFile(inputPath);

    // Test both explicit alreadyTransparent: true AND auto-detected transparency (no option)
    for (const opts of [{ alreadyTransparent: true }, {}]) {
      const webpPath = await convertImageToSticker(inputPath, opts);
      const meta = await sharp(webpPath).metadata();
      assert.equal(meta.format, 'webp');
      assert.equal(meta.hasAlpha, true);
      assert.equal(meta.width, 64);
      assert.equal(meta.height, 64);

      const { data } = await sharp(webpPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      // Corner must remain transparent
      assert.equal(data[3], 0);
      // Black outline pixel at (16, 16) right next to transparent (15, 16) MUST remain opaque black!
      const outlineIdx = (16 * width + 16) * 4;
      assert.deepEqual([...data.subarray(outlineIdx, outlineIdx + 4)], [0, 0, 0, 255]);
      // Inner yellow fill at (32, 32)
      const centerIdx = (32 * width + 32) * 4;
      assert.deepEqual([...data.subarray(centerIdx, centerIdx + 4)], [255, 220, 0, 255]);
    }

    // Test 1024x1024 -> 512x512 transparent PNG buffer conversion (Discord Seedream/GPT path)
    const bigPngPath = path.join(dir, 'big_transparent.png');
    await sharp(pixels, { raw: { width, height, channels: 4 } })
      .resize(1024, 1024, { kernel: 'nearest' })
      .png()
      .toFile(bigPngPath);

    const discordPng = await convertToStickerPngBuffer(bigPngPath);
    const discordMeta = await sharp(discordPng).metadata();
    assert.equal(discordMeta.format, 'png');
    assert.equal(discordMeta.width, 512);
    assert.equal(discordMeta.height, 512);
    assert.equal(discordMeta.hasAlpha, true);

    const { data: dData } = await sharp(discordPng).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.equal(dData[3], 0);
    // Outline at 16/64 * 512 = 128..159 -> pixel (140, 140) must be opaque black
    const dOutlineIdx = (140 * 512 + 140) * 4;
    assert.deepEqual([...dData.subarray(dOutlineIdx, dOutlineIdx + 4)], [0, 0, 0, 255]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
