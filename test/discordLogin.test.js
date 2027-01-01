const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const { replaceModule } = require('./support/bots');

/** Starts the bot with a Discord that refuses every login with `error`, and counts the logins. */
function startRefused(t, error) {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const errors = t.mock.method(console, 'error', () => {});
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const discord = { logins: 0, error, errors };
  replaceModule('discord.js', {
    GatewayIntentBits: {},
    AttachmentBuilder: class {},
    Client: class extends EventEmitter {
      async login() {
        discord.logins++;
        if (discord.error) throw new Error(discord.error);
      }
      destroy() {}
    },
  });
  delete require.cache[require.resolve('../discordBot')];
  require('../discordBot')({});
  discord.pass = async (minutes) => {
    for (let i = 0; i < minutes * 60; i++) {
      t.mock.timers.tick(1000);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    }
  };
  return discord;
}

for (const refusal of ['Used disallowed intents', 'Not enough sessions remaining to spawn 1 shards; only 0 remaining; resets at 2027-01-02T00:40:18.772Z']) {
  test(`saves its daily logins while Discord answers "${refusal.slice(0, 30)}"`, async (t) => {
    const discord = startRefused(t, refusal);
    await discord.pass(60);
    assert.ok(discord.logins >= 4 && discord.logins <= 6, `${discord.logins} logins in an hour`);

    // The cause is fixed: the bot is back within one wait.
    discord.error = null;
    const before = discord.logins;
    await discord.pass(16);
    assert.equal(discord.logins, before + 1);
  });
}

test('says which Discord setting is missing', async (t) => {
  const discord = startRefused(t, 'Used disallowed intents');
  await discord.pass(1);
  assert.ok(discord.errors.mock.calls.some(({ arguments: [message] }) => String(message).includes('Message Content Intent')));
});

test('comes back quickly after an ordinary network error', async (t) => {
  const discord = startRefused(t, 'getaddrinfo ENOTFOUND discord.com');
  await discord.pass(1);
  assert.ok(discord.logins >= 5, `${discord.logins} logins in a minute`);
});
