/** Loaded before index.js by its test: Discord refuses the first reply and takes the second one. */
const { EventEmitter } = require('node:events');
const { replaceModule } = require('./bots');

replaceModule('@sogni-ai/sogni-intelligence-client', {
  ClientEvent: {},
  SogniClientWrapper: class extends EventEmitter {
    async connect() {}
  },
});
replaceModule('discord.js', {
  GatewayIntentBits: {},
  Client: class extends EventEmitter {
    async login() {
      const say = (content, send) => this.emit('messageCreate', { author: { id: '1' }, content, attachments: new Map(), channel: { send } });
      setImmediate(() => say('!help', async () => {
        throw new Error('Missing Permissions');
      }));
      setTimeout(() => say('!start', async () => console.log('second reply delivered')), 200);
    }
  },
});
