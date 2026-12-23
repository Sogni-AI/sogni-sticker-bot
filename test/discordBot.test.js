const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const { startDiscord } = require('./support/bots');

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
