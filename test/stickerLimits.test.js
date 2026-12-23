const { after, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDailyLimiter } = require('../lib/botGuards');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sticker-limits-'));
process.env.SOGNI_BOT_DATA_DIR = dir;
const { takeStickers } = require('../lib/stickerLimits');
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('a thousand stickers a day for each person', () => {
  for (let i = 0; i < 62; i++) {
    assert.deepEqual(takeStickers('tg:1', 'ann', 'ming', 16), { granted: 16, notice: null });
  }
  const last = takeStickers('tg:1', 'ann', 'flux', 16);
  assert.equal(last.granted, 8);
  assert.match(last.notice, /I will make 8 instead of 16/);
  const none = takeStickers('tg:1', 'ann', 'gpt', 1);
  assert.equal(none.granted, 0);
  assert.match(none.notice, /daily limit of 1000 stickers/);
  assert.equal(takeStickers('discord:1', 'ann', 'ming', 16).granted, 16);
});

test('a new day starts at zero, and the file forgets the day before', () => {
  let now = new Date('2026-12-22T23:59:00Z');
  const filePath = path.join(dir, 'daily.json');
  const limiter = createDailyLimiter({ filePath, maxPerDay: 20, logPrefix: 'Test', nowFn: () => now });
  assert.equal(limiter.increment('tg:1', 'ann', 16), 4);
  assert.equal(limiter.increment('tg:2', 'bob'), 19);
  assert.deepEqual(limiter.check('tg:1'), { allowed: true, remaining: 4 });

  now = new Date('2026-12-23T00:01:00Z');
  assert.deepEqual(limiter.check('tg:1'), { allowed: true, remaining: 20 });
  limiter.increment('tg:3', 'cat', 2);
  assert.deepEqual(JSON.parse(fs.readFileSync(filePath, 'utf8')), { 'tg:3': { day: '2026-12-23', count: 2 } });
});
