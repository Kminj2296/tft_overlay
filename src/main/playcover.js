'use strict';

/**
 * Detects the TFT mobile (iPad) app running on macOS through PlayCover.
 *
 * Since patch 18.1 the native macOS client is gone, so many Mac players run the
 * iPad app via PlayCover instead. That app has no LCU, so the only signal we
 * get is whether its process is alive. PlayCover installs apps under
 *   ~/Library/Containers/io.playcover.PlayCover/Applications/<bundle>.app/
 * so we scan `ps` for an executable living there whose path looks like TFT.
 */

const { execFile } = require('child_process');
const { EventEmitter } = require('events');

const PLAYCOVER_APPS_MARKER = 'io.playcover.PlayCover/Applications/';
// Matches the bundle id (com.riotgames.*tft*) or the app/executable name.
const TFT_PATTERN = /tft|teamfight/i;

function findPlayCoverTft() {
  return new Promise((resolve) => {
    execFile('ps', ['-A', '-o', 'args='], { maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err || !stdout) return resolve(false);
      const found = stdout
        .split('\n')
        .some((l) => l.includes(PLAYCOVER_APPS_MARKER) && TFT_PATTERN.test(l));
      resolve(found);
    });
  });
}

class PlayCoverWatcher extends EventEmitter {
  constructor({ pollInterval = 3000 } = {}) {
    super();
    this.pollInterval = pollInterval;
    this.running = false;
    this.timer = null;
  }

  start() {
    if (this.timer || process.platform !== 'darwin') return;
    this.tick();
    this.timer = setInterval(() => this.tick(), this.pollInterval);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async tick() {
    const running = await findPlayCoverTft();
    if (running !== this.running) {
      this.running = running;
      this.emit('running', running);
    }
  }
}

module.exports = { PlayCoverWatcher, findPlayCoverTft };
