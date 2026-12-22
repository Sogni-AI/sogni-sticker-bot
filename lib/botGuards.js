const fs = require('fs');
const path = require('path');

function getCurrentUTCDay(now = new Date()) {
  return now.toISOString().split('T')[0];
}

function createVideoRateLimiter({ filePath, maxVideosPerDay = 10, logPrefix = 'Video Counter', nowFn = () => new Date() }) {
  function ensureDir() {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
  }

  function load() {
    try {
      ensureDir();
      if (!fs.existsSync(filePath)) {
        fs.writeFileSync(filePath, JSON.stringify({}, null, 2));
      }
      return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    } catch (error) {
      console.error('Failed to load video rate limits:', error);
      return {};
    }
  }

  function save(limits) {
    try {
      ensureDir();
      fs.writeFileSync(filePath, JSON.stringify(limits, null, 2));
    } catch (error) {
      console.error('Failed to save video rate limits:', error);
    }
  }

  function check(userKey) {
    const key = String(userKey);
    const rateLimits = load();
    const today = getCurrentUTCDay(nowFn());

    if (!rateLimits[key] || rateLimits[key].day !== today) {
      rateLimits[key] = { day: today, count: 0 };
    }

    const remaining = Math.max(0, maxVideosPerDay - rateLimits[key].count);
    const allowed = rateLimits[key].count < maxVideosPerDay;
    return { allowed, remaining };
  }

  function increment(userKey, displayLabel = userKey) {
    const key = String(userKey);
    const rateLimits = load();
    const today = getCurrentUTCDay(nowFn());

    if (!rateLimits[key] || rateLimits[key].day !== today) {
      rateLimits[key] = { day: today, count: 0 };
    }

    rateLimits[key].count++;
    save(rateLimits);

    const remaining = Math.max(0, maxVideosPerDay - rateLimits[key].count);
    console.log(
      `[${logPrefix}] User: ${displayLabel} (${key}) | Used: ${rateLimits[key].count}/${maxVideosPerDay} | Remaining: ${remaining} | Date: ${today}`
    );
    return remaining;
  }

  return { check, increment, maxVideosPerDay };
}

/**
 * Run an async generation task with a soft user-facing timeout, without releasing
 * per-user or serial-queue locks while the underlying generation is still in flight.
 *
 * - `workFn(state)` receives `{ isTimedOut: () => boolean }` so it can skip further
 *   retries or late replies after a timeout.
 * - `onTimeout()` runs immediately when `timeoutMs` elapses while `workFn` is pending.
 * - `onError(err)` runs if `workFn` rejects before `timeoutMs`.
 * - `onSettled()` ALWAYS runs once — only AFTER `workFn` itself settles — so locks
 *   and queue progression cannot stack concurrent operator-funded generations.
 */
async function runWithSoftTimeout({ workFn, timeoutMs, onTimeout, onError, onSettled }) {
  let timedOut = false;
  let settled = false;
  let timerId = null;
  let cleanupCalled = false;

  const finalize = () => {
    if (cleanupCalled) return;
    cleanupCalled = true;
    if (typeof onSettled === 'function') {
      onSettled();
    }
  };

  const state = { isTimedOut: () => timedOut };

  const workPromise = Promise.resolve().then(() => workFn(state));

  // Attach late-settlement handling so an unhandled rejection can never occur
  // after a timeout, and locks only release once workPromise actually settles.
  const trackedWork = workPromise
    .then(
      (value) => ({ status: 'fulfilled', value }),
      (reason) => ({ status: 'rejected', reason })
    )
    .then((outcome) => {
      settled = true;
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }
      if (timedOut) {
        if (outcome.status === 'rejected') {
          console.error('Timed-out background request eventually failed:', outcome.reason);
        }
        finalize();
      }
      return outcome;
    });

  const timeoutPromise = new Promise((resolve) => {
    timerId = setTimeout(() => {
      timerId = null;
      if (!settled) {
        timedOut = true;
        resolve({ status: 'timeout' });
      }
    }, timeoutMs);
  });

  const first = await Promise.race([trackedWork, timeoutPromise]);

  if (first.status === 'timeout') {
    if (typeof onTimeout === 'function') {
      await onTimeout();
    }
    return { timedOut: true, done: trackedWork };
  }

  if (first.status === 'rejected') {
    if (typeof onError === 'function') {
      await onError(first.reason);
    }
    finalize();
    return { timedOut: false, error: first.reason, done: trackedWork };
  }

  finalize();
  return { timedOut: false, value: first.value, done: trackedWork };
}

function sanitizeImageExtension(filename) {
  const raw = typeof filename === 'string' ? filename.split('.').pop() || '' : '';
  return /^(png|jpe?g|webp|gif)$/i.test(raw) ? raw.toLowerCase() : 'jpg';
}

module.exports = {
  createVideoRateLimiter,
  runWithSoftTimeout,
  sanitizeImageExtension,
};
