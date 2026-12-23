const CANCEL_WAIT_MS = 10 * 1000;

/**
 * Create a Sogni project and wait for its result links. Once `signal` aborts, nobody waits for
 * them any more: the project is cancelled and this rejects, after CANCEL_WAIT_MS at the latest.
 * @param {(params: object) => Promise<{ project: object }>} create
 * @param {object} params
 * @param {AbortSignal} signal
 * @returns {Promise<{ project: object, urls: string[] }>}
 */
async function runProject(create, params, signal) {
  const { project } = await create({ ...params, waitForCompletion: false });

  let stop;
  const stopped = new Promise((_, reject) => {
    stop = async () => {
      const error = new Error(`Stopped waiting for project ${project.id}`);
      const timer = setTimeout(reject, CANCEL_WAIT_MS, error);
      try {
        await project.cancel();
      } catch (cancelError) {
        console.warn(`Could not cancel project ${project.id}: ${cancelError.message}`);
      }
      clearTimeout(timer);
      reject(error);
    };
  });
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();

  try {
    return { project, urls: await Promise.race([project.waitForCompletion(), stopped]) };
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

module.exports = runProject;
