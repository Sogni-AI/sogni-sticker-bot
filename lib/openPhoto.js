const { fork } = require('child_process');
const path = require('path');

/**
 * Opens the photos people send, each in a process of its own. The bot shares its server with other
 * programs, and how much memory a photo will take can't be told from the file.
 */

const WORKER = path.join(__dirname, 'photoWorker.js');
// Most photos of 48 megapixels take less than 0.5 GB for a second, an AVIF in ten bits up to 2 GB.
const LIMITS = { bytes: 2.6 * 1000 ** 3, seconds: 30 };

function runWorker(job, args, { bytes, seconds } = LIMITS) {
  return new Promise((resolve, reject) => {
    // Without the bot's own node flags.
    const worker = fork(WORKER, [String(bytes)], { execArgv: [], serialization: 'advanced' });
    const stop = () => worker.kill('SIGKILL');
    const timer = setTimeout(stop, seconds * 1000);

    let answer;
    worker.once('message', (message) => {
      answer = message;
      stop();
    });
    worker.on('error', reject); // twice, when it can't be started
    worker.once('exit', (code, signal) => {
      clearTimeout(timer);
      if (answer?.result) resolve(answer.result);
      else if (answer) reject(new Error(answer.error));
      else if (signal === 'SIGKILL') reject(new Error('this photo is too large, a smaller one will work'));
      else reject(new Error(`the photo process ended with ${signal ?? code}`));
    });
    worker.send({ job, args });
  });
}

/** Width and height of a photo. */
const readSize = (filePath, limits) => runWorker('readSize', [filePath], limits);

/** The photo made to fit into a width and height. */
const resize = (filePath, width, height, limits) => runWorker('resize', [filePath, width, height], limits);

module.exports = { readSize, resize };
