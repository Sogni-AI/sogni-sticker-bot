const { test } = require('node:test');
const assert = require('node:assert/strict');
const runProject = require('../lib/sogniProject');

function runningProject(cancel) {
  const project = { id: 'p-1', cancels: 0 };
  let settle;
  const result = new Promise((resolve, reject) => {
    settle = { resolve, reject };
  });
  project.waitForCompletion = () => result;
  project.cancel = async () => {
    project.cancels++;
    await cancel?.(settle);
  };
  return { project, settle };
}

test('returns the result links of a finished project and asks not to wait for them', async () => {
  const { project, settle } = runningProject();
  const controller = new AbortController();
  const asked = [];
  const run = runProject(async (params) => (asked.push(params), { project }), { modelId: 'm' }, controller.signal);
  settle.resolve(['https://cdn/1.png']);
  assert.deepEqual(await run, { project, urls: ['https://cdn/1.png'] });
  assert.deepEqual(asked, [{ modelId: 'm', waitForCompletion: false }]);
  controller.abort();
  assert.equal(project.cancels, 0);
});

test('starts the time limit when every result has a worker', async () => {
  const { project, settle } = runningProject();
  let jobStarted;
  project.on = (event, listener) => {
    assert.equal(event, 'jobStarted');
    jobStarted = listener;
  };
  const clock = [];
  const run = runProject(async () => ({ project }), { numberOfMedia: 2 }, new AbortController().signal, {
    waiting: () => clock.push('waiting'),
    started: () => clock.push('started'),
  });
  await new Promise(setImmediate);
  jobStarted();
  assert.deepEqual(clock, ['waiting'], 'the second result is still in line');
  jobStarted();
  assert.deepEqual(clock, ['waiting', 'started']);
  settle.resolve([]);
  await run;
});

test('cancels the project when the wait is over, also when that happens while it is created', async () => {
  for (const early of [true, false]) {
    const { project } = runningProject(({ reject }) => reject({ code: 0, message: 'Project canceled' }));
    const controller = new AbortController();
    const run = runProject(async () => {
      if (early) controller.abort();
      return { project };
    }, {}, controller.signal);
    if (!early) setImmediate(() => controller.abort());
    await assert.rejects(run);
    assert.equal(project.cancels, 1);
  }
});

test('ends the wait when the cancel is refused or gets no answer', async (t) => {
  for (const cancel of [() => Promise.reject(new Error('The job is still running')), () => new Promise(() => {})]) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { project } = runningProject(cancel);
    const controller = new AbortController();
    const run = runProject(async () => ({ project }), {}, controller.signal);
    setImmediate(() => {
      controller.abort();
      setImmediate(() => t.mock.timers.tick(10000));
    });
    await assert.rejects(run, /Stopped waiting for project p-1/);
    t.mock.timers.reset();
  }
});
