<div align="center">

# Voyage Bots: Players for a Version 83 Server

**Bots that log in to a Voyage server like real players: they walk, talk, fight, party and help you through party quests.**
Pure JavaScript · Part of Voyage, with Voyage-Server

<br />

![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A5%2020-339933?style=flat-square&logo=nodedotjs&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-ready-2496ED?style=flat-square&logo=docker&logoColor=white)
[![Voyage-Server](https://img.shields.io/badge/Server-Voyage--Server-blue?style=flat-square)](https://github.com/comcad/Voyage-Server)

</div>

<br />

**Voyage Bots** fills a [Voyage-Server](https://github.com/comcad/Voyage-Server) world with other people playing. Each bot is a real client connection: it logs in through the login server, picks its character and enters a channel, and from then on sends exactly what a player's game sends, at a player's pace. Other players see them walk, jump, climb, sit, fight and chat; they can whisper them, party with them and take them along on a party quest.

Bots log in with the server's **bot key** instead of a password: the server makes bot accounts, hands the service a one-use login token for each login, and treats bots as players everywhere else. A web page makes bots, sends them in and out and shows what each is doing.

The repository holds the bot service, its page, and a Dockerfile for running it. It needs nothing from the other projects but the game server and the assets folder.


## 🧭 The Voyage Projects

| Project | What it does |
|---|---|
| [Voyage-Client](https://github.com/comcad/Voyage-Client) | The web client: serves the game to browsers and relays them to the game server |
| [Voyage-Server](https://github.com/comcad/Voyage-Server) | The game server: reads the assets, with an admin page and the bot key's routes |
| [Voyage-Editor](https://github.com/comcad/Voyage-Editor) | The map, item, NPC and quest editor |
| [Voyage-Wz-Extractor](https://github.com/comcad/Voyage-Wz-Extractor) | Turns your own `.wz` files into the assets folder the others read |
| **Voyage-Bots** (this one) | Bots that play on the server like real players |

## ✨ Features

| | Area | What's included |
|---|---|---|
| 🔑 | **Logging in** | A bot key on the server, bot accounts with no password, a one-use token per login; every login screen walked as the game does (world, channel, character list, making the character the first time) |
| 🚶 | **Moving** | The game's foothold physics: walking, slopes, jumping, dropping through floors, ladders and ropes, portals; movement sent in the game's own elements every half second |
| 🧭 | **Finding the way** | Each map's platforms and every jump, drop, down-jump, ladder and inner portal between them, found by trying them with the same physics; routes across maps through the portals |
| ⚔️ | **Fighting** | The weapon's own attack pose and speed, damage under the game's maximum for the stats and weapon (so the server never flags it), monsters' touches, potions, natural recovery, looting, dying and going back to town |
| 👾 | **Monsters** | Monsters the server hands a bot to control walk as they do in the game: a path about a second ahead, sent, then the next after the server answers |
| 🧑‍🤝‍🧑 | **Roles** | *Townsperson* (strolls, sits on benches, stands around, goes AFK, quests, moves on to other towns), *grinder* (picks a map near its level, fights, rests, goes back to town), *merchant* (calls out its ads in the Free Market, trades, keeps a shop), *party quest helper* (joins the party of whoever it may help and sees them through the quest), *leader* (gets a party quest or boss hunt up). A bot's role follows what it does (in the Free Market a merchant, out hunting a grinder, about town a townsperson) and changes through the day, a stint at a time |
| 🗝️ | **Kerning PQ** | Cloto's question and the coupons, passes to the leader, the rope, platform and barrel stages worked through together, stage 5's passes, the prize and the bonus stage |
| 💬 | **Talking** | Short lines in the voice of the game's own players: greetings, answers to whispers and party chat, "gz" for a level up; party invites answered |
| 🤖 | **Language models** | Optional: answers (and the odd remark) from a model playing each bot: the **Claude API**, **Ollama**, **llama.cpp**'s server, **LM Studio** or any OpenAI-compatible endpoint, with limits and the built-in lines as the fallback |
| 🌅 | **Daily life** | Bots come and go by themselves in play sessions, never more than you allow, with quiet hours |
| 🖥️ | **The page** | Make bots (one, or ten like it) with a look preview drawn from the game's own art; send them in and out one at a time or together; tell one to go to a map, follow a player or ask to join their party; watch every bot live with its log |

## 🧰 Requirements

* **[Voyage-Server](https://github.com/comcad/Voyage-Server)** with a bot key (`VOYAGE_BOT_API_KEY` in its `.env`) and its admin port reachable
* **The assets folder** the Voyage WZ Extractor made from your own game files
* **Node.js 20 or later**, or **Docker**

## 🚀 Running it

1. Copy `.env.example` to `.env` and fill it in: the same bot key as the server's, and a password for the page.
2. Start it:

```bash
docker compose up --build -d
```

or without Docker:

```bash
npm install && npm start
```

3. Open `http://<this machine>:3012/`, sign in, make some bots and send them in.

Without a page password the page only answers the machine it runs on.

## ⚙️ Settings

`.env` (never committed):

| Setting | What it is |
|---|---|
| `VOYAGE_BOT_API_KEY` | The server's bot key |
| `VOYAGE_BOTS_PASSWORD` | The page's password |
| `VOYAGE_BOTS_PORT` | The page's port (3012) |
| `VOYAGE_SERVER_HOST`, `VOYAGE_LOGIN_PORT`, `VOYAGE_ADMIN_URL` | Where the game server is |
| `VOYAGE_ASSETS` | The assets folder |
| `ANTHROPIC_API_KEY` | Optional: a Claude API key for the language model (it can also be set on the page) |

On the page: how many bots may be in the game, how busy they are, daily life and quiet hours, and the language model (provider, model, address, key, requests a minute).

The bots, their settings and what is built from the assets (the portal and equipment indexes) are kept in `data/`, which is never committed. A language model's key set on the page goes to `data/secrets.json`, readable by its owner only.

## 🤖 Language models

| Provider | Address | Notes |
|---|---|---|
| Claude API | (Anthropic's) | Uses the official SDK; default model `claude-opus-5-5` at low effort, with the server-side refusal fallback on |
| Ollama | `http://127.0.0.1:11434` | Any model you have pulled |
| llama.cpp server | `http://127.0.0.1:8080` | Its OpenAI-compatible endpoint |
| LM Studio | `http://127.0.0.1:1234` | Its OpenAI-compatible endpoint |
| OpenAI-compatible | any | vLLM, OpenRouter and others; a key if it needs one |

Each bot gets a short persona (its name, level, job, personality, where it is and what it is doing) and answers in one short chat line. The page's **Test** button shows a sample answer. When the model is off, slow, over its limits or gives nothing usable, the built-in lines answer instead.

## 🗂️ Layout

```
src/
├── main.mjs              the service and its page
├── service.mjs           all the bots: making them, in and out, the scheduler, orders, daily life
├── serverapi.mjs         the server's bot routes
├── llm.mjs               language models
├── net/                  the game protocol: encryption, packets, login, the channel session
├── world/                maps, physics, the body, finding the way, monsters, training maps
├── bot/                  a bot, its roles, fighting, looks, chat
├── pq/                   party quests (Kerning PQ)
└── web/server.mjs        the page's server
public/                   the page
tools/                    tests run against a live server
```
