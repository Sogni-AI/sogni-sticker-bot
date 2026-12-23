const { randomUUID } = require('crypto');
const fs = require('fs');
const path = require('path');
const { safeUnlink } = require('./botGuards');

/** A new file in the renders folder. Several people can be served in the same millisecond. */
function renderPath(prefix, extension) {
  return path.join(process.cwd(), 'renders', `${prefix}_${Date.now()}_${randomUUID()}.${extension}`);
}

/** Photos wait for their prompt in memory, so nobody can use those that an earlier run left behind. */
function removeLeftoverPhotos(prefix) {
  const dir = path.join(process.cwd(), 'renders');
  if (!fs.existsSync(dir)) return;
  const photos = fs.readdirSync(dir).filter((name) => name.startsWith(`${prefix}_`));
  for (const name of photos) fs.rmSync(path.join(dir, name), { force: true });
  if (photos.length > 0) console.log(`Removed ${photos.length} photo(s) of an earlier run`);
}

/** Keep the newest photo of a user. The one before it goes, unless a video is being made from it. */
function storePhoto(photos, userId, photo) {
  const previous = photos[userId];
  if (previous && !previous.isProcessing) safeUnlink(previous.filePath);
  photos[userId] = photo;
}

/** Delete the photo of a finished video. One that arrived in the meantime stays. */
function releasePhoto(photos, userId, filePath) {
  safeUnlink(filePath);
  if (photos[userId]?.filePath === filePath) delete photos[userId];
}

module.exports = { renderPath, removeLeftoverPhotos, storePhoto, releasePhoto };
