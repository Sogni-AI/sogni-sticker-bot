const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('keeps running when a reply cannot be delivered', async (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'sticker-bot-index-'));
  const child = spawn(process.execPath, ['-r', require.resolve('./support/undeliverable'), path.join(__dirname, '..', 'index.js')], {
    cwd,
    env: { PATH: process.env.PATH, PORT: '0', DISCORD_BOT_TOKEN: 'offline-test-token' },
  });
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  let output = '';
  const read = (chunk) => {
    output += chunk;
    if (output.includes('second reply delivered')) child.kill();
  };
  child.stdout.on('data', read);
  child.stderr.on('data', read);
  await once(child, 'close');
  assert.match(output, /Unhandled rejection: Error: Missing Permissions/);
  assert.match(output, /second reply delivered/);
});
