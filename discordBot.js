// discordBot.js
const { Client, GatewayIntentBits, AttachmentBuilder } = require('discord.js');
const fs = require('fs');
const path = require('path');
const saveFile = require('./lib/saveFile');
const runProject = require('./lib/sogniProject');
const { renderPath, removeLeftoverPhotos, storePhoto, releasePhoto } = require('./lib/renderFiles');
const { readSize, resize } = require('./lib/openPhoto');
const { convertToStickerPngBuffer } = require('./lib/convertImageToSticker');
const {
  parseStickerPrompt,
  generateStickerBatch,
  removeBackgroundForSticker,
} = require('./lib/stickerModels');
const { takeStickers } = require('./lib/stickerLimits');
const {
  createDailyLimiter,
  runWithSoftTimeout,
  sanitizeImageExtension,
  clip,
  describeError,
  safeUnlink,
} = require('./lib/botGuards');

// A bot can send up to 2000 characters in a message; some people can send 4000.
const MAX_REPEATED_PROMPT = 1800;

const DATA_DIR = process.env.SOGNI_BOT_DATA_DIR || process.cwd();

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

// Load the Discord token from the environment variables
const token = process.env.DISCORD_BOT_TOKEN;

// Video rate limiting (keyed by immutable Discord user ID)
const VIDEO_RATE_LIMIT_PATH = path.join(DATA_DIR, 'videoRateLimitDiscord.json');
const MAX_VIDEOS_PER_DAY = 10;
// Room for any photo of a phone or camera. Discord itself takes files of up to 500 MB.
const MAX_PHOTO_MB = 100;
const videoRateLimiter = createDailyLimiter({
  filePath: VIDEO_RATE_LIMIT_PATH,
  maxPerDay: MAX_VIDEOS_PER_DAY,
  logPrefix: 'Discord Video Counter',
});

function checkVideoRateLimit(userKey) {
  return videoRateLimiter.check(userKey);
}

function incrementVideoCount(userKey, displayLabel) {
  return videoRateLimiter.increment(userKey, displayLabel);
}

/** Count one sticker for the author, or tell them that today's allowance is used up. */
function takeSticker(message, rawPrompt) {
  const { id, username } = message.author;
  const { granted, notice } = takeStickers(`discord:${id}`, username || `user_${id}`, parseStickerPrompt(rawPrompt).modelKey, 1);
  if (notice) message.channel.send(notice);
  return granted > 0;
}

/**
 * Process image for video generation
 * Resizes to 512px max (for faster generation) while maintaining aspect ratio
 * Ensures BOTH dimensions are divisible by 16 and within 480-512 range
 * Returns { buffer, width, height, wasResized }
 */
async function processImageForVideo(imagePath) {
  const MIN_VIDEO_DIMENSION = 480;
  const TARGET_MAX_DIMENSION = 512; // Target 512px for fast generation
  const DIVISIBILITY_REQUIREMENT = 16; // Video dimensions must be divisible by 16

  // Get image metadata to determine original dimensions
  const metadata = await readSize(imagePath);
  let originalWidth = metadata.width;
  let originalHeight = metadata.height;

  let targetWidth = originalWidth;
  let targetHeight = originalHeight;

  // Step 1: Scale to fit within TARGET_MAX (512px) while maintaining aspect ratio
  if (originalWidth > TARGET_MAX_DIMENSION || originalHeight > TARGET_MAX_DIMENSION) {
    const scaleFactor = Math.min(
      TARGET_MAX_DIMENSION / originalWidth,
      TARGET_MAX_DIMENSION / originalHeight
    );

    targetWidth = Math.floor(originalWidth * scaleFactor);
    targetHeight = Math.floor(originalHeight * scaleFactor);
  }

  // Step 2: Ensure BOTH dimensions meet minimum (480px)
  // If either dimension is below 480, scale up the smaller dimension to 480
  if (targetWidth < MIN_VIDEO_DIMENSION || targetHeight < MIN_VIDEO_DIMENSION) {
    // Scale so the smaller dimension becomes exactly 480
    const scaleFactor = Math.max(
      MIN_VIDEO_DIMENSION / targetWidth,
      MIN_VIDEO_DIMENSION / targetHeight
    );

    targetWidth = Math.floor(targetWidth * scaleFactor);
    targetHeight = Math.floor(targetHeight * scaleFactor);
  }

  // Step 3: Ensure dimensions are divisible by 16 - required for video generation
  targetWidth = Math.floor(targetWidth / DIVISIBILITY_REQUIREMENT) * DIVISIBILITY_REQUIREMENT;
  targetHeight = Math.floor(targetHeight / DIVISIBILITY_REQUIREMENT) * DIVISIBILITY_REQUIREMENT;

  // Step 4: Final validation - ensure we still meet minimums after rounding
  // This can happen if we rounded down to a value below the minimum
  if (targetWidth < MIN_VIDEO_DIMENSION) targetWidth = MIN_VIDEO_DIMENSION;
  if (targetHeight < MIN_VIDEO_DIMENSION) targetHeight = MIN_VIDEO_DIMENSION;

  // Step 5: Verify divisibility after adjustment
  if (targetWidth % DIVISIBILITY_REQUIREMENT !== 0) {
    targetWidth = Math.floor(targetWidth / DIVISIBILITY_REQUIREMENT) * DIVISIBILITY_REQUIREMENT;
  }
  if (targetHeight % DIVISIBILITY_REQUIREMENT !== 0) {
    targetHeight = Math.floor(targetHeight / DIVISIBILITY_REQUIREMENT) * DIVISIBILITY_REQUIREMENT;
  }

  console.log(`Processing image: ${originalWidth}x${originalHeight} → ${targetWidth}x${targetHeight} (optimized for speed, divisible by 16)`);

  // Always resize/process the image for consistency
  const imageBuffer = await resize(imagePath, targetWidth, targetHeight);

  return {
    buffer: imageBuffer,
    width: targetWidth,
    height: targetHeight,
    wasResized: (targetWidth !== originalWidth || targetHeight !== originalHeight)
  };
}

// Exponential backoff for Discord (capped at 60 seconds)
let discordRetryCount = 0;
const discordMaxRetries = 1000;
const baseDelayMs = 1000; // 1 second initial delay
const maxBackoffMs = 60000; // 60 second cap
// Discord allows 1,000 logins a day. When it refuses the bot itself, retrying every minute uses
// them up, and then the bot stays locked out for hours after the cause is fixed.
const refusedBackoffMs = 15 * 60 * 1000;

/** How long to wait before the next login. */
function loginBackoffMs(error) {
  const message = String(error?.message);
  if (message.includes('Used disallowed intents')) {
    console.error('Discord refuses the bot: switch on "Message Content Intent" for it in the Discord Developer Portal (Bot page).');
    return refusedBackoffMs;
  }
  if (message.includes('Not enough sessions remaining')) return refusedBackoffMs;
  return Math.min(Math.pow(2, discordRetryCount) * baseDelayMs, maxBackoffMs);
}

function exponentialReconnect(client, error) {
  if (discordRetryCount >= discordMaxRetries) {
    console.error('Max Discord reconnect attempts reached. Exiting in 5s...');
    setTimeout(() => process.exit(1), 5000);
    return;
  }

  const backoffTime = loginBackoffMs(error);
  discordRetryCount++;
  console.warn(`Attempting to reconnect to Discord in ${backoffTime / 1000}s (attempt #${discordRetryCount})...`);

  setTimeout(() => {
    // If you want to fully rebuild the client:
    client.destroy();

    // Create a new client instance
    const newClient = new Client({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent
      ]
    });

    attachEventListeners(newClient);

    newClient.login(token).catch((err) => {
      console.error('Error logging in to Discord on reconnect attempt:', err);
      exponentialReconnect(newClient, err);
    });
  }, backoffTime);
}

function attachEventListeners(client) {
  client.on('warn', console.warn);

  // Handle unknown connection issues or timeouts:
  client.on('error', (error) => {
    console.error('Discord client error:', error);
    // Attempt exponential backoff reconnect
    exponentialReconnect(client);
  });

  client.on('ready', () => {
    console.log(`Discord bot logged in as ${client.user.tag}`);
    // Reset retry count after a successful login
    discordRetryCount = 0;
  });

  client.on('guildCreate', (guild) => {
    console.log(`Joined a new guild: ${guild.name}`);
  });

  client.on('messageCreate', async (message) => {
    if (message.author.bot) return;

    const userId = message.author.id;
    const prefix = '!';
    const userMessage = message.content.trim();

    // Check for attachments
    if (message.attachments.size > 0) {
      // Ignore video attachments completely - don't process them
      const videoAttachment = message.attachments.find(att =>
        att.contentType && att.contentType.startsWith('video/')
      );

      if (videoAttachment) {
        console.log(`Video attachment detected in channel: "${message.channel.name}" - ignoring`);
        return; // Ignore all video uploads
      }

      // Check for image attachments (for image-to-video workflow)
      // Only process images in #sogni-sticker-bot channel
      const imageAttachment = message.attachments.find(att =>
        att.contentType && att.contentType.startsWith('image/')
      );

      if (imageAttachment) {
        // Only handle image uploads in #sogni-sticker-bot channel
        const channelName = message.channel.name;
        console.log(`Image uploaded in channel: "${channelName}"`);

        // Check if channel name contains "sogni-sticker-bot" (handles emoji prefixes)
        if (channelName && channelName.includes('sogni-sticker-bot')) {
          console.log(`Processing image in #sogni-sticker-bot channel`);
          await handleImageAttachment(message, imageAttachment, userId);
          return;
        } else {
          console.log(`Ignoring image upload - not in #sogni-sticker-bot (current: "${channelName}")`);
        }
        // If not in the right channel, ignore the image attachment
        // and continue to process any command if present
      }
    }

    // Check pending image-to-video context BEFORE requiring the command prefix so
    // users can reply with a plain text prompt in the 2-step image-to-video flow.
    const recognizedCommands = ['start', 'help', 'generate', 'imagine', 'video', 'repeat'];
    const pendingContext = userImageContext[userId];
    if (
      pendingContext &&
      !pendingContext.isProcessing &&
      pendingContext.channelId === message.channel.id &&
      userMessage.length > 0
    ) {
      if (userMessage.startsWith(prefix)) {
        const textAfterPrefix = userMessage.slice(prefix.length).trim();
        const commandWord = textAfterPrefix.split(/ +/)[0].toLowerCase();
        if (!recognizedCommands.includes(commandWord)) {
          await handleImageToVideoPrompt(message, userId, textAfterPrefix);
          return;
        }
      } else {
        await handleImageToVideoPrompt(message, userId, userMessage);
        return;
      }
    }

    // If no command prefix and no image attachment, ignore the message
    if (!userMessage.startsWith(prefix)) {
      return;
    }

    const args = userMessage.slice(prefix.length).trim().split(/ +/);
    const command = args.shift().toLowerCase();

    // ---- Handle commands ----
    if (command === 'start') {
      message.channel.send(
        'Good day! I can create stickers and videos for you!\n\n' +
        'Use `!generate [your prompt]` or `!imagine [your prompt]` to create stickers.\n' +
        'Use `!video [your prompt]` to create a 5 second video.\n' +
        '📷 Attach an image with text to create an image-to-video!\n\n' +
        'Type `!help` to see all available commands.'
      );
    }
    else if (command === 'help') {
      message.channel.send(
        'Available commands:\n' +
        '`!start` - Start interaction with the bot.\n' +
        '`!generate [prompt]` - Generate stickers.\n' +
        '`!imagine [prompt]` - Same as !generate.\n' +
        '`!video [prompt]` - Generate a 5 second video.\n' +
        '📷 **Attach image with text** - Create image-to-video.\n' +
        '`!repeat` - Generate more images with your last prompt.\n' +
        '`!help` - Show this help message.'
      );
    }
    // ----- Updated line below: now we check if command is 'generate' OR 'imagine' -----
    else if (command === 'generate' || command === 'imagine') {
      const rawPrompt = args.join(' ');
      const { prompt: cleanedPrompt } = parseStickerPrompt(rawPrompt);
      if (!cleanedPrompt) {
        message.channel.send(
          'Please provide a prompt. Usage: `!generate [your prompt]` or `!imagine [your prompt]`.'
        );
        return;
      }

      if (pendingUsers.has(userId)) {
        message.channel.send('You already have a pending request. Please wait until it’s processed.');
        return;
      }

      if (!takeSticker(message, rawPrompt)) return;

      // Save last prompt (including any opt-in model flags) for this user
      lastPromptByUser[userId] = rawPrompt;

      // Queue request
      requestQueue.push({ userId, channel: message.channel, prompt: rawPrompt });
      pendingUsers.add(userId);

      if (isProcessing) {
        const positionInQueue = requestQueue.findIndex((req) => req.userId === userId) + 1;
        message.channel.send(`Your request is queued. You are number ${positionInQueue} in the queue.`);
      } else {
        message.channel.send(`Generating images for: ${clip(rawPrompt, MAX_REPEATED_PROMPT)}`);
      }

      processNextRequest(sogniRef);
    }
    else if (command === 'video') {
      // Only allow video generation in #sogni-sticker-bot channel
      const channelName = message.channel.name;
      console.log(`!video command used in channel: "${channelName}"`);

      if (!channelName || !channelName.includes('sogni-sticker-bot')) {
        console.log(`Ignoring !video command - not in #sogni-sticker-bot (current: "${channelName}")`);
        message.channel.send('Video generation is only available in the #sogni-sticker-bot channel.');
        return;
      }

      const prompt = args.join(' ');
      if (!prompt) {
        message.channel.send('Please provide a prompt. Usage: `!video [your prompt]`.');
        return;
      }

      if (pendingUsers.has(userId)) {
        message.channel.send('You already have a pending request. Please wait until it\'s processed.');
        return;
      }

      // Check rate limit using immutable Discord user ID
      const rateLimitKey = `discord:${userId}`;
      const username = message.author.username || `user_${message.author.id}`;
      const { allowed } = checkVideoRateLimit(rateLimitKey);

      if (!allowed) {
        message.channel.send(`You've reached your daily limit of ${MAX_VIDEOS_PER_DAY} videos. Please try again tomorrow (resets at UTC midnight).`);
        return;
      }

      // Increment the count
      const remainingAfter = incrementVideoCount(rateLimitKey, username);

      // Queue video request
      requestQueue.push({ userId, channel: message.channel, prompt, isVideo: true, username });
      pendingUsers.add(userId);

      if (isProcessing) {
        const positionInQueue = requestQueue.findIndex((req) => req.userId === userId) + 1;
        const totalInQueue = requestQueue.length;
        message.channel.send(
          `Your video request has been queued! You are position ${positionInQueue} of ${totalInQueue} in the queue.\n` +
          `Your video will be generated once the previous one completes.\n\n` +
          `You have ${remainingAfter} video${remainingAfter === 1 ? '' : 's'} left today!`
        );
      } else {
        message.channel.send(`Generating 5 second video for: ${clip(prompt, MAX_REPEATED_PROMPT)}\n(This can take up to 5 minutes)\n\nYou have ${remainingAfter} video${remainingAfter === 1 ? '' : 's'} left today!`);
      }

      processNextRequest(sogniRef);
    }
    else if (command === 'repeat') {
      // Use the last prompt
      const lastPrompt = lastPromptByUser[userId];
      if (!lastPrompt) {
        message.channel.send('No last prompt found. Please use `!generate [your prompt]` first.');
        return;
      }

      if (pendingUsers.has(userId)) {
        message.channel.send('You already have a pending request. Please wait until it\'s processed.');
        return;
      }

      if (!takeSticker(message, lastPrompt)) return;

      requestQueue.push({ userId, channel: message.channel, prompt: lastPrompt });
      pendingUsers.add(userId);

      if (isProcessing) {
        const positionInQueue = requestQueue.findIndex((req) => req.userId === userId) + 1;
        message.channel.send(`Your repeat request is queued. You are number ${positionInQueue} in the queue.`);
      } else {
        message.channel.send(`Generating images for: ${clip(lastPrompt, MAX_REPEATED_PROMPT)} [repeat]`);
      }

      processNextRequest(sogniRef);
    }
    // Ignore unknown commands
  });
}

// Queue logic
const requestQueue = [];
const pendingUsers = new Set();
let isProcessing = false;
const lastPromptByUser = {};
let sogniRef = null; // store sogni globally in this module

// Image-to-video context tracking
// Structure: { userId: { filePath, timestamp, channelId } }
const userImageContext = {};

/**
 * Handle image attachment for image-to-video workflow
 */
async function handleImageAttachment(message, imageAttachment, userId) {
  try {
    // Check if user already has a pending request
    if (pendingUsers.has(userId)) {
      message.channel.send('⏳ You already have a pending request. Please wait until it completes!');
      return;
    }

    if (imageAttachment.size > MAX_PHOTO_MB * 1024 * 1024) {
      message.channel.send(`📷 That image is too large. Please send one of up to ${MAX_PHOTO_MB} MB.`);
      return;
    }

    // Download the image
    const filePath = renderPath('discord_img2vid', sanitizeImageExtension(imageAttachment.name));
    await saveFile(filePath, imageAttachment.url);

    console.log(`Downloaded image to ${filePath} for user ${userId}`);

    // Check if message has content (could be the prompt)
    const caption = message.content.trim();

    if (caption) {
      // Process immediately with caption as prompt
      console.log(`Image with caption received from user ${userId}: "${caption}"`);

      storePhoto(userImageContext, userId, {
        filePath,
        timestamp: Date.now(),
        channelId: message.channel.id,
        isProcessing: true
      });

      await handleImageToVideoPrompt(message, userId, caption);
    } else {
      // Store context and wait for prompt
      storePhoto(userImageContext, userId, {
        filePath,
        timestamp: Date.now(),
        channelId: message.channel.id,
        isProcessing: false
      });

      message.channel.send(
        '📷 Got your image! What kind of video would you like?\n\n' +
        'Example: "camera pans left" or "zoom in slowly"\n\n' +
        '💡 Tip: You can also attach images with text to skip this step!'
      );
    }
  } catch (error) {
    console.error('Error handling image attachment:', describeError(error));
    message.channel.send('❌ Failed to process your image. Please try again.');
  }
}

/**
 * Handle image-to-video prompt after receiving image
 */
async function handleImageToVideoPrompt(message, userId, promptOverride = null) {
  const context = userImageContext[userId];

  if (!context) {
    console.log(`No image context found for user ${userId}`);
    return;
  }

  const prompt = promptOverride || message.content.trim();
  const username = message.author.username || `user_${userId}`;

  if (!prompt) {
    message.channel.send('❌ Please send a text description for your video.');
    return;
  }

  console.log(`Processing image-to-video for user ${userId} with prompt: "${prompt}"`);

  // Check rate limit using immutable Discord user ID
  const rateLimitKey = `discord:${userId}`;
  const { allowed } = checkVideoRateLimit(rateLimitKey);

  if (!allowed) {
    safeUnlink(context.filePath);
    delete userImageContext[userId];
    message.channel.send(`⏸️ You've reached your daily limit of ${MAX_VIDEOS_PER_DAY} videos. Try again tomorrow!`);
    return;
  }

  // Increment counter
  const remainingAfter = incrementVideoCount(rateLimitKey, username);

  // Mark as processing
  if (userImageContext[userId]) {
    userImageContext[userId].isProcessing = true;
  }

  // Queue video request with image path
  requestQueue.push({
    userId,
    channel: message.channel,
    prompt,
    isVideo: true,
    username,
    imagePath: context.filePath
  });
  pendingUsers.add(userId);

  console.log(`Added image-to-video to queue. Queue length: ${requestQueue.length}`);

  if (isProcessing) {
    const positionInQueue = requestQueue.findIndex((req) => req.userId === userId) + 1;
    const totalInQueue = requestQueue.length;
    message.channel.send(
      `🎬 Added to queue! Position: ${positionInQueue}/${totalInQueue}\n` +
      `You have ${remainingAfter} video${remainingAfter === 1 ? '' : 's'} remaining today.`
    );
  } else {
    message.channel.send(
      `🎬 Creating image-to-video...\n` +
      `You have ${remainingAfter} video${remainingAfter === 1 ? '' : 's'} remaining today.`
    );
  }

  processNextRequest(sogniRef);
}

let contextCleanupTimer = null;

//Start the Discord Bot
function startDiscordBot(sogni) {
  sogniRef = sogni; // store reference for processNextRequest
  removeLeftoverPhotos('discord_img2vid');

  if (!contextCleanupTimer) {
    const CONTEXT_TIMEOUT = 10 * 60 * 1000; // 10 minutes
    contextCleanupTimer = setInterval(() => {
      const now = Date.now();
      let cleanedCount = 0;

      for (const [uid, context] of Object.entries(userImageContext)) {
        if (!context.isProcessing && now - context.timestamp > CONTEXT_TIMEOUT) {
          console.log(
            `Cleaning up stale Discord image context for user ${uid} (age: ${Math.floor((now - context.timestamp) / 1000)}s)`
          );
          safeUnlink(context.filePath);
          delete userImageContext[uid];
          cleanedCount++;
        }
      }

      if (cleanedCount > 0) {
        console.log(`Cleaned up ${cleanedCount} stale Discord image context(s)`);
      }
    }, 5 * 60 * 1000); // Run every 5 minutes
    if (typeof contextCleanupTimer.unref === 'function') {
      contextCleanupTimer.unref();
    }
  }

  // Create the initial client
  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent]
  });

  attachEventListeners(client);

  console.log('Logging in to Discord...');
  client.login(token).catch((err) => {
    console.error('Initial Discord login error:', err);
    exponentialReconnect(client, err);
  });
}

/**
 * Process the next request in the queue
 */
async function processNextRequest(sogni) {
  if (isProcessing) return;
  if (requestQueue.length === 0) return;

  isProcessing = true;

  const { userId, channel, prompt, isVideo, imagePath } = requestQueue.shift();

  // If this is a video request, handle it separately
  if (isVideo) {
    await handleVideoRequest(sogni, channel, prompt, userId, imagePath);
    return;
  }

  // Wrap main request logic
  const handleRequest = async (state) => {
    const { prompt: cleanedPrompt, modelKey, explicitFlag } = parseStickerPrompt(prompt);
    const batchSize = 1; // Discord set to 1 by default here

    const { images } = await generateStickerBatch(sogni, {
      prompt: cleanedPrompt,
      batchSize,
      modelKey,
      explicitFlag,
      maxNsfwRetries: 2,
      signal: state.signal,
      clock: state,
      onAttempt: ({ attempt }) => {
        if (attempt > 1) {
          channel.send(`**Attempt ${attempt}**: Generating...`);
        }
      },
      onNsfwRetry: () => {
        channel.send('No images generated — possibly NSFW filter false positive. Retrying...');
      },
    });

    if (state.isTimedOut()) return;

    // If 0 images returned after all attempts, truly blocked by NSFW
    if (images.length === 0) {
      channel.send('No images were generated (NSFW filter). Please try a safer prompt!');
      return;
    }

    // If fewer images returned, some were removed by NSFW filter
    if (images.length < batchSize) {
      const removedCount = batchSize - images.length;
      channel.send(
        `Generated ${images.length} out of ${batchSize} image(s). ` +
        `${removedCount} was removed by the NSFW filter.`
      );
    }

    // For each image, preserve native alpha or remove background via BiRefNet and send to Discord
    for (let i = 0; i < images.length; i++) {
      if (state.isTimedOut()) return;
      await processImage(sogni, images[i], channel, i);
    }

    if (!state.isTimedOut()) {
      channel.send('Here you go! Right-click / long press to save them!');
    }
  };

  await runWithSoftTimeout({
    timeoutMs: 60000,
    workFn: handleRequest,
    onTimeout: () => {
      console.error('Timeout processing Discord sticker request (60s)');
      channel.send('Your request took too long (over 60 seconds) and was canceled. Please try again.');
    },
    onError: (error) => {
      console.error('Error processing request:', describeError(error));
      if (error && error.message && error.message.includes('Insufficient funds')) {
        channel.send('Sorry, the bot is out of funds. Please request a top-up!');
      } else {
        channel.send('An error occurred while generating your stickers. Please try again.');
      }
    },
    onSettled: () => {
      pendingUsers.delete(userId);
      isProcessing = false;
      processNextRequest(sogni);
    },
  });
}

/**
 * processImage:
 *  - Saves the image
 *  - Preserves native alpha (or removes background via Supernet BiRefNet with local fallback)
 *  - Converts to <=512x512 transparent PNG via sharp and sends to Discord
 *  - Cleans up temporary render files
 */
async function processImage(sogni, imageItem, channel, idx) {
  const imageUrl = typeof imageItem === 'string' ? imageItem : imageItem.url;
  const nativeTransparent = typeof imageItem === 'object' && Boolean(imageItem.nativeTransparent);
  const filePath = renderPath('discord', 'png');
  let bgRemovedFilePath = null;

  try {
    // Save the image file
    await saveFile(filePath, imageUrl);

    let sourceForPng = filePath;
    if (!nativeTransparent) {
      try {
        const bgResult = await removeBackgroundForSticker(sogni, filePath);
        bgRemovedFilePath = bgResult.filePath;
        sourceForPng = bgRemovedFilePath;
      } catch (error) {
        console.error('Error removing background:', describeError(error));
        channel.send('An error occurred while removing the background from an image. Skipping this one.');
        return;
      }
    }

    // Resize to <=512x512 transparent PNG preserving full RGBA alpha
    const imageBuffer = await convertToStickerPngBuffer(sourceForPng);

    // Create an attachment from the buffer
    const attachment = new AttachmentBuilder(imageBuffer, { name: `sogni_sticker_${idx + 1}.png` });

    // Send the attachment
    await channel.send({ files: [attachment] });
  } catch (err) {
    console.error('Error processing image:', describeError(err));
    channel.send('Error occurred while processing an image. Skipping...');
  } finally {
    await Promise.all([safeUnlink(filePath), safeUnlink(bgRemovedFilePath)]);
  }
}

/**
 * Handle video generation request for Discord
 */
async function handleVideoRequest(sogni, channel, prompt, userId, imagePath = null) {
  const performVideoGeneration = async (state) => {
    let videoFilePath = null;
    try {
      // Select the appropriate model based on whether we have an image
      const model = imagePath
        ? 'wan_v2.2-14b-fp8_i2v_lightx2v'  // Image-to-video model (speed variant)
        : 'wan_v2.2-14b-fp8_t2v_lightx2v'; // Text-to-video model (speed variant)

      const fps = 16;
      const frames = 81; // 5 seconds at 16fps (4k+1 frames required by Wan 2.2)

      const projectType = imagePath ? 'image-to-video' : 'text-to-video';
      console.log(`Creating ${projectType} project with model: ${model}, prompt: "${prompt}"`);

      const projectParams = {
        tokenType: 'spark',
        modelId: model,
        positivePrompt: prompt,
        negativePrompt: 'low quality, blurry, distorted',
        stylePrompt: '',
        steps: 4,
        guidance: 1,
        numberOfMedia: 1,
        fps: fps,
        frames: frames,
        network: 'fast',
      };

      // Add reference image for image-to-video workflow
      if (imagePath) {
        console.log(`Processing reference image from ${imagePath}`);

        // Process the image to ensure valid dimensions (480-512, divisible by 2)
        const processedImage = await processImageForVideo(imagePath);

        projectParams.referenceImage = processedImage.buffer;
        projectParams.width = processedImage.width;
        projectParams.height = processedImage.height;

        console.log(`Reference image processed: ${processedImage.width}x${processedImage.height} (${processedImage.buffer.length} bytes)`);
      } else {
        // For text-to-video, use 512x512 for faster generation
        projectParams.width = 512;
        projectParams.height = 512;
        console.log('Using 512x512 for text-to-video (optimized for speed)');
      }

      if (state.isTimedOut()) return;
      const result = await runProject((params) => sogni.createVideoProject(params), projectParams, state.signal, state);
      if (state.isTimedOut()) return;

      console.log(`Video project created: ${result.project.id}`);
      const statusMessage = imagePath
        ? '🎬 Image-to-video project created, waiting for completion...'
        : 'Video project created, waiting for completion...';
      channel.send(statusMessage);

      const videos = result.urls;
      console.log(`Video project ${result.project.id} completed. Received ${videos.length} video(s).`);

      if (videos.length === 0) {
        channel.send('No video was generated. Please try a different prompt!');
        return;
      }

      // Download and send the video
      const videoUrl = videos[0];
      videoFilePath = renderPath('discord_video', 'mp4');

      await saveFile(videoFilePath, videoUrl);
      if (state.isTimedOut()) return;
      console.log(`Saved video to ${videoFilePath}`);

      // Send the video as an attachment
      if (fs.existsSync(videoFilePath)) {
        const attachment = new AttachmentBuilder(videoFilePath, { name: 'sogni_video.mp4' });
        await channel.send({ files: [attachment] });
        channel.send('Here is your video!');
      } else {
        throw new Error(`Video file not found: ${videoFilePath}`);
      }
    } finally {
      await safeUnlink(videoFilePath);
    }
  };

  await runWithSoftTimeout({
    timeoutMs: 360000,
    workFn: performVideoGeneration,
    onTimeout: () => {
      console.error('Timeout performing Discord video generation (6 minutes)');
      channel.send('Your video request took too long (over 6 minutes) and was canceled. Please try again.');
    },
    onError: (error) => {
      console.error('Error performing video generation:', describeError(error));
      if (error && error.message && error.message.includes('Insufficient funds')) {
        channel.send('Sorry, the bot is out of funds for video generation. Please request a top-up!');
      } else {
        channel.send(`Error generating video: ${(error && error.message) || 'Unknown error'}. Please try again.`);
      }
    },
    onSettled: () => {
      if (imagePath) releasePhoto(userImageContext, userId, imagePath);

      pendingUsers.delete(userId);
      isProcessing = false;
      processNextRequest(sogni);
    },
  });
}

module.exports = startDiscordBot;
