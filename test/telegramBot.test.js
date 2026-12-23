const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const { startTelegram } = require('./support/bots');

let bot;
before(async () => {
  bot = await startTelegram();
});
after(() => bot.close());

const projectsSince = (count) => bot.sogni.projects.slice(count).map(({ params }) => [params.modelId, params.numberOfMedia]);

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
