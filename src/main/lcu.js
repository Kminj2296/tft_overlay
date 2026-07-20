'use strict';

/**
 * LCU (League Client Update) connector for macOS.
 *
 * Discovers the running League Client's local API credentials, then polls the
 * gameflow phase so the overlay can react in real time (lobby / champ-select /
 * augment-select / in-game). Riot does NOT expose a live TFT board API, so this
 * is the reliable real-time signal we have on macOS.
 *
 * Credential discovery order:
 *   1. lockfile at known macOS paths
 *   2. `ps` scan of the LeagueClientUx process arguments (fallback)
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { execFile } = require('child_process');
const { EventEmitter } = require('events');

const LOCKFILE_PATHS = [
  path.join(
    os.homedir(),
    'Library/Application Support/Riot Games/League of Legends/lockfile'
  ),
  '/Applications/League of Legends.app/Contents/LoL/lockfile',
];

// Accept the client's self-signed certificate. Traffic never leaves localhost.
const insecureAgent = new https.Agent({ rejectUnauthorized: false });

function parseLockfileContent(content) {
  // Format: LeagueClient:<pid>:<port>:<password>:<protocol>
  const parts = content.trim().split(':');
  if (parts.length < 5) return null;
  return { port: parts[2], password: parts[3], protocol: parts[4] };
}

function readLockfile() {
  for (const p of LOCKFILE_PATHS) {
    try {
      const content = fs.readFileSync(p, 'utf8');
      const parsed = parseLockfileContent(content);
      if (parsed) return parsed;
    } catch (_) {
      // try next path
    }
  }
  return null;
}

function scanProcessArgs() {
  return new Promise((resolve) => {
    // -o args= prints the full command line without the header row.
    execFile('ps', ['-A', '-o', 'args='], { maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err || !stdout) return resolve(null);
      const line = stdout
        .split('\n')
        .find((l) => l.includes('LeagueClientUx') && l.includes('--app-port'));
      if (!line) return resolve(null);

      const portMatch = line.match(/--app-port=([0-9]+)/);
      const tokenMatch = line.match(/--remoting-auth-token=([\w-]+)/);
      if (!portMatch || !tokenMatch) return resolve(null);

      resolve({ port: portMatch[1], password: tokenMatch[1], protocol: 'https' });
    });
  });
}

async function discoverCredentials() {
  const fromLockfile = readLockfile();
  if (fromLockfile) return fromLockfile;
  return scanProcessArgs();
}

function lcuRequest(creds, endpoint) {
  return new Promise((resolve, reject) => {
    const auth = 'Basic ' + Buffer.from(`riot:${creds.password}`).toString('base64');
    const req = https.request(
      {
        host: '127.0.0.1',
        port: creds.port,
        path: endpoint,
        method: 'GET',
        agent: insecureAgent,
        headers: { Authorization: auth, Accept: 'application/json' },
        timeout: 4000,
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            try {
              resolve(body ? JSON.parse(body) : null);
            } catch (e) {
              reject(e);
            }
          } else {
            reject(new Error(`LCU ${endpoint} -> HTTP ${res.statusCode}`));
          }
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('LCU request timeout')));
    req.end();
  });
}

class LcuConnector extends EventEmitter {
  constructor({ pollInterval = 2000 } = {}) {
    super();
    this.pollInterval = pollInterval;
    this.creds = null;
    this.connected = false;
    this.lastPhase = null;
    this.timer = null;
  }

  start() {
    if (this.timer) return;
    this.tick();
    this.timer = setInterval(() => this.tick(), this.pollInterval);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async tick() {
    if (!this.creds) {
      this.creds = await discoverCredentials();
      if (!this.creds) {
        this._setConnected(false);
        return;
      }
    }

    try {
      const phase = await lcuRequest(this.creds, '/lol-gameflow/v1/gameflow-phase');
      this._setConnected(true);
      const normalized = typeof phase === 'string' ? phase : String(phase);
      if (normalized !== this.lastPhase) {
        this.lastPhase = normalized;
        this.emit('phase', normalized);
      }
    } catch (_) {
      // Client likely closed; drop creds and rediscover next tick.
      this.creds = null;
      this._setConnected(false);
    }
  }

  _setConnected(value) {
    if (value !== this.connected) {
      this.connected = value;
      this.emit('connection', value);
      if (!value) {
        this.lastPhase = null;
        this.emit('phase', 'None');
      }
    }
  }
}

module.exports = { LcuConnector, discoverCredentials };
