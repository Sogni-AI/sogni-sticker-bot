const path = require('path');
const { createDailyLimiter } = require('./botGuards');
const { STICKER_MODELS } = require('./stickerModels');

// An image from a vendor model costs about as much as a video, so it gets the same allowance.
const MAX_STICKERS_PER_DAY = 1000;
const MAX_VENDOR_STICKERS_PER_DAY = 10;

const filePath = path.join(process.env.SOGNI_BOT_DATA_DIR || process.cwd(), 'stickerRateLimit.json');
const stickers = createDailyLimiter({ filePath, maxPerDay: MAX_STICKERS_PER_DAY, logPrefix: 'Sticker Counter' });
const vendorStickers = createDailyLimiter({
  filePath,
  maxPerDay: MAX_VENDOR_STICKERS_PER_DAY,
  logPrefix: 'Vendor Sticker Counter',
});

/**
 * Count stickers against a user's allowance for today.
 * @returns {{ granted: number, notice: string|null }} How many of `wanted` can be made now, and
 *   what to tell the user when that is not all of them.
 */
function takeStickers(userKey, displayLabel, modelKey, wanted) {
  const vendorKey = STICKER_MODELS[modelKey].vendor ? `${userKey}:vendor` : null;
  const left = stickers.check(userKey).remaining;
  const vendorLeft = vendorKey ? vendorStickers.check(vendorKey).remaining : Infinity;
  const granted = Math.min(wanted, left, vendorLeft);

  if (granted > 0) {
    stickers.increment(userKey, displayLabel, granted);
    if (vendorKey) vendorStickers.increment(vendorKey, displayLabel, granted);
  }

  if (granted === wanted) return { granted, notice: null };
  if (granted > 0) {
    return { granted, notice: `You have ${granted} of these left today, so I will make ${granted} instead of ${wanted}.` };
  }
  return {
    granted,
    notice: left > 0
      ? `You've reached your daily limit of ${MAX_VENDOR_STICKERS_PER_DAY} Seedream and GPT Image stickers. ` +
        'Add --ming to your prompt for the standard model, or try again tomorrow (resets at UTC midnight).'
      : `You've reached your daily limit of ${MAX_STICKERS_PER_DAY} stickers. ` +
        'Please try again tomorrow (resets at UTC midnight).',
  };
}

module.exports = { MAX_STICKERS_PER_DAY, MAX_VENDOR_STICKERS_PER_DAY, takeStickers };
