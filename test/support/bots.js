/**
 * Runs the real bots offline. The Telegram library talks to a small local server, Discord gets a
 * stand-in client, and every render is a file from the same server.
 */
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const sharp = require('sharp');

async function until(check, what) {
  for (let i = 0; i < 500; i++) {
    const value = check();
    if (value) return value;
    await sleep(10);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/**
 * Answers like SogniClientWrapper. New projects wait in line until `state.line` resolves, then run
 * until `state.hold` resolves, or they are cancelled.
 */
function fakeSogni(mediaUrl) {
  const projects = [];
  const state = { hold: null, line: null };
  const create = (resultKey) => async ({ waitForCompletion = true, ...params }) => {
    const project = { id: `project-${projects.length + 1}`, params, cancelled: false };
    const urls = Array.from({ length: params.numberOfMedia }, (_, i) => `${mediaUrl}/${project.id}-${i}.png`);
    const result = new Promise((resolve, reject) => {
      Promise.all([state.hold, state.line]).then(() => resolve(urls));
      project.cancel = async () => {
        project.cancelled = true;
        reject({ code: 0, message: 'Project canceled' });
      };
    });
    result.catch(() => {});
    project.waitForCompletion = () => result;
    const line = Promise.resolve(state.line);
    project.on = (event, listener) => {
      assert.equal(event, 'jobStarted');
      line.then(() => {
        urls.forEach(() => listener());
        project.started = true;
      });
    };
    projects.push(project);
    return waitForCompletion ? { project, [resultKey]: await result } : { project };
  };
  return { projects, state, createImageProject: create('imageUrls'), createVideoProject: create('videoUrls') };
}

/** One folder and one server for a test file; both bots keep their state in modules. */
async function startOffline(platform) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sticker-bot-'));
  const picture = await sharp({ create: { width: 64, height: 64, channels: 4, background: '#ff000080' } }).png().toBuffer();
  const calls = [];
  // A test can set `respond` to answer a Telegram call or a download in its own way.
  const telegram = { respond: null };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    const method = pathname.split('/').pop();
    const isApiCall = pathname.startsWith('/bot');
    if (isApiCall) {
      const isForm = req.headers['content-type']?.startsWith('application/x-www-form-urlencoded');
      const fields = isForm ? new URLSearchParams(Buffer.concat(chunks).toString()) : searchParams;
      calls.push({ method, ...Object.fromEntries(fields) });
    }
    const { file_id: fileId } = calls.at(-1) ?? {};
    if (telegram.respond?.(req, res, method)) return;
    if (!isApiCall) return res.end(picture);
    res.setHeader('Content-Type', 'application/json');
    const result = method === 'getMe' ? { username: 'offline_bot' } : { message_id: 1, file_path: `photos/${fileId}.png` };
    res.end(JSON.stringify({ ok: true, result }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  const home = process.cwd();
  process.chdir(dir);
  // What an earlier run can leave behind: a photo that was waiting, and a finished render.
  fs.mkdirSync('renders');
  fs.writeFileSync(`renders/${platform}_img2vid_1.jpg`, 'photo');
  fs.writeFileSync('renders/keep.png', 'render');
  process.env.SOGNI_BOT_DATA_DIR = dir;
  const close = () => {
    server.closeAllConnections();
    server.close();
    process.chdir(home);
    fs.rmSync(dir, { recursive: true, force: true });
  };
  const url = `http://127.0.0.1:${server.address().port}`;
  const renders = () => fs.readdirSync('renders').filter((name) => name !== 'keep.png');
  return { url, picture, calls, telegram, renders, close, sogni: fakeSogni(`${url}/media`) };
}

function replaceModule(name, exports) {
  const file = require.resolve(name);
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}

async function startTelegram() {
  const offline = await startOffline('telegram');
  process.env.TELEGRAM_BOT_TOKEN = 'offline-test-token';
  const TelegramBot = require('node-telegram-bot-api');
  let bot;
  replaceModule('node-telegram-bot-api', class extends TelegramBot {
    constructor(token, options) {
      // A hundredth of the bot's own time limit, so that a test can wait for it.
      const request = { ...options.request, timeout: options.request.timeout / 100 };
      super(token, { ...options, request, polling: false, baseApiUrl: offline.url });
      bot = this;
    }
  });
  require('../../telegramBot')(offline.sogni);

  const send = ({ user, chat = user, text, photo, caption }) => {
    const type = chat === user ? 'private' : 'supergroup';
    bot.processUpdate({
      update_id: 1,
      message: {
        message_id: 1,
        from: { id: user, username: `user${user}` },
        chat: { id: chat, type },
        ...(text ? { text } : {}),
        ...(photo ? { photo: [{ file_id: photo }], caption } : {}),
      },
    });
  };
  /** What the bot wrote in a chat, oldest first. */
  const texts = (chat) => offline.calls.filter((c) => c.method === 'sendMessage' && c.chat_id === String(chat)).map((c) => c.text);
  const saw = (chat, part, times = 1) =>
    until(() => texts(chat).filter((text) => text.includes(part)).length >= times, `"${part}" in chat ${chat}, got ${JSON.stringify(texts(chat))}`);
  return { ...offline, send, texts, saw };
}

async function startDiscord() {
  const offline = await startOffline('discord');
  let client;
  replaceModule('discord.js', {
    GatewayIntentBits: {},
    AttachmentBuilder: class {
      constructor(file) {
        this.file = file;
      }
    },
    Client: class extends EventEmitter {
      constructor() {
        super();
        client = this;
      }
      async login() {}
      destroy() {}
    },
  });
  require('../../discordBot')(offline.sogni);

  const replies = [];
  const send = ({ user, channel = 'main', text = '', image }) => {
    const attachments = new Map(image ? [['1', { contentType: 'image/png', ...image }]] : []);
    attachments.find = (match) => [...attachments.values()].find(match);
    client.emit('messageCreate', {
      author: { id: user, username: `user${user}` },
      content: text,
      attachments,
      channel: {
        id: channel,
        name: 'sogni-sticker-bot',
        send: async (reply) => {
          replies.push({ user, channel, text: typeof reply === 'string' ? reply : '', files: reply.files });
        },
      },
    });
  };
  const texts = (user) => replies.filter((reply) => reply.user === user && reply.text).map((reply) => reply.text);
  const saw = (user, part, times = 1) =>
    until(() => texts(user).filter((text) => text.includes(part)).length >= times, `"${part}" for ${user}, got ${JSON.stringify(texts(user))}`);
  return { ...offline, send, texts, saw, replies };
}

module.exports = { until, replaceModule, startTelegram, startDiscord };
