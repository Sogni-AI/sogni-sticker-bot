const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const { startDiscord, until } = require('./support/bots');

let bot;
before(async () => {
  bot = await startDiscord();
});
after(() => bot.close());

const picture = (name, size = 5 * 1024 * 1024) => ({ name, size, url: `${bot.url}/media/${name}` });

test('gives each person ten vendor stickers a day and keeps the standard model going', async () => {
  bot.send({ user: 'a', text: '!generate happy cat --gpt' });
  await bot.saw('a', 'Here you go!');
  for (let i = 2; i <= 10; i++) {
    bot.send({ user: 'a', text: '!repeat' });
    await bot.saw('a', 'Here you go!', i);
  }
  bot.send({ user: 'a', text: '!repeat' });
  await bot.saw('a', 'daily limit of 10 Seedream and GPT Image stickers. Add --ming');
  bot.send({ user: 'a', text: '!generate happy cat --seedream' });
  await bot.saw('a', 'daily limit of 10 Seedream and GPT Image stickers. Add --ming', 2);
  bot.send({ user: 'a', text: '!generate happy cat' });
  await bot.saw('a', 'Here you go!', 11);
  bot.send({ user: 'b', text: '!generate happy cat --gpt' });
  await bot.saw('b', 'Here you go!');

  const models = bot.sogni.projects.map(({ params }) => params.modelId);
  assert.deepEqual(models, [
    ...Array(10).fill('gpt-image-2.6-flare'),
    'ming_image_02_design_int8_convrot',
    'gpt-image-2.6-flare',
  ]);
  assert.equal(bot.replies.filter((reply) => reply.files).length, 12);
});

test('waits for a sticker that is still in line', async (t) => {
  let start;
  bot.sogni.state.line = new Promise((resolve) => {
    start = resolve;
  });
  const from = bot.sogni.projects.length;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  bot.send({ user: 'p', text: '!generate patient cat' });
  await until(() => bot.sogni.projects.length === from + 1, 'the sticker project');
  await new Promise(setImmediate);
  t.mock.timers.tick(20 * 60 * 1000);
  t.mock.timers.reset();
  bot.sogni.state.line = null;
  start();
  await bot.saw('p', 'Here you go!');
  assert.equal(bot.sogni.projects[from].cancelled, false);
});

test('cancels stickers and videos that take too long, and then takes the next request', async (t) => {
  bot.sogni.state.hold = new Promise(() => {});
  t.after(() => {
    bot.sogni.state.hold = null;
  });
  const from = bot.sogni.projects.length;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  bot.send({ user: 'c', text: '!generate slow cat' });
  await until(() => bot.sogni.projects[from]?.started, 'the sticker project');
  t.mock.timers.tick(60000);
  await bot.saw('c', 'over 60 seconds) and was canceled');
  bot.send({ user: 'd', text: '!video slow cat' });
  await until(() => bot.sogni.projects[from + 1]?.started, 'the video project');
  t.mock.timers.tick(360000);
  await bot.saw('d', 'over 6 minutes) and was canceled');
  assert.deepEqual(bot.sogni.projects.slice(from).map((project) => project.cancelled), [true, true]);
  t.mock.timers.reset();

  bot.sogni.state.hold = null;
  bot.send({ user: 'c', text: '!video quick cat' });
  await bot.saw('c', 'Here is your video!');
});

test('keeps only the newest photo of a person, and none after the video', async () => {
  assert.deepEqual(bot.renders(), []);
  bot.send({ user: 'e', image: picture('first.png') });
  await bot.saw('e', 'Got your image!');
  const [first] = bot.renders();
  bot.send({ user: 'e', image: picture('second.webp', 100 * 1024 * 1024) });
  await bot.saw('e', 'Got your image!', 2);
  await until(() => bot.renders().length === 1, 'the first photo to go');
  assert.notEqual(bot.renders()[0], first);
  bot.send({ user: 'e', text: 'make me smile' });
  await bot.saw('e', 'Here is your video!');
  await until(() => bot.renders().length === 0, 'the second photo to go');
});

test('asks for a smaller image when one is over 100 MB', async () => {
  bot.send({ user: 'f', image: picture('huge.png', 100 * 1024 * 1024 + 1) });
  await bot.saw('f', 'That image is too large. Please send one of up to 100 MB.');
  assert.deepEqual(bot.renders(), []);
});

test('repeats a prompt of any length within what Discord takes', async () => {
  const prompt = 'cat '.repeat(990).trim();
  bot.send({ user: 'g', text: `!generate ${prompt}` });
  await bot.saw('g', 'Here you go!');
  bot.send({ user: 'g', text: '!repeat' });
  await bot.saw('g', 'Here you go!', 2);
  bot.send({ user: 'g', text: `!video ${prompt}` });
  await bot.saw('g', 'Here is your video!');
  const repeated = bot.texts('g').filter((text) => text.includes('cat cat'));
  assert.equal(repeated.length, 3);
  assert.ok(repeated.every((text) => text.length <= 2000));
  assert.ok(bot.sogni.projects.slice(-3).every(({ params }) => params.positivePrompt === prompt));
});
