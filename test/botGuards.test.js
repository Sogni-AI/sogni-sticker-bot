const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  createDailyLimiter,
  runWithSoftTimeout,
  sanitizeImageExtension,
  escapeRegExp,
  matchesWholeWord,
  validatePromptWordLists,
  clampBatchSize,
} = require('../lib/botGuards');

test('video rate limiter enforces daily cap by immutable key regardless of display label', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sticker-bot-rl-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const limiter = createDailyLimiter({
    filePath: path.join(dir, 'limits.json'),
    maxPerDay: 2,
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

test('runWithSoftTimeout starts the clock when the work has a worker, and ends a wait of 30 minutes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const run = () => {
    let state;
    const done = runWithSoftTimeout({
      timeoutMs: 60000,
      workFn: (given) => {
        state = given;
        state.waiting();
        return new Promise((_, reject) => state.signal.addEventListener('abort', () => reject(new Error('stopped'))));
      },
    });
    return { done, state: () => state };
  };

  const taken = run();
  await new Promise(setImmediate);
  t.mock.timers.tick(20 * 60 * 1000);
  taken.state().started();
  t.mock.timers.tick(59999);
  assert.equal(taken.state().isTimedOut(), false);
  t.mock.timers.tick(1);
  assert.equal((await taken.done).timedOut, true);

  const stuck = run();
  await new Promise(setImmediate);
  t.mock.timers.tick(30 * 60 * 1000 - 1);
  assert.equal(stuck.state().isTimedOut(), false);
  t.mock.timers.tick(1);
  assert.equal((await stuck.done).timedOut, true);
});

test('sanitizeImageExtension strips traversal and unknown extensions', () => {
  assert.equal(sanitizeImageExtension('photo.PNG'), 'png');
  assert.equal(sanitizeImageExtension('pic.jpeg'), 'jpeg');
  assert.equal(sanitizeImageExtension('evil.png/../../pwn'), 'jpg');
  assert.equal(sanitizeImageExtension('payload.sh'), 'jpg');
  assert.equal(sanitizeImageExtension(null), 'jpg');
});

test('escapeRegExp and validatePromptWordLists safely handle regex metacharacters without throwing', () => {
  assert.equal(escapeRegExp('c++ (v2) $sogni [a.b]'), 'c\\+\\+ \\(v2\\) \\$sogni \\[a\\.b\\]');
  assert.equal(matchesWholeWord('I love c++ programming', 'c++'), true);
  assert.equal(matchesWholeWord('I love c++20', 'c++'), false);
  assert.equal(matchesWholeWord('buy $sogni now!', '$sogni'), true);
  assert.equal(matchesWholeWord('fooXbar', 'foo.bar'), false);
  assert.equal(matchesWholeWord('foo.bar', 'foo.bar'), true);

  const cfg = {
    whitelist: ['$sogni', 'c++'],
    blacklist: ['(scam)', 'bad[word]'],
  };

  assert.deepEqual(validatePromptWordLists(cfg, '!generate cute $sogni mascot'), {
    isValid: true,
    hasBlacklistedWords: false,
    missingWhitelistWords: [],
  });

  assert.deepEqual(validatePromptWordLists(cfg, '!generate $sogni (scam) coin'), {
    isValid: false,
    hasBlacklistedWords: true,
    missingWhitelistWords: [],
  });

  assert.deepEqual(validatePromptWordLists(cfg, '!generate random dog'), {
    isValid: false,
    hasBlacklistedWords: false,
    missingWhitelistWords: ['$sogni', 'c++'],
  });
});

test('clampBatchSize defaults missing/invalid values and clamps to 1..16', () => {
  assert.equal(clampBatchSize(undefined, 5), 5);
  assert.equal(clampBatchSize('', 5), 5);
  assert.equal(clampBatchSize('not-a-number', 5), 5);
  assert.equal(clampBatchSize(0, 5), 5);
  assert.equal(clampBatchSize(-3, 5), 5);
  assert.equal(clampBatchSize(1, 5), 1);
  assert.equal(clampBatchSize(8, 5), 8);
  assert.equal(clampBatchSize(99, 5), 16);
});

test('telegramBot and discordBot runtime bug fixes stay intact', () => {
  const tgSource = fs.readFileSync(path.join(__dirname, '..', 'telegramBot.js'), 'utf8');
  const discordSource = fs.readFileSync(path.join(__dirname, '..', 'discordBot.js'), 'utf8');
  const indexSource = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');

  // Index passes savedUploads: false
  assert.match(indexSource, /savedUploads:\s*false/);

  // Telegram: no msg.reply crash, uses pendingStickerUsers lock, Wan 2.2 guidance 1 & frames 81
  assert.doesNotMatch(tgSource, /msg\.reply\(/);
  assert.match(tgSource, /pendingStickerUsers/);
  assert.match(tgSource, /frames\s*=\s*81/);
  assert.match(tgSource, /guidance:\s*1/);
  assert.doesNotMatch(tgSource, /frames\s*=\s*80/);
  assert.doesNotMatch(tgSource, /guidance:\s*7/);

  // Discord: checks userImageContext BEFORE !prefix return, caps backoff at 60s, Wan 2.2 guidance 1 & frames 81
  const ctxCheckIdx = discordSource.indexOf('const pendingContext = userImageContext[userId]');
  const prefixReturnIdx = discordSource.indexOf('if (!userMessage.startsWith(prefix))');
  assert.ok(ctxCheckIdx > 0 && prefixReturnIdx > 0 && ctxCheckIdx < prefixReturnIdx);
  assert.match(discordSource, /maxBackoffMs\s*=\s*60000/);
  assert.match(discordSource, /Math\.min\(Math\.pow\(2,\s*discordRetryCount\)\s*\*\s*baseDelayMs,\s*maxBackoffMs\)/);
  assert.match(discordSource, /frames\s*=\s*81/);
  assert.match(discordSource, /guidance:\s*1/);
  assert.doesNotMatch(discordSource, /frames\s*=\s*80/);
  assert.doesNotMatch(discordSource, /guidance:\s*7/);
  assert.match(discordSource, /contextCleanupTimer/);
});
