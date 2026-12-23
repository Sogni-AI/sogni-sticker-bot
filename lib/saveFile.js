const fs = require('fs');
const path = require('path');
const { pipeline } = require('stream/promises');
const axios = require('axios');

// Enough for a 100 MB photo at 7 Mbit/s. A user's next request waits for this to end.
const DOWNLOAD_TIMEOUT_MS = 2 * 60 * 1000;

/**
 * Save remote URL to local disk using streaming pipeline.
 * Ensures the parent directory exists and cleans up partial files on error.
 * @param {string} filePath
 * @param {string} url
 * @param {number} [timeoutMs] for the whole download
 */
async function saveFile(filePath, url, timeoutMs = DOWNLOAD_TIMEOUT_MS) {
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });

  const signal = AbortSignal.timeout(timeoutMs);
  const response = await axios.get(url, { responseType: 'stream', signal });
  const writer = fs.createWriteStream(filePath);

  try {
    await pipeline(response.data, writer, { signal });
  } catch (error) {
    writer.destroy();
    await fs.promises.unlink(filePath).catch(() => {});
    throw error;
  }
}

module.exports = saveFile;
