const sharp = require('sharp');

/** Opens one photo for openPhoto.js, in a process that ends when it takes more memory than it may. */

const maxBytes = Number(process.argv[2]);
const stop = () => process.kill(process.pid, 'SIGKILL');
setInterval(() => {
  if (process.memoryUsage.rss() > maxBytes) stop();
}, 5); // some photos take 200 MB more within 20 ms
process.once('disconnect', stop); // the bot has ended

const jobs = {
  async readSize(filePath) {
    const { width, height } = await sharp(filePath).metadata();
    return { width, height };
  },
  resize: (filePath, width, height) =>
    sharp(filePath).resize(width, height, { fit: 'inside', withoutEnlargement: false }).toBuffer(),
};

process.once('message', async ({ job, args }) => {
  try {
    process.send({ result: await jobs[job](...args) });
  } catch ({ message }) {
    process.send({ error: message });
  }
});
