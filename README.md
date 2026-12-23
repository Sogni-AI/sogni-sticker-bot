
# Sogni AI Sticker Bot

A battle-tested Telegram and Discord bot for generating AI-powered stickers, **powered by [Sogni Supernet](https://www.sogni.ai/supernet)**. This bot will generate images on-demand and convert them into stickers you can easily share.

## Sample Stickers

This bot can generate fun, unique stickers via chat prompt:

<img src="https://raw.githubusercontent.com/Sogni-AI/sogni-sticker-bot/main/assets/example-prompt.jpg" alt="Chat prompt example" width="600"/>

*Chat prompt example*

<img src="https://raw.githubusercontent.com/Sogni-AI/sogni-sticker-bot/main/assets/example-stickers.jpg" alt="Sticker examples" width="600"/>

*Sticker examples*

Want to create sticker packs from a collection of generated stickers? Details in our [official documentation](https://docs.sogni.ai/learn/telegram-ai-sticker-bot).

## How It Works

1. Users type a command (`!generate <prompt>`) in your Telegram/Discord server or DM.  
2. The bot connects to **Sogni Supernet** to generate native transparent stickers with **Ming Image 0.2 Design** (`ming_image_02_design_int8_convrot`) by default — with opt-in support for **Seedream 5.5** (`--seedream`), **GPT Image 2.6** (`--gpt`), or **FLUX.1 Schnell + Supernet BiRefNet** (`--flux`), plus automatic fallback if Ming workers are unavailable.  
3. The transparent PNGs are converted cleanly to 512×512 WebP (Telegram) or PNG (Discord) stickers preserving full RGBA alpha!

### Why Sogni?

[Sogni.ai](https://www.sogni.ai) is an all-in-one AI toolkit that harnesses a high-speed and extremely scalable “Supernet” dedicated to creative AI tasks. By using Sogni, you get:

- Fast, cheap, on-demand image generation.
- Built-in NSFW filtering and safety checks.
- Cross-platform usage (web, mobile, Mac, iOS) with a single account.
- A robust environment that supports concurrency and stable performance.

You’ll need **a free Sogni username and password** to use this bot. You can create an account:

- In the **[Sogni Mac Studio Pro](https://www.sogni.ai/studio)** or **[Sogni Pocket (iOS)](https://www.sogni.ai/pocket)**, or  
- At the **[Sogni Web App](https://www.sogni.ai/sogni-web)** (click “Sign Up”)

---

## Running Your Own Bot

This bot can run in two modes at once (Telegram and/or Discord). If you only want to run one platform, that’s fine too—just add the corresponding token(s) in the .env. described below.

### 1. Clone or Download

```
git clone https://github.com/Sogni-AI/sogni-sticker-bot.git
cd sogni-sticker-bot
```

### 2. Install Dependencies

```
npm install
```

### 3. Set Up Environment Variables

Create a `.env` file (or use environment variables in your hosting platform) with the following:

```bash
TELEGRAM_BOT_TOKEN=xxx
DISCORD_BOT_TOKEN=yyy

SOGNI_USERNAME=mySogniUsername
SOGNI_PASSWORD=mySogniPassword

APP_ID=stickerbot
SOGNI_BOT_DATA_DIR=./data
DEFAULT_BATCH_SIZE=5
# Optional: ming (default), seedream, gpt, or flux
STICKER_MODEL=ming
```

- **TELEGRAM_BOT_TOKEN**: Provided by [@BotFather](https://t.me/BotFather) after creating a Telegram bot.  
- **DISCORD_BOT_TOKEN**: Create a bot in the [Discord Developer Portal](https://discord.com/developers/applications), then copy the bot token.  
- **SOGNI_USERNAME** & **SOGNI_PASSWORD**: Your free Sogni account credentials.  
- **APP_ID**: Any string that uniquely identifies your bot. Defaults to “stickerbot,” but you can set any name you like.  
- **SOGNI_BOT_DATA_DIR**: Optional writable directory for bot state like Telegram whitelist/blacklist config. Defaults to the current working directory.  
- **DEFAULT_BATCH_SIZE**: Default sticker count for private Telegram chats (1–16, defaults to `5`).  
- **STICKER_MODEL**: Optional default sticker model (`ming` [default], `seedream`, `gpt`, or `flux`). Users can also override per prompt with `--seedream`, `--gpt`, or `--flux`.  

### 4. Create a Telegram Bot (If You Want Telegram)

1. Open [BotFather](https://t.me/BotFather) on Telegram.  
2. Send `/newbot` and follow the steps (choose a name, username, etc.).  
3. Copy the **HTTP API token** it gives you and paste it into your `.env` as `TELEGRAM_BOT_TOKEN`.  

### 5. Create a Discord Bot (If You Want Discord)

1. Go to the [Discord Developer Portal](https://discord.com/developers/applications).  
2. Create a new application, then go to **Bot** > **Add Bot**.  
3. Copy the **Bot Token** and paste it into `.env` as `DISCORD_BOT_TOKEN`.  
4. Invite the bot to your server by generating an invite link with the correct scopes and permissions (e.g., “Send Messages”, “Read Message History”, “Attach Files”).  

### 6. Run the Bot

```
npm start
```

Or if you use PM2:
```
pm2 start ecosystem.config.js
```

That’s it! The bot should connect to both Telegram and Discord if you provided both tokens.

---

## Using the Bot

- **Telegram**:  
  1. Type `!generate <prompt>` in your group or in a DM to the bot.  
  2. The bot will reply with AI-generated stickers.

- **Discord**:  
  1. Type `!generate <prompt>` in any channel where the bot can read messages.  
  2. The bot will DM or respond in the same channel with the generated stickers.

- **Model Overrides (Opt-In)**: Add `--seedream` (Seedream 5.5 transparent), `--gpt` (GPT Image 2.6 Flare transparent), or `--flux` (FLUX.1 Schnell + Supernet BiRefNet) to any `!generate` / `!imagine` prompt.

- **Repeat**: Use `!repeat` to generate more images based on your **previous** prompt, if you want more variations.

- **Daily Allowance**: Each person can make 1,000 stickers a day, of which 10 with Seedream or GPT Image, and 10 videos. All of it runs on the bot's own Sogni account. To change the numbers, edit `lib/stickerLimits.js` and `MAX_VIDEOS_PER_DAY`.

**Admins** in Telegram can use slash commands to manage whitelists and blacklists, e.g.:
- `/addwhitelist cat,dog`  
- `/addblacklist spam,scam`  
- `/listwhitelist` and `/listblacklist`  
- `/clearwhitelist` and `/clearblacklist`

These commands ensure only certain words are allowed (or disallowed) in user prompts.

---

## Don’t Want to Host It Yourself?

You can **try or use the official Sogni sticker bot** instead of running your own:

- **Telegram**: [@SogniAIbot](https://t.me/SogniAIbot)  
- **Discord**: In the official [Sogni Community server](https://discord.sogni.ai).  

If you’re an admin of your group or server, you can invite the official bot to your community. Then you can set whitelists of words that must be used and blacklists of words that can’t be used, just like you would if you hosted your own.

---

## Contributing

Feel free to open issues or pull requests to improve the code or documentation.

---

## License

MIT License.

---

**Powered by [Sogni.ai Supernet](https://www.sogni.ai/supernet).**  
Contact us on [Telegram](https://t.me/sogniai) or [Discord](https://discord.sogni.ai) for help or suggestions!
