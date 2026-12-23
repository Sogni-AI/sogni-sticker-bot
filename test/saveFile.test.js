const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { mkdtemp, rm } = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const saveFile = require('../lib/saveFile');

test('saveFile creates missing parent directories and streams full response body to disk', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sogni-savefile-ok-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const payload = Buffer.from('hello transparent sticker bytes!');
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
    res.end(payload);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const target = path.join(dir, 'nested', 'dir', 'sticker.png');
  await saveFile(target, `http://127.0.0.1:${server.address().port}/sticker.png`);

  assert.equal(fs.existsSync(target), true);
  assert.deepEqual(fs.readFileSync(target), payload);
});

test('saveFile rejects on HTTP error without leaving a partial file behind', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sogni-savefile-http-err-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const server = http.createServer((req, res) => {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('Internal Server Error');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const target = path.join(dir, 'should-not-exist.png');
  await assert.rejects(saveFile(target, `http://127.0.0.1:${server.address().port}/fail.png`));
  assert.equal(fs.existsSync(target), false);
});

test('saveFile gives up on a download that stops halfway', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sogni-savefile-stall-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Length': '10000' });
    res.write(Buffer.alloc(256, 0x41));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });

  const target = path.join(dir, 'stalled.png');
  await assert.rejects(saveFile(target, `http://127.0.0.1:${server.address().port}/stalled.png`, 200));
  assert.equal(fs.existsSync(target), false);
});

test('saveFile unlinks partial file when response stream aborts mid-transfer', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sogni-savefile-stream-err-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const server = http.createServer((req, res) => {
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': '10000',
    });
    res.write(Buffer.alloc(256, 0x41));
    setTimeout(() => {
      res.socket.destroy();
    }, 20);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const target = path.join(dir, 'partial.png');
  await assert.rejects(saveFile(target, `http://127.0.0.1:${server.address().port}/aborted.png`));
  assert.equal(fs.existsSync(target), false);
});
