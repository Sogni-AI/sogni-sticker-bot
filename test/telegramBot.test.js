const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { format } = require('node:util');
const { startTelegram, until } = require('./support/bots');

let bot;
before(async () => {
  bot = await startTelegram();
});
after(() => bot.close());

const projectsSince = (count) => bot.sogni.projects.slice(count).map(({ params }) => [params.modelId, params.numberOfMedia]);

test('removes the photos of an earlier run at the start, and nothing else', () => {
  assert.deepEqual(bot.renders(), []);
  assert.ok(fs.existsSync('renders/keep.png'));
});

test('makes the stickers that are asked for, and more with !repeat', async () => {
  const from = bot.sogni.projects.length;
  bot.send({ user: 1, text: '!generate happy cat' });
  await bot.saw(1, 'Here you go!');
  bot.send({ user: 1, text: '!generate happy dog (2)' });
  await bot.saw(1, 'Here you go!', 2);
  bot.send({ user: 1, text: '!repeat' });
  await bot.saw(1, 'Here you go!', 3);

  const ming = 'ming_image_02_design_int8_convrot';
  assert.deepEqual(projectsSince(from), [[ming, 5], [ming, 2], [ming, 2]]);
  assert.equal(bot.calls.filter((call) => call.method === 'sendSticker').length, 9);
});

test('gives each person ten vendor stickers a day and keeps the standard model going', async () => {
  const from = bot.sogni.projects.length;
  bot.send({ user: 2, text: '!generate happy cat (8) --gpt' });
  await bot.saw(2, 'Here you go!');
  bot.send({ user: 2, text: '!generate happy cat --seedream (8)' });
  await bot.saw(2, 'Here you go!', 2);
  await bot.saw(2, 'You have 2 of these left today, so I will make 2 instead of 8.');
  bot.send({ user: 2, text: '!repeat' });
  await bot.saw(2, 'daily limit of 10 Seedream and GPT Image stickers. Add --ming');
  bot.send({ user: 2, text: '!generate happy cat --ming (3)' });
  await bot.saw(2, 'Here you go!', 3);
  bot.send({ user: 3, text: '!generate happy cat --gpt (1)' });
  await bot.saw(3, 'Here you go!');

  assert.deepEqual(projectsSince(from), [
    ['gpt-image-2.6-flare', 8],
    ['seedream-5-5', 2],
    ['ming_image_02_design_int8_convrot', 3],
    ['gpt-image-2.6-flare', 1],
  ]);
});

test('waits for stickers and videos that are still in line', async (t) => {
  let start;
  bot.sogni.state.line = new Promise((resolve) => {
    start = resolve;
  });
  const from = bot.sogni.projects.length;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  bot.send({ user: 31, text: '!generate patient cat' });
  bot.send({ user: 32, text: '!video patient cat' });
  await until(() => bot.sogni.projects.length === from + 2, 'both projects');
  await new Promise(setImmediate);
  t.mock.timers.tick(20 * 60 * 1000);
  t.mock.timers.reset();
  bot.sogni.state.line = null;
  start();
  await bot.saw(31, 'Here you go!');
  await until(() => bot.calls.some((call) => call.method === 'sendVideo'), 'the video');
  assert.ok(!bot.texts(31).concat(bot.texts(32)).some((text) => text.includes('too long')));
  assert.deepEqual(bot.sogni.projects.slice(from).map((project) => project.cancelled), [false, false]);
});

test('cancels stickers and videos that take too long, and then takes the next request', async (t) => {
  bot.sogni.state.hold = new Promise(() => {});
  t.after(() => {
    bot.sogni.state.hold = null;
  });
  const from = bot.sogni.projects.length;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  bot.send({ user: 4, text: '!generate slow cat' });
  bot.send({ user: 5, text: '!video slow cat' });
  await until(() => bot.sogni.projects.slice(from).filter((project) => project.started).length === 2, 'both projects');
  t.mock.timers.tick(120000);
  await bot.saw(4, 'took too long and was canceled');
  t.mock.timers.tick(240000);
  await bot.saw(5, 'took too long');
  assert.deepEqual(bot.sogni.projects.slice(from).map((project) => project.cancelled), [true, true]);
  t.mock.timers.reset();

  bot.sogni.state.hold = null;
  bot.send({ user: 4, text: '!generate quick cat' });
  await bot.saw(4, 'Here you go!');
  bot.send({ user: 6, text: '!video quick cat' });
  await bot.saw(6, 'Here is your video!');
  assert.deepEqual(bot.texts(5).filter((text) => text.includes('error occurred')), []);
});

test('goes on to the next video when Telegram does not answer', async (t) => {
  let unanswered = 0;
  bot.telegram.respond = (req, res, method) => method === 'sendVideo' && unanswered++ === 0;
  t.after(() => {
    bot.telegram.respond = null;
  });
  bot.send({ user: 7, text: '!video first cat' });
  bot.send({ user: 8, text: '!video second cat' });
  await bot.saw(8, 'Here is your video!');
  assert.equal(unanswered, 2);
});

test('a photo waits for its prompt in its own chat', async () => {
  const from = bot.sogni.projects.length;
  bot.send({ user: 9, photo: 'photo-9' });
  await bot.saw(9, 'Got your image!');
  bot.send({ user: 9, chat: -100, text: 'good morning everyone' });
  bot.send({ user: 9, chat: -100, text: '!generate happy cat' });
  await bot.saw(-100, 'Here you go!');
  bot.send({ user: 9, text: 'make me smile' });
  await bot.saw(9, 'Here is your video!');

  const [sticker, video] = bot.sogni.projects.slice(from).map(({ params }) => params);
  assert.equal(sticker.positivePrompt, 'happy cat');
  assert.equal(video.positivePrompt, 'make me smile');
  assert.ok(video.referenceImage);
  assert.equal(bot.sogni.projects.length, from + 2);
});

test('the word lists of a group also hold for !repeat', async () => {
  const group = -200;
  bot.telegram.respond = (req, res, method) => {
    if (method !== 'getChatMember') return false;
    res.end(JSON.stringify({ ok: true, result: { status: 'administrator' } }));
    return true;
  };
  bot.send({ user: 10, chat: group, text: '/addblacklist spider' });
  await bot.saw(group, 'Added to blacklist: spider');
  bot.telegram.respond = null;

  const from = bot.sogni.projects.length;
  bot.send({ user: 11, text: '!generate happy spider (1)' });
  await bot.saw(11, 'Here you go!');
  bot.send({ user: 11, chat: group, text: '!repeat' });
  bot.send({ user: 11, chat: group, text: '!generate another spider' });
  bot.send({ user: 11, chat: group, text: '!video another spider' });
  await bot.saw(group, `You can't use blacklisted words`, 3);
  bot.send({ user: 11, text: '!repeat' });
  await bot.saw(11, 'Here you go!', 2);
  bot.send({ user: 12, chat: group, text: '!generate happy bird' });
  await bot.saw(group, 'Here you go!');
  bot.send({ user: 12, chat: group, text: '!repeat' });
  await bot.saw(group, 'Here you go!', 2);
  assert.deepEqual(
    bot.sogni.projects.slice(from).map(({ params }) => params.positivePrompt),
    ['happy spider', 'happy spider', 'happy bird', 'happy bird']
  );
});

test('keeps only the newest photo of a person, and none after the video', async () => {
  bot.send({ user: 13, photo: 'first' });
  await bot.saw(13, 'Got your image!');
  const [first] = bot.renders();
  bot.send({ user: 13, photo: 'second' });
  await bot.saw(13, 'Got your image!', 2);
  await until(() => bot.renders().length === 1, 'the first photo to go');
  assert.notEqual(bot.renders()[0], first);
  bot.send({ user: 13, text: 'make me smile' });
  await bot.saw(13, 'Here is your video!');
  await until(() => bot.renders().length === 0, 'the second photo to go');
});

test('a photo that arrives while a video is being made waits for the next prompt', async (t) => {
  const from = bot.sogni.projects.length;
  const video = Promise.withResolvers();
  bot.sogni.state.hold = video.promise;
  let download;
  bot.telegram.respond = (req, res) => {
    if (!req.url.includes('photos/later.png')) return false;
    download = () => req.socket.destroyed || res.end(bot.picture);
    return true;
  };
  t.after(() => {
    bot.sogni.state.hold = null;
    bot.telegram.respond = null;
  });

  // Two photos of an album, the first with a caption, are handled at the same time.
  bot.send({ user: 14, photo: 'first', caption: 'make me smile' });
  bot.send({ user: 14, photo: 'later' });
  await until(() => bot.sogni.projects.length === from + 1 && download, 'the first video to start');
  download();
  await bot.saw(14, 'Got your image!');
  video.resolve();
  await bot.saw(14, 'Here is your video!');
  bot.send({ user: 14, text: 'make me wave' });
  await bot.saw(14, 'Here is your video!', 2);
  await until(() => bot.renders().length === 0, 'both photos to go');
  assert.deepEqual(bot.sogni.projects.slice(from).map(({ params }) => params.positivePrompt), ['make me smile', 'make me wave']);
});

test('repeats a prompt of any length within what Telegram takes', async () => {
  const prompt = 'cat '.repeat(1020).trim();
  bot.send({ user: 15, text: `!generate ${prompt}` });
  await bot.saw(15, 'Here you go!');
  bot.send({ user: 15, text: `!video ${prompt}` });
  await bot.saw(15, 'Here is your video!');
  const repeated = bot.texts(15).filter((text) => text.includes('cat cat'));
  assert.equal(repeated.length, 2);
  assert.ok(repeated.every((text) => text.length <= 4096));
  assert.deepEqual(bot.sogni.projects.slice(-2).map(({ params }) => params.positivePrompt), [prompt, prompt]);
});

test('logs a failed request in a few lines', async (t) => {
  const logged = [];
  for (const level of ['log', 'warn', 'error']) t.mock.method(console, level, (...args) => logged.push(format(...args)));
  t.after(() => {
    bot.telegram.respond = null;
  });
  const refuse = (match) => {
    bot.telegram.respond = (req, res) => {
      if (!req.url.includes(match)) return false;
      res.statusCode = 403;
      res.end(JSON.stringify({ ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' }));
      return true;
    };
  };

  refuse('getFile');
  bot.send({ user: 16, photo: 'refused' });
  await bot.saw(16, 'Failed to process your image');
  refuse('/file/');
  bot.send({ user: 16, photo: 'gone' });
  await bot.saw(16, 'Failed to process your image', 2);
  refuse('getChatMember');
  bot.send({ user: 16, chat: -300, text: '/clearwhitelist' });
  await bot.saw(-300, 'You are not allowed');
  refuse('sendSticker');
  bot.send({ user: 16, text: '!generate happy cat (1)' });
  await bot.saw(16, 'Image #1 took too long or failed');
  refuse('sendVideo');
  bot.send({ user: 16, text: '!video happy cat' });
  await bot.saw(16, 'An error occurred during video generation');

  const output = logged.join('\n');
  assert.equal(output.match(/403 Forbidden: bot was blocked by the user/g).length, 4);
  assert.match(output, /Request failed with status code 403/);
  assert.ok(logged.every((entry) => entry.split('\n').length < 30));
  assert.ok(!output.includes(new URL(bot.url).host));
});
