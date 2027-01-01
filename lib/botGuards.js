const fs = require('fs');
const path = require('path');

function getCurrentUTCDay(now = new Date()) {
  return now.toISOString().split('T')[0];
}

/** A daily allowance per user, kept in a JSON file so that a restart does not reset it. */
function createDailyLimiter({ filePath, maxPerDay, logPrefix, nowFn = () => new Date() }) {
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
      console.error(`Failed to load ${path.basename(filePath)}:`, error);
      return {};
    }
  }

  function save(limits) {
    try {
      ensureDir();
      fs.writeFileSync(filePath, JSON.stringify(limits, null, 2));
    } catch (error) {
      console.error(`Failed to save ${path.basename(filePath)}:`, error);
    }
  }

  function check(userKey) {
    const key = String(userKey);
    const rateLimits = load();
    const today = getCurrentUTCDay(nowFn());

    if (!rateLimits[key] || rateLimits[key].day !== today) {
      rateLimits[key] = { day: today, count: 0 };
    }

    const remaining = Math.max(0, maxPerDay - rateLimits[key].count);
    const allowed = rateLimits[key].count < maxPerDay;
    return { allowed, remaining };
  }

  function increment(userKey, displayLabel = userKey, amount = 1) {
    const key = String(userKey);
    const today = getCurrentUTCDay(nowFn());
    // Only today's counts are kept, or the file would grow with every user there has ever been.
    const rateLimits = Object.fromEntries(Object.entries(load()).filter(([, entry]) => entry.day === today));

    rateLimits[key] ??= { day: today, count: 0 };
    rateLimits[key].count += amount;
    save(rateLimits);

    const remaining = Math.max(0, maxPerDay - rateLimits[key].count);
    console.log(
      `[${logPrefix}] User: ${displayLabel} (${key}) | Used: ${rateLimits[key].count}/${maxPerDay} | Remaining: ${remaining} | Date: ${today}`
    );
    return remaining;
  }

  return { check, increment };
}

const MAX_WAIT_MS = 30 * 60 * 1000;

/**
 * Run an async generation task with a soft user-facing timeout, without releasing
 * per-user or serial-queue locks while the underlying generation is still in flight.
 *
 * - `workFn(state)` receives `{ isTimedOut: () => boolean, signal: AbortSignal, ... }` so it can
 *   skip further retries or late replies after a timeout, and stop what it is waiting for.
 * - Waiting in line for a worker does not count: `state.waiting()` stops the clock until
 *   `state.started()` gives the work a fresh `timeoutMs`. One wait ends after MAX_WAIT_MS, so a
 *   project that no worker ever takes can't hold up the requests behind it for good.
 * - `onTimeout()` runs immediately when the time is up while `workFn` is pending.
 * - `onError(err)` runs if `workFn` rejects before `timeoutMs`.
 * - `onSettled()` ALWAYS runs once — only AFTER `workFn` itself settles — so locks
 *   and queue progression cannot stack concurrent operator-funded generations.
 */
async function runWithSoftTimeout({ workFn, timeoutMs, onTimeout, onError, onSettled }) {
  let timedOut = false;
  let settled = false;
  let timerId = null;
  let cleanupCalled = false;
  const controller = new AbortController();

  const finalize = () => {
    if (cleanupCalled) return;
    cleanupCalled = true;
    if (typeof onSettled === 'function') {
      onSettled();
    }
  };

  let timeUp;
  const timeoutPromise = new Promise((resolve) => {
    timeUp = () => {
      timerId = null;
      if (!settled) {
        timedOut = true;
        controller.abort();
        resolve({ status: 'timeout' });
      }
    };
  });
  const allow = (ms) => {
    if (settled || timedOut) return;
    clearTimeout(timerId);
    timerId = setTimeout(timeUp, ms);
  };
  allow(timeoutMs);

  const state = {
    isTimedOut: () => timedOut,
    signal: controller.signal,
    waiting: () => allow(MAX_WAIT_MS),
    started: () => allow(timeoutMs),
  };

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
          console.error('Timed-out background request eventually failed:', describeError(outcome.reason));
        }
        finalize();
      }
      return outcome;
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

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesWholeWord(text, word) {
  const escaped = escapeRegExp(word);
  if (!escaped) return false;
  const regex = new RegExp(`(?<!\\w)${escaped}(?!\\w)`, 'i');
  return regex.test(text);
}

function validatePromptWordLists(cfg, messageText) {
  if (!cfg) {
    return { isValid: true, hasBlacklistedWords: false, missingWhitelistWords: [] };
  }

  const { whitelist = [], blacklist = [] } = cfg;

  for (const blackWord of blacklist) {
    if (matchesWholeWord(messageText, blackWord)) {
      return {
        isValid: false,
        hasBlacklistedWords: true,
        missingWhitelistWords: [],
      };
    }
  }

  if (whitelist.length > 0) {
    let foundOne = false;
    for (const whiteWord of whitelist) {
      if (matchesWholeWord(messageText, whiteWord)) {
        foundOne = true;
        break;
      }
    }
    if (!foundOne) {
      return {
        isValid: false,
        hasBlacklistedWords: false,
        missingWhitelistWords: whitelist,
      };
    }
  }

  return { isValid: true, hasBlacklistedWords: false, missingWhitelistWords: [] };
}

function clampBatchSize(value, fallback = 5, min = 1, max = 16) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}

/** Shorten a prompt for a reply that repeats it. A prompt can fill a whole message on its own. */
function clip(text, maxLength) {
  return text.length > maxLength ? `${text.slice(0, maxLength).toWellFormed()}…` : text;
}

/** An error as text for the log. A failed request carries itself and its answer, hundreds of lines. */
function describeError(error) {
  return error?.stack || error?.message || String(error);
}

async function safeUnlink(filePath) {
  if (!filePath) return;
  try {
    await fs.promises.unlink(filePath);
  } catch (error) {
    if (error && error.code !== 'ENOENT') {
      console.warn(`Failed to remove temporary file ${filePath}:`, error.message || error);
    }
  }
}

module.exports = {
  createDailyLimiter,
  runWithSoftTimeout,
  sanitizeImageExtension,
  escapeRegExp,
  matchesWholeWord,
  validatePromptWordLists,
  clampBatchSize,
  clip,
  describeError,
  safeUnlink,
};
