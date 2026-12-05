/**
 * The service's own small store: data/bots.json holds every bot's definition (name, account, look, role...) and the
 * settings. Written whole, through a temporary file, a moment after each change.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.mjs';
import { DEFAULT_LLM } from './llm.mjs';

export const DEFAULT_SETTINGS = {
  maxOnline: 30,            // bots in the game at most
  busy: 1,                  // how often they do and say things: 0.2 quiet to 2 busy
  quietHours: { on: false, from: 2, to: 8 },   // local hours when the daily life logs everyone out
  dailyLife: false,         // bots log in and out by themselves through the day
  keepOut: [104040000],     // maps bots never go to on their own
  runs: true,               // bots get party quests and boss hunts up among themselves, to earn
  maxRuns: 3,               // runs being got up or under way at once, at most
  llm: { ...DEFAULT_LLM },  // talking through a language model (llm.mjs)
};

export class Store {
  constructor(dir = config.data) {
    this.file = path.join(dir, 'bots.json');
    fs.mkdirSync(dir, { recursive: true });
    let data = {};
    try { data = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { /* a new store */ }
    this.bots = data.bots || [];
    this.settings = { ...DEFAULT_SETTINGS, ...(data.settings || {}) };
    this.settings.quietHours = { ...DEFAULT_SETTINGS.quietHours, ...(data.settings?.quietHours || {}) };
    this.settings.llm = { ...DEFAULT_LLM, ...(data.settings?.llm || {}) };
    // secrets (a language model's API key) in a file of their own, readable by this user only, never sent to the page
    this.secretsFile = path.join(dir, 'secrets.json');
    try { this.secrets = JSON.parse(fs.readFileSync(this.secretsFile, 'utf8')); } catch { this.secrets = {}; }
    this.nextId = data.nextId || this.bots.reduce((m, b) => Math.max(m, b.id), 0) + 1;
    this.timer = null;
  }

  add(def) { def.id = this.nextId++; def.created = Date.now(); this.bots.push(def); this.save(); return def; }
  remove(id) { this.bots = this.bots.filter((b) => b.id !== id); this.save(); }
  get(id) { return this.bots.find((b) => b.id === id); }

  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.saveNow(), 300);
  }
  saveSecrets() { fs.writeFileSync(this.secretsFile, JSON.stringify(this.secrets), { mode: 0o600 }); fs.chmodSync(this.secretsFile, 0o600); }

  saveNow() {
    clearTimeout(this.timer);
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ nextId: this.nextId, settings: this.settings, bots: this.bots }, null, 1));
    fs.renameSync(tmp, this.file);
  }
}
