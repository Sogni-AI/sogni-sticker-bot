const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const { startDiscord, until } = require('./support/bots');

let bot;
before(async () => {
  bot = await startDiscord();
});
after(() => bot.close());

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

test('cancels stickers and videos that take too long, and then takes the next request', async (t) => {
  bot.sogni.state.hold = true;
  t.after(() => {
    bot.sogni.state.hold = false;
  });
  const from = bot.sogni.projects.length;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  bot.send({ user: 'c', text: '!generate slow cat' });
  await until(() => bot.sogni.projects.length === from + 1, 'the sticker project');
  t.mock.timers.tick(60000);
  await bot.saw('c', 'over 60 seconds) and was canceled');
  bot.send({ user: 'd', text: '!video slow cat' });
  await until(() => bot.sogni.projects.length === from + 2, 'the video project');
  t.mock.timers.tick(360000);
  await bot.saw('d', 'over 6 minutes) and was canceled');
  assert.deepEqual(bot.sogni.projects.slice(from).map((project) => project.cancelled), [true, true]);
  t.mock.timers.reset();

  bot.sogni.state.hold = false;
  bot.send({ user: 'c', text: '!video quick cat' });
  await bot.saw('c', 'Here is your video!');
});
