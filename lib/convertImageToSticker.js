const sharp = require('sharp');
const fs = require('fs');
const path = require('path');
const removeImageBg = require('./removeImageBg');

const MAX_STICKER_DIMENSION = 512;

/**
 * Check whether an image file already contains at least one transparent pixel (alpha < 255).
 * @param {string|Buffer} input
 * @returns {Promise<boolean>}
 */
async function hasTransparentPixels(input) {
  const meta = await sharp(input).metadata();
  if (!meta.hasAlpha) {
    return false;
  }
  const stats = await sharp(input).stats();
  const alphaChannel = stats.channels[3];
  return Boolean(alphaChannel && alphaChannel.min < 255);
}

function buildStickerOutputPath(filePath, suffix) {
  const dir = path.dirname(filePath);
  const ext = path.extname(filePath);
  const base = path.basename(filePath, ext);
  return path.join(dir, `${base}${suffix}`);
}

/**
 * Convert an already-transparent image (file path or Buffer) to a <=512x512 transparent PNG Buffer
 * suitable for Discord while preserving full RGBA alpha.
 * @param {string|Buffer} input
 * @param {number} [maxDimension=512]
 * @returns {Promise<Buffer>}
 */
async function convertToStickerPngBuffer(input, maxDimension = MAX_STICKER_DIMENSION) {
  let pipeline = sharp(input);
  const meta = await pipeline.metadata();

  if ((meta.width && meta.width > maxDimension) || (meta.height && meta.height > maxDimension)) {
    pipeline = pipeline.resize({
      width: maxDimension,
      height: maxDimension,
      fit: 'inside',
      withoutEnlargement: true,
    });
  }

  return pipeline.ensureAlpha().png().toBuffer();
}

/**
 * Convert an image file into a <=512x512 transparent WebP sticker for Telegram.
 *
 * When `options.alreadyTransparent` is true — or when the input image already contains
 * transparent pixels (e.g., native Ming/Seedream/GPT alpha or BiRefNet cutout) — this
 * bypasses legacy flood-fill background removal (`removeImageBg`) and converts directly
 * via sharp, preserving dark outlines and full RGBA alpha.
 *
 * @param {string} filePath
 * @param {{ alreadyTransparent?: boolean, maxDimension?: number }} [options]
 * @returns {Promise<string>} Path to the generated WebP sticker file
 */
const convertImageToSticker = async (filePath, options = {}) => {
  const { alreadyTransparent, maxDimension = MAX_STICKER_DIMENSION } = options;
  const outputWebpPath = buildStickerOutputPath(filePath, '_sticker.webp');
  let intermediatePngPath = null;

  try {
    console.log(`Processing file for sticker: ${filePath}`);

    const skipBgRemoval =
      alreadyTransparent === true ||
      (alreadyTransparent !== false && (await hasTransparentPixels(filePath)));

    if (skipBgRemoval) {
      let pipeline = sharp(filePath);
      const meta = await pipeline.metadata();

      if ((meta.width && meta.width > maxDimension) || (meta.height && meta.height > maxDimension)) {
        pipeline = pipeline.resize({
          width: maxDimension,
          height: maxDimension,
          fit: 'inside',
          withoutEnlargement: true,
        });
      }

      await pipeline
        .ensureAlpha()
        .webp({
          quality: 100,
          lossless: true,
        })
        .toFile(outputWebpPath);

      console.log(`Sticker created (direct transparent WebP): ${outputWebpPath}`);
      return outputWebpPath;
    }

    // Legacy opaque-input fallback path (preserves backwards compatibility)
    const bgRemovedImage = await removeImageBg(filePath);

    if (bgRemovedImage.bitmap.width > maxDimension || bgRemovedImage.bitmap.height > maxDimension) {
      bgRemovedImage.scaleToFit({ w: maxDimension, h: maxDimension });
    }

    intermediatePngPath = buildStickerOutputPath(filePath, '_sticker.png');
    await bgRemovedImage.write(intermediatePngPath);

    await sharp(intermediatePngPath)
      .ensureAlpha()
      .webp({
        quality: 100,
        lossless: true,
      })
      .toFile(outputWebpPath);

    console.log(`Sticker created: ${outputWebpPath}`);
    return outputWebpPath;
  } catch (error) {
    console.error('Error converting image to sticker:', error);
    throw error;
  } finally {
    if (intermediatePngPath && fs.existsSync(intermediatePngPath)) {
      fs.unlinkSync(intermediatePngPath);
    }
  }
};

convertImageToSticker.convertToStickerPngBuffer = convertToStickerPngBuffer;
convertImageToSticker.hasTransparentPixels = hasTransparentPixels;

module.exports = convertImageToSticker;
