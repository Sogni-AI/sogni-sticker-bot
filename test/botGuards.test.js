const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  createVideoRateLimiter,
  runWithSoftTimeout,
  sanitizeImageExtension,
} = require('../lib/botGuards');

test('video rate limiter enforces daily cap by immutable key regardless of display label', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sticker-bot-rl-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const limiter = createVideoRateLimiter({
    filePath: path.join(dir, 'limits.json'),
    maxVideosPerDay: 2,
    nowFn: () => new Date('2026-12-22T12:00:00Z'),
  });

  assert.deepEqual(limiter.check('tg:12345'), { allowed: true, remaining: 2 });
  assert.equal(limiter.increment('tg:12345', 'alice_old'), 1);
  assert.equal(limiter.increment('tg:12345', 'alice_renamed'), 0);

  // Even if the user renames their username, the same immutable ID is blocked.
  assert.deepEqual(limiter.check('tg:12345'), { allowed: false, remaining: 0 });
  // Another user ID is unaffected.
  assert.deepEqual(limiter.check('tg:99999'), { allowed: true, remaining: 2 });
});

test('telegramBot handleImageToVideoRequest destructures { allowed } instead of testing object truthiness', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'telegramBot.js'), 'utf8');
  assert.doesNotMatch(source, /if\s*\(\s*!checkVideoRateLimit\(/);
  assert.match(source, /const\s*\{\s*allowed\s*\}\s*=\s*checkVideoRateLimit\(rateLimitKey\)/);
});

test('runWithSoftTimeout holds locks until in-flight work settles after timeout', async () => {
  let resolveWork;
  let timedOutNotified = false;
  let settledCount = 0;
  let observedTimedOutInWork = false;

  const workPromise = new Promise((resolve) => {
    resolveWork = resolve;
  });

  const result = await runWithSoftTimeout({
    timeoutMs: 25,
    workFn: async (state) => {
      await workPromise;
      observedTimedOutInWork = state.isTimedOut();
    },
    onTimeout: () => {
      timedOutNotified = true;
    },
    onSettled: () => {
      settledCount++;
    },
  });

  assert.equal(result.timedOut, true);
  assert.equal(timedOutNotified, true);
  // Critical invariant: locks MUST NOT be released while underlying Sogni generation is still running.
  assert.equal(settledCount, 0);

  resolveWork();
  await result.done;
  assert.equal(observedTimedOutInWork, true);
  assert.equal(settledCount, 1);
});

test('runWithSoftTimeout releases locks immediately on normal completion and clears timer', async () => {
  let settledCount = 0;
  let timedOutNotified = false;

  const result = await runWithSoftTimeout({
    timeoutMs: 5000,
    workFn: async () => 'ok',
    onTimeout: () => {
      timedOutNotified = true;
    },
    onSettled: () => {
      settledCount++;
    },
  });

  assert.equal(result.timedOut, false);
  assert.equal(result.value, 'ok');
  assert.equal(timedOutNotified, false);
  assert.equal(settledCount, 1);
});

test('sanitizeImageExtension strips traversal and unknown extensions', () => {
  assert.equal(sanitizeImageExtension('photo.PNG'), 'png');
  assert.equal(sanitizeImageExtension('pic.jpeg'), 'jpeg');
  assert.equal(sanitizeImageExtension('evil.png/../../pwn'), 'jpg');
  assert.equal(sanitizeImageExtension('payload.sh'), 'jpg');
  assert.equal(sanitizeImageExtension(null), 'jpg');
});
