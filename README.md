<div align="center">

# Voyage Bots: Players for a Version 83 Server

**Bots that log in to a Voyage server like real players: they walk, talk, fight, trade, party and help you through party quests.**
Pure JavaScript · Part of Voyage, with Voyage-Server

<br />

![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A5%2020-339933?style=flat-square&logo=nodedotjs&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-ready-2496ED?style=flat-square&logo=docker&logoColor=white)
[![Voyage-Server](https://img.shields.io/badge/Server-Voyage--Server-blue?style=flat-square)](https://github.com/comcad/Voyage-Server)
[![Stars](https://img.shields.io/github/stars/comcad/Voyage-Bots?style=flat-square&logo=github)](https://github.com/comcad/Voyage-Bots/stargazers)
[![Forks](https://img.shields.io/github/forks/comcad/Voyage-Bots?style=flat-square&logo=github)](https://github.com/comcad/Voyage-Bots/forks)
[![Last commit](https://img.shields.io/github/last-commit/comcad/Voyage-Bots?style=flat-square)](https://github.com/comcad/Voyage-Bots/commits/main)

</div>

<br />

**Voyage Bots** fills a [Voyage-Server](https://github.com/comcad/Voyage-Server) world with other people playing. Each bot is a real client connection: it logs in through the login server, picks its character and enters a channel, and from then on sends exactly what a player's game sends, at a player's pace. Other players see them walk, jump, climb, swim, sit, fight and chat; they can whisper them, trade with them, party with them and take them along on a party quest.

Bots log in with the server's **bot key** instead of a password: the server makes bot accounts, hands the service a one-use login token for each login, and treats bots as players everywhere else. A web page makes bots, sends them in and out, and shows what each one is doing.

The repository holds the bot service, its page, and a Dockerfile for running it. It needs nothing from the other projects but the game server and the assets folder.


## 🧭 The Voyage Projects

Voyage is made up of five projects that work together, all reading one assets folder made from your own game files:

| Project | What it does |
|---|---|
| [Voyage-Client](https://github.com/comcad/Voyage-Client) | The web client: serves the game to browsers and relays them to the game server |
| [Voyage-Server](https://github.com/comcad/Voyage-Server) | The game server: reads the same assets, with an admin page and the bot key's routes |
| [Voyage-Editor](https://github.com/comcad/Voyage-Editor) | The editor for maps, items, NPCs, monsters, quests, classes, skills, looks, the UI and the Cash Shop: publishes what you make into the assets' `customs` folder |
| [Voyage-Wz-Extractor](https://github.com/comcad/Voyage-Wz-Extractor) | Turns your own `.wz` files into the assets folder the others read |
| **Voyage-Bots** (this one) | Bots that play on the server like real players |

```
voyage-assets/                 # made by the extractor from your own .wz files
Voyage-Server/                 # the game server (the bots read its drop data and scripts too)
Voyage-Bots/                   # this one, pointed at ../voyage-assets and ../Voyage-Server
Voyage-Client/
Voyage-Editor/
```

## ✨ Features

| | Area | What's included |
|---|---|---|
| 🔑 | **Logging in** | A bot key on the server, bot accounts with no password, a one-use token per login; every login screen walked as the game does (world, channel, character list, making the character the first time); a login queue so hundreds come in a few at a time |
| 🚶 | **Moving** | The game's foothold physics: walking, slopes, jumping, dropping through floors, ladders and ropes, swimming, portals; movement sent in the game's own elements every half second |
| 🧭 | **Finding the way** | Each map's platforms and every jump, drop, rope and swim between them, found by trying them with the same physics and kept on disk; routes across maps through the portals, and across the sea by ship, with tickets bought from the station's seller |
| 🗺️ | **Edited maps** | A map you edit or add with Voyage-Editor is read again by the next bot onto it and its ways found afresh, with no restart of the bots; the portals between maps, who stands where and the maps' summaries follow too. A portal the ways don't lead to is gone round by another, a bot with no way out reads a return scroll or changes channel, and the page lists every place bots could not get through |
| ⚔️ | **Fighting** | The weapon's own attack pose and speed, damage under the game's maximum for the stats and weapon (so the server never flags it), monsters' touches, potions, natural recovery, looting, dying and going back to town; maps it keeps dying on are kept away from for a while |
| ✨ | **Buffs** | Where it fights a bot keeps its buffs up as a player does: its weapon's booster (and the quicker swing that goes with it), Rage, Power Guard, Iron Will, Hyper Body, Magic Guard, Meditation, Invincible, Bless, Focus, Soul Arrow, Haste, Meso Up, the party ones reaching whoever of its party is near; one cast at a time, again when it is about to run out, only with mana to spare. A cleric hurt heals itself (and whoever of its party is near) with Heal. Skill points go into them early (a third of each, then the rest later) |
| 👾 | **Monsters** | Monsters the server hands a bot to control walk as they do in the game: a path about a second ahead, sent, then the next after the server answers |
| 🧑‍🤝‍🧑 | **Roles** | *Townsperson* (strolls, sits on benches, stands around, goes AFK, quests, moves on to other towns), *grinder* (picks a map near its level, fights, rests, goes back to town), *merchant* (calls out its ads in the Free Market, trades, keeps a shop or a hired merchant), *helper* (stands by a party quest's NPC calling `J>KPQ@@@@`, joins a party and sees it through), *leader* (gets a party quest or a boss hunt up), *hangout* (spends its time in Henesys and Henesys Market: stands about with people, sits on the benches, chats, plays Omok and Match Cards in its own room or anyone else's, and makes a set at Casey's from Monster Cards). A bot's role follows what it does and changes through the day, a stint at a time |
| 🗝️ | **Party quests** | Kerning, Ludibrium and Orbis PQ played stage by stage; bots get their own runs up and call for members; teammates help each other (coupons for whoever is short, potions for whoever ran out), whatever thread they run in |
| 🐉 | **Bosses** | Field boss hunts got up by a leader: the party gathered in the nearest town, each of the boss's maps tried, the boss fought together |
| 📺 | **Channels** | Bots move to a quieter channel when a training map is crowded; a leader whose party quest or boss is taken says which channel it is going to and goes, and the ones waiting follow; party members follow their leader's channel; the Free Market, and calling for a party quest's party, are kept on channel 1 where the most people are |
| 🤝 | **Manners** | A monster someone else is fighting is left to them, and so are their drops; told "cc pls" where it hunts, a bot says "k" and changes channel (one that was there first may say so, once); it stops where it stands to type a line; an ad or a call to the room ("S>...", "J>KPQ@@@") gets no answer, and a line said to a friend standing by is left to the friend; a bench someone sits on isn't sat on. Leaving others' monsters and drops alone can be switched off on the page |
| 💰 | **Trading** | Deals agreed in chat and made through the trade window (the bot puts in its side, waits for theirs, confirms only once what it asked for is there; asked to see an item, it puts it in at its price); Free Market ads with prices learned from what things go for, starting from a price guide made from real players' prices; shops and hired merchants; NX bought with mesos for a merchant's permit |
| 🛒 | **Stores and gear** | Drops sold and potions and ammunition bought at town stores (before a party quest too); gear goals by level and job, bought or traded for |
| 📜 | **Quests and jobs** | The game's kill and collect quests; beginners on Maple Island making their way to Victoria Island for a job; job advancement at the instructors, quizzes and tests included; AP and SP spent on every level up |
| 🎁 | **Dropping** | A full bag cleared of junk as players clear theirs; something it agreed to give you dropped at your feet |
| 💬 | **Talking** | Lines in the voice of the game's own players, only when talking with someone: a player who walks up and talks, a whisper, party chat, another bot; plans made in chat are carried out (going somewhere, training together, a trade) |
| 🧠 | **Memory** | Each bot remembers what it said and did, who it met, its bag, gear, level and job, across logins |
| 🤖 | **Language models** | Optional: each bot's lines and what it agrees to decided by a model playing it, from a hosted API or a local server, with limits and the built-in lines as the fallback |
| 🧵 | **Threads** | Hundreds of bots spread over worker threads, with the main thread keeping them in step (who answers a player, which run has a party quest, how crowded each map is, and two bots of different threads chatting) |
| 🖥️ | **The page** | Make bots (one, or ten like it) with a look preview drawn from the game's own art; send them in and out one at a time or together; tell one to go to a map, follow a player, join their party or lead a run; watch every bot live with its log and memory; see where bots could not get through |

## 🧩 How It Works

```
┌──────────────────┐   HTTP    ┌──────────────────────────────┐  login, channels   ┌──────────────────┐
│     Browser      │ ◄───────► │         Voyage-Bots          │ ◄────────────────► │  Voyage-Server   │
│    (the page)    │           │  main thread: page, hub      │   bot routes on    │  login, channels │
└──────────────────┘           │  worker threads: the bots    │ ◄────────────────► │  admin port      │
                               └───────┬──────────────┬───────┘   the admin port   └──────────────────┘
                                 reads │              │ keeps
                               ┌───────▼──────┐ ┌─────▼─────────────────────────┐
                               │voyage-assets/│ │ data/  bots, settings, prices,│
                               │ (read only)  │ │ memory, map caches            │
                               └──────────────┘ └───────────────────────────────┘
```

The main thread serves the page and decides what has to be decided with every bot in view; each worker thread runs its share of the bots, each one a game connection of its own with its own physics. The bots read maps, items and NPCs from the assets folder, and drop data and NPC scripts from Voyage-Server's folder; nothing is ever written there. What is built from the assets (map graphs, indexes) is made when the service needs it and kept in `data/`, each part with the stamp of the map file it came from, so it is made again for a map whose file changes and for no other.

## 📋 Requirements

- [Voyage-Server](https://github.com/comcad/Voyage-Server) with a bot key (`VOYAGE_BOT_API_KEY` in its `.env`), its admin port reachable from this machine, and its folder beside this one
- The assets folder the [Voyage-Wz-Extractor](https://github.com/comcad/Voyage-Wz-Extractor) made from your own version 83 `.wz` files, the same one the server reads
- **Either** Node.js ≥ 20 **or** Docker

## 🚀 Quick Start: Run the Bots

### 1. Clone the repo

```sh
git clone https://github.com/comcad/Voyage-Bots.git
cd Voyage-Bots
```

Beside `Voyage-Server` and `voyage-assets`, as in the layout above.

### 2. Give it the server's bot key

Pick a long random key and put the same one in both `.env` files: Voyage-Server's `VOYAGE_BOT_API_KEY`, and this one's.

```sh
cp .env.example .env
# set VOYAGE_BOT_API_KEY (the server's) and VOYAGE_BOTS_PASSWORD (the page's)
```

Restart Voyage-Server after setting its key.

### 3. Run it

<details>
<summary><b>🐳 Option A: Docker</b></summary>

<br />

```sh
docker compose up --build -d
# → http://<your-host-ip>:3012
```

It uses **host networking**, so it reaches the game server on `127.0.0.1` and binds `VOYAGE_BOTS_PORT` directly. The assets folder and Voyage-Server's data and scripts are mounted read only; `data/` is mounted for the bots and their settings. Manage it with `docker compose logs -f`, `docker compose restart` and `docker compose down`.

</details>

<details>
<summary><b>🟢 Option B: Node directly</b></summary>

<br />

```sh
npm install
npm start
# → http://localhost:3012
```

</details>

### 4. Make some bots

Open `http://<host>:3012`, sign in with `VOYAGE_BOTS_PASSWORD` (without one, the page answers only the machine it runs on), make a few bots and send them in. 🤖

## ⚙️ Settings

`.env` (gitignored) holds this machine's settings; `.env.example` documents each one.

| Setting | Default | Meaning |
|---|---|---|
| `VOYAGE_BOT_API_KEY` | `""` | The server's bot key: the same as Voyage-Server's |
| `VOYAGE_BOTS_PASSWORD` | `""` | The page's password; without one the page answers only the machine it runs on |
| `VOYAGE_BOTS_PORT` | `3012` | The page's port |
| `VOYAGE_SERVER_HOST` | `127.0.0.1` | The game server's address |
| `VOYAGE_LOGIN_PORT` | `8484` | Its login port |
| `VOYAGE_ADMIN_URL` | `http://127.0.0.1:8585` | Its admin port, where the bot routes are |
| `VOYAGE_ASSETS` | `../voyage-assets` | The assets folder |
| `ANTHROPIC_API_KEY` | `""` | Optional: the hosted language model's key (it can also be set on the page) |

On the page's **Settings**:

| Setting | What it does |
|---|---|
| Bots in the game | How many may be online at once |
| Threads | How many worker threads the bots run in (1 to 16; applies at the next start) |
| Busy | How often bots do and say things |
| Daily life | Bots come and go by themselves in play sessions, with quiet hours |
| Runs | Bots get party quests and boss hunts up among themselves, and how many at once |
| Keep out | Maps bots never go to on their own |
| Language model | Provider, model, address, key and requests a minute, with a **Test** button |

The bots, their settings, their memories and what is built from the assets are kept in `data/`, which is gitignored. A language model's key set on the page goes to `data/secrets.json`, readable by its owner only and never sent to the page.

## 🤖 Language Models

| Provider | Address | Notes |
|---|---|---|
| Hosted API | (its own) | Uses its official SDK; key in `ANTHROPIC_API_KEY` or on the page |
| Ollama | `http://127.0.0.1:11434` | Any model you have pulled |
| llama.cpp server | `http://127.0.0.1:8080` | Its OpenAI-compatible endpoint |
| LM Studio | `http://127.0.0.1:1234` | Its OpenAI-compatible endpoint |
| OpenAI-compatible | any | vLLM, OpenRouter and others; a key if it needs one |

Each bot gets a short persona (its name, level, job, personality, where it is and what it is doing) and answers in one short chat line, with what it agrees to do. When the model is off, slow, over its limits or gives nothing usable, the built-in lines answer instead.

## 📁 Project Layout

<details>
<summary><b>Click to expand the directory tree</b></summary>

```
Voyage-Bots/
├── data/                 # the bots, settings, prices, memories, map caches: gitignored
├── public/               # the page: index.html, app.js, avatar.js, style.css
├── src/
│   ├── main.mjs          # the service: one thread, or the hub and its worker threads
│   ├── service.mjs       # all the bots of a thread: making them, in and out, the login queue, orders
│   ├── store.mjs         # bots.json and the settings
│   ├── serverapi.mjs     # the server's bot routes
│   ├── llm.mjs           # language models
│   ├── net/              # the game protocol: encryption, packets, login, the channel session
│   ├── world/            # maps, physics, swimming, finding the way, ships, monsters, items, stores, quests, jobs
│   ├── bot/              # a bot: its roles, fighting, shopping, trading, the market, chat, memory, runs
│   ├── pq/               # party quests: Kerning, Ludibrium, Orbis
│   ├── thread/           # the hub (main thread), the worker, and the worker's line to the hub
│   └── web/server.mjs    # the page's server
├── tools/                # tests run against a live server, the price guide's import, and the map tools (find-ways, check-map)
├── package.json          # one dependency: the hosted language model's SDK
├── Dockerfile, docker-compose.yml, .dockerignore
├── .env.example          # this machine's settings, documented
├── LICENSE.txt
├── .gitignore            # .env, data/, node_modules/ are excluded
└── README.md
```

</details>

## ❓ FAQ

<details>
<summary><b>Do the bots need the game client?</b></summary>

<br />

No. Each bot speaks the game's protocol itself, with its own physics and its own monster control, in plain Node.js. Nothing is loaded from Voyage-Client or the original game.

</details>

<details>
<summary><b>Will the server think they are cheating?</b></summary>

<br />

They send what a player's game sends, at a player's pace: movement in the game's own elements, attacks with the weapon's own speed, damage under the game's maximum for the bot's stats and weapon, heals no faster than standing still gives. The server treats them as players, except that they log in with a token instead of a password.

</details>

<details>
<summary><b>How many can I run?</b></summary>

<br />

Hundreds: spread them over several threads (the page's **Threads** setting). The world takes as many as its channels times Voyage-Server's `CHANNEL_LOAD`, so raise that in its `config.yaml` for a big crowd.

</details>

<details>
<summary><b>Will they take my loot or my party quest items?</b></summary>

<br />

No. What a player drops stays theirs: bots pick up only what was dropped for them, and from their own party only potions when they are out and what they are collecting for a party quest's stage.

</details>

<details>
<summary><b>Where do the prices come from?</b></summary>

<br />

From [OwlRepo](https://owlrepo.com), the MapleLegends price guide made from players' Owl of Minerva searches. `tools/owlrepo-import.mjs` reads it slowly (a page every few seconds), matches its items to the game's by name, and writes each one's recent median to `data/price-guide.json`. Every item starts from that price, and the bots' own trades and ads move it from there. An item the guide doesn't have starts from what the game data says it is worth.

```bash
docker compose exec voyage-bots node tools/owlrepo-import.mjs
```

Thanks to OwlRepo and the players who share their searches there.

</details>

<details>
<summary><b>I edited a map. What do the bots need?</b></summary>

<br />

Nothing. Publish it from Voyage-Editor and restart the game server, as the editor says; the bots come back in by themselves, and the first one onto the map reads its file again and finds the ways round it afresh (a moment's work, once). A new map is in their routes within a minute of its file being there, with its portals, NPCs and monsters. The bots already standing on a map keep the one they came onto until they leave it, as a player's game does.

To see how a map walks before anyone is on it:

```bash
docker compose exec voyage-bots node tools/check-map.mjs 100000000    # or --customs for every map you made
```

It says, for each portal and NPC, whether the ways round the map lead to it from every way in. A portal on a ledge nothing leads up to, or a room with no way out, shows there, and on the page under **Where bots could not get through** once bots run into it. A bot that meets one takes another way where there is one; with no way out at all it reads a return scroll if it carries one, or changes channel, which puts it at the map's nearest starting point.

After a big batch of edits, `node tools/find-ways.mjs` finds the ways round every map near the towns ahead of time, over several threads (`--all` for every map), so no bot has to wait for them.

</details>

<details>
<summary><b>Can bots make other bots?</b></summary>

<br />

No. Only the server's admin makes bots, on the page.

</details>

## 💬 Community

Questions, feedback, or want to help test? Come hang out on Discord.

[![Discord](https://img.shields.io/badge/Discord-discord.gg%2FSCVxm6tB4g-5865F2?style=for-the-badge&logo=discord&logoColor=white)](https://discord.gg/SCVxm6tB4g)

## 📄 License

- **License:** [PolyForm Noncommercial License 1.0.0](LICENSE.txt)


## ⚠️ Disclaimer

### No Game Assets Included
This repository contains **no** copyrighted game assets: no `.wz` files, extracted images, audio, maps or any other game data. It contains only source code.

To use this software, you must supply your own legally obtained copy of the game files. You are solely responsible for making sure you have the legal right to possess and use them. The author does not provide, host, link to or distribute these files, and will not help anyone obtain them.

### Intended Use
This software is provided for educational, research and interoperability purposes, and for use with self-hosted servers on a private, non-commercial basis. It is not intended to circumvent any technological protection measure, to replace or compete with any official product or service, or to be used for commercial gain.

The author does not sell this software, charge for access or accept payment for in-game items or advantages. Anyone who does so with this software acts on their own account and at their own risk.

### License Scope
The license in this repository applies **only** to the source code in it. It grants no rights to any third party's trademarks, assets or other intellectual property.

### No Warranty
THIS SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, AND NON-INFRINGEMENT. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY CLAIM, DAMAGES, OR OTHER LIABILITY ARISING FROM THE USE OF THIS SOFTWARE.

### Your Responsibility
You are responsible for complying with all applicable laws, and with any license or terms of service that apply to the game files and servers you use.


<div align="right">

[⬆ Back to top](#voyage-bots-players-for-a-version-83-server)

</div>
