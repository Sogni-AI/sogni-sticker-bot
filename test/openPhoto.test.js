const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const sharp = require('sharp');
const { startDiscord } = require('./support/bots');

const files = {};

let bot;
before(async () => {
  bot = await startDiscord();
  bot.telegram.respond = (req, res, name) => {
    if (!files[name]) return false;
    res.end(files[name]);
    return true;
  };
});
after(() => bot.close());

/** Each photo comes from a person of its own, with a prompt. */
const send = (name, photo) => {
  files[name] = photo;
  bot.send({ user: name, text: 'zoom in', image: { name, size: photo.length, url: `${bot.url}/media/${name}` } });
};

const flat = (width, height) => sharp({
  create: { width, height, channels: 4, background: { r: 114, g: 101, b: 190, alpha: 0.5 } },
});

test('makes a video from every kind of photo', async () => {
  const from = bot.sogni.projects.length;
  const photos = {
    'photo.png': await flat(1200, 900).png().toBuffer(),
    'photo.jpg': await flat(1200, 900).jpeg().toBuffer(),
    'progressive.jpg': await flat(1200, 900).jpeg({ progressive: true }).toBuffer(),
    'photo.webp': await flat(1200, 900).webp().toBuffer(),
    'photo.gif': await flat(1200, 900).gif().toBuffer(),
    'photo.avif': await flat(1200, 900).avif().toBuffer(),
    'scan.tif': await flat(1200, 900).tiff().toBuffer(),
    'phone.jpg': await flat(16320, 12240).jpeg({ optimiseCoding: false }).toBuffer(), // 200 megapixels
  };
  for (const [name, photo] of Object.entries(photos)) {
    send(name, photo);
    await bot.saw(name, 'Here is your video!');
  }

  const projects = bot.sogni.projects.slice(from);
  assert.equal(projects.length, 8);
  for (const { params } of projects) {
    assert.deepEqual([params.width, params.height], [640, 480]);
    const { width, height } = await sharp(params.referenceImage).metadata();
    assert.deepEqual([width, height], [640, 480]);
  }
});

test('says why a file cannot be opened', async () => {
  send('text.png', Buffer.from('no picture'));
  await bot.saw('text.png', 'Error generating video: Input file contains unsupported image format. Please try again.');
});

test('ends a photo that takes too much memory or time', async () => {
  const { readSize, resize } = require('../lib/openPhoto');
  const file = path.resolve('large.png');
  await flat(6000, 4000).png({ progressive: true }).toFile(file); // takes about 0.2 GB to open
  const tooLarge = { message: 'this photo is too large, a smaller one will work' };
  await assert.rejects(resize(file, 512, 512, { bytes: 120e6, seconds: 30 }), tooLarge);
  await assert.rejects(resize(file, 512, 512, { bytes: 2e9, seconds: 0.01 }), tooLarge);
  assert.deepEqual(await readSize(file), { width: 6000, height: 4000 });
  assert.equal((await sharp(await resize(file, 512, 512)).metadata()).width, 512);
});

test('reports when no process can be started, and then opens the next', async () => {
  const { readSize } = require('../lib/openPhoto');
  const file = path.resolve('small.png');
  await flat(64, 48).png().toFile(file);
  const { execPath } = process;
  process.execPath = '/nowhere/node';
  try {
    await assert.rejects(readSize(file, { bytes: 2e9, seconds: 1 }), { code: 'ENOENT' });
  } finally {
    process.execPath = execPath;
  }
  assert.deepEqual(await readSize(file), { width: 64, height: 48 });
});

test('tells the person when a photo was too large, and goes on with the next', async (t) => {
  const from = bot.sogni.projects.length;
  // Ends the photo process, as for too much memory.
  const end = setInterval(() => spawnSync('pkill', ['-KILL', '-P', String(process.pid), '-f', 'photoWorker']), 5);
  t.after(() => clearInterval(end));
  send('large.webp', await flat(6000, 4000).webp({ effort: 0 }).toBuffer());
  await bot.saw('large.webp', 'Error generating video: this photo is too large, a smaller one will work. Please try again.');
  assert.equal(bot.sogni.projects.length, from);
  clearInterval(end);

  send('small.webp', await flat(64, 48).webp().toBuffer());
  await bot.saw('small.webp', 'Here is your video!');
});
