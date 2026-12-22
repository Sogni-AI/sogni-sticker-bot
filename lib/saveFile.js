const fs = require('fs');
const path = require('path');
const { pipeline } = require('stream/promises');
const axios = require('axios');

/**
 * Save remote URL to local disk using streaming pipeline.
 * Ensures the parent directory exists and cleans up partial files on error.
 * @param {string} filePath
 * @param {string} url
 * @param {object} [axiosOptions]
 */
async function saveFile(filePath, url, axiosOptions = {}) {
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });

  const response = await axios.get(url, { responseType: 'stream', ...axiosOptions });
  const writer = fs.createWriteStream(filePath);

  try {
    await pipeline(response.data, writer);
  } catch (error) {
    writer.destroy();
    await fs.promises.unlink(filePath).catch(() => {});
    throw error;
  }
}

module.exports = saveFile;
