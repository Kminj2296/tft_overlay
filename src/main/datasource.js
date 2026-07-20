'use strict';

/**
 * Data sources for the overlay.
 *
 *  - Community Dragon (공식 CDN, 안정): champions / traits / items / set data.
 *      https://raw.communitydragon.org/latest/cdragon/tft/<lang>.json
 *  - MetaTFT (비공식, ToS 위험, 깨질 수 있음): meta comps / win rates.
 *      호출은 사용자 머신에서 실행되며, 실패하면 번들 JSON으로 fallback.
 *
 * 전략: 디스크 캐시 우선 → 백그라운드 갱신 → 실패 시 번들(src/data) fallback.
 * 네트워크 요청은 메인 프로세스(Node)에서 수행해 렌더러 CORS를 피한다.
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const zlib = require('zlib');

const CDRAGON_URLS = [
  'https://raw.communitydragon.org/latest/cdragon/tft/ko_kr.json',
  'https://raw.communitydragon.org/latest/cdragon/tft/en_us.json',
];

// MetaTFT 비공식 엔드포인트. 응답 형식이 바뀌면 여기와 normalizeComps를 수정.
const METATFT_COMPS_URL =
  'https://api.metatft.com/tft-comps-api/comps?queue=1100&patch=current&days=7&rank=DIAMOND,MASTER,GRANDMASTER,CHALLENGER';

const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6시간

function httpGetJson(url, { headers = {}, timeout = 25000, redirects = 3 } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        timeout,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
          Accept: 'application/json, text/plain, */*',
          'Accept-Encoding': 'gzip, deflate',
          ...headers,
        },
      },
      (res) => {
        // follow redirects
        if (
          res.statusCode >= 300 &&
          res.statusCode < 400 &&
          res.headers.location &&
          redirects > 0
        ) {
          res.resume();
          const next = new URL(res.headers.location, url).toString();
          return resolve(httpGetJson(next, { headers, timeout, redirects: redirects - 1 }));
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          return reject(new Error(`GET ${url} -> HTTP ${res.statusCode}`));
        }

        const enc = res.headers['content-encoding'];
        let stream = res;
        if (enc === 'gzip') stream = res.pipe(zlib.createGunzip());
        else if (enc === 'deflate') stream = res.pipe(zlib.createInflate());

        const chunks = [];
        stream.on('data', (c) => chunks.push(c));
        stream.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch (e) {
            reject(e);
          }
        });
        stream.on('error', reject);
      }
    );
    req.on('timeout', () => req.destroy(new Error('request timeout')));
    req.on('error', reject);
  });
}

// --- Community Dragon parsing ---------------------------------------------

function pickLatestSet(cdragon) {
  const setData = Array.isArray(cdragon.setData) ? cdragon.setData : [];
  const withChamps = setData.filter(
    (s) => Array.isArray(s.champions) && s.champions.length > 0 && typeof s.number === 'number'
  );
  if (!withChamps.length) return null;
  return withChamps.reduce((a, b) => (b.number > a.number ? b : a));
}

function parseItems(cdragon) {
  const items = Array.isArray(cdragon.items) ? cdragon.items : [];
  const nameByApi = {};
  for (const it of items) if (it.apiName) nameByApi[it.apiName] = it.name;

  const components = new Set();
  const recipes = [];
  for (const it of items) {
    const comp = it.composition;
    if (Array.isArray(comp) && comp.length === 2) {
      const a = nameByApi[comp[0]] || comp[0];
      const b = nameByApi[comp[1]] || comp[1];
      if (a && b && it.name) {
        recipes.push({ a, b, result: it.name });
        components.add(a);
        components.add(b);
      }
    }
  }
  return {
    components: [...components].sort(),
    recipes,
  };
}

function parseTraits(set) {
  const traits = Array.isArray(set.traits) ? set.traits : [];
  return traits
    .map((t) => {
      const effects = Array.isArray(t.effects) ? t.effects : [];
      const breakpoints = effects
        .map((e) => e.minUnits)
        .filter((n) => typeof n === 'number')
        .sort((a, b) => a - b);
      return {
        name: t.name,
        desc: stripTags(t.desc || ''),
        breakpoints: breakpoints.map((count) => ({ count, effect: '' })),
      };
    })
    .filter((t) => t.name && t.breakpoints.length);
}

function parseChampions(set) {
  const champs = Array.isArray(set.champions) ? set.champions : [];
  return champs
    .filter((c) => c.name && typeof c.cost === 'number' && c.cost > 0 && c.cost <= 6)
    .map((c) => ({
      name: c.name,
      cost: c.cost,
      traits: Array.isArray(c.traits) ? c.traits : [],
    }));
}

function stripTags(s) {
  return String(s)
    .replace(/<[^>]+>/g, '')
    .replace(/%i:[^%]+%/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseCdragon(cdragon) {
  const set = pickLatestSet(cdragon);
  const items = parseItems(cdragon);
  return {
    setNumber: set ? set.number : null,
    setName: set ? set.name : null,
    items,
    traits: set ? parseTraits(set) : [],
    champions: set ? parseChampions(set) : [],
  };
}

// --- MetaTFT comps normalization ------------------------------------------

// 응답에서 comp 배열을 찾아 공통 스키마로 정규화. 형식이 다르면 null 반환.
function normalizeComps(json, champByName = {}) {
  const arr = findCompArray(json);
  if (!arr) return null;

  const comps = arr
    .map((c) => normalizeOneComp(c, champByName))
    .filter(Boolean)
    .slice(0, 20);
  return comps.length ? comps : null;
}

function findCompArray(json) {
  if (Array.isArray(json)) return json;
  if (!json || typeof json !== 'object') return null;
  for (const key of ['comps', 'results', 'data', 'compositions']) {
    if (Array.isArray(json[key])) return json[key];
  }
  // one level deeper
  for (const v of Object.values(json)) {
    if (Array.isArray(v) && v.length && typeof v[0] === 'object') return v;
  }
  return null;
}

function num(...vals) {
  for (const v of vals) if (typeof v === 'number' && !Number.isNaN(v)) return v;
  return null;
}

function normalizeOneComp(c, champByName) {
  if (!c || typeof c !== 'object') return null;

  const name =
    c.name || c.comp_name || c.title || c.cluster_name || c.line_of_play || '조합';
  const avgPlace = num(c.avg_placement, c.avgPlacement, c.placement, c.avg_place);
  const winRate = num(c.win_rate, c.winRate, c.top1, c.top1_rate);
  const pickRate = num(c.pick_rate, c.pickRate, c.play_rate, c.playRate);

  const rawUnits = c.units || c.champions || c.core_units || [];
  const units = (Array.isArray(rawUnits) ? rawUnits : [])
    .map((u) => (typeof u === 'string' ? u : u.name || u.character_id || u.unit || u.apiName))
    .filter(Boolean)
    .map((n) => champByName[n] || n)
    .slice(0, 12);

  const rawTraits = c.traits || c.synergies || [];
  const traits = (Array.isArray(rawTraits) ? rawTraits : [])
    .map((t) => (typeof t === 'string' ? t : t.name || t.trait))
    .filter(Boolean)
    .slice(0, 6);

  const rawItems = c.top_items || c.carry_items || c.items || [];
  const carryItems = (Array.isArray(rawItems) ? rawItems : [])
    .map((i) => (typeof i === 'string' ? i : i.name || i.item))
    .filter(Boolean)
    .slice(0, 6);

  const tier = c.tier || placementToTier(avgPlace);

  return {
    name: String(name),
    tier,
    playstyle:
      (avgPlace ? `평균 등수 ${avgPlace.toFixed ? avgPlace.toFixed(2) : avgPlace}` : '') +
      (pickRate ? ` · 픽률 ${fmtPct(pickRate)}` : ''),
    carry: units[0] || '',
    carryItems,
    units,
    traits,
    winRate: winRate != null ? fmtPct(winRate) : '',
    levelPlan: '',
    positioning: '',
    _source: 'MetaTFT',
  };
}

function fmtPct(v) {
  const n = v > 1 ? v : v * 100;
  return `${n.toFixed(1)}%`;
}

function placementToTier(avg) {
  if (avg == null) return 'A';
  if (avg <= 4.2) return 'S';
  if (avg <= 4.5) return 'A';
  return 'B';
}

// --- Cache ----------------------------------------------------------------

function readCache(cacheDir, name) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(cacheDir, `${name}.json`), 'utf8'));
    return raw && raw.ts ? raw : null;
  } catch (_) {
    return null;
  }
}

function writeCache(cacheDir, name, value) {
  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(
      path.join(cacheDir, `${name}.json`),
      JSON.stringify({ ts: nowMs(), value }),
      'utf8'
    );
  } catch (_) {
    /* ignore cache write errors */
  }
}

function nowMs() {
  // main-process 환경에서는 Date 사용 가능
  return Date.now();
}

function readBundled(dataDir, name) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dataDir, `${name}.json`), 'utf8'));
  } catch (_) {
    return null;
  }
}

// --- Parallel fetch helpers -------------------------------------------------

async function loadCdragon({ cacheDir, force, gCache, status }) {
  if (!force && gCache && nowMs() - gCache.ts < CACHE_TTL_MS) {
    status.cdragon = 'cache';
    return gCache.value;
  }
  try {
    const json = await fetchFirstOk(CDRAGON_URLS);
    const parsed = parseCdragon(json);
    writeCache(cacheDir, 'cdragon', parsed);
    status.cdragon = 'live';
    return parsed;
  } catch (_) {
    if (gCache) {
      status.cdragon = 'cache';
      return gCache.value;
    }
    return null;
  }
}

async function loadComps({ cacheDir, force, cCache, status }) {
  if (!force && cCache && nowMs() - cCache.ts < CACHE_TTL_MS) {
    status.metatft = 'cache';
    return cCache.value;
  }
  try {
    const json = await httpGetJson(METATFT_COMPS_URL, {
      headers: { Referer: 'https://www.metatft.com/', Origin: 'https://www.metatft.com' },
      timeout: 25000,
    });
    const normalized = normalizeComps(json);
    if (!normalized) throw new Error('metatft: 응답 형식을 해석하지 못함');
    writeCache(cacheDir, 'comps', normalized);
    status.metatft = 'live';
    return normalized;
  } catch (err) {
    status.metatftError = String(err.message || err);
    if (cCache) {
      status.metatft = 'cache';
      return cCache.value;
    }
    return null;
  }
}

// --- Public loader --------------------------------------------------------

/**
 * @param {object} opts
 * @param {string} opts.dataDir  번들 데이터 폴더 (src/data)
 * @param {string} opts.cacheDir 캐시 폴더 (userData/cache)
 * @param {boolean} [opts.force] 캐시 무시하고 강제 새로고침
 */
async function loadAll({ dataDir, cacheDir, force = false }) {
  const status = { cdragon: 'bundled', metatft: 'bundled' };

  const gCache = readCache(cacheDir, 'cdragon');
  const cCache = readCache(cacheDir, 'comps');

  // Community Dragon과 MetaTFT는 서로 의존성이 없으니 병렬로 요청한다.
  // 느린 네트워크에서 순차 요청 시 최대 대기 시간이 두 배가 되는 것을 방지.
  const [game, comps] = await Promise.all([
    loadCdragon({ cacheDir, force, gCache, status }),
    loadComps({ cacheDir, force, cCache, status }),
  ]);

  // 3) 조립 + fallback (bundled)
  const bundledItems = readBundled(dataDir, 'items');
  const bundledTraits = readBundled(dataDir, 'traits');
  const bundledComps = readBundled(dataDir, 'comps');

  const result = {
    rollOdds: readBundled(dataDir, 'rollOdds'),
    poolSizes: readBundled(dataDir, 'poolSizes'),
    items:
      game && game.items && game.items.recipes.length
        ? { components: game.items.components, recipes: game.items.recipes }
        : bundledItems,
    traits: game && game.traits.length ? { traits: game.traits } : bundledTraits,
    comps: comps ? { comps } : bundledComps,
    champions: game ? game.champions : [],
    meta: {
      setNumber: game ? game.setNumber : null,
      setName: game ? game.setName : null,
      status,
      updatedAt: nowMs(),
    },
  };
  return result;
}

function fetchFirstOk(urls, i = 0) {
  return httpGetJson(urls[i]).catch((err) => {
    if (i + 1 < urls.length) return fetchFirstOk(urls, i + 1);
    throw err;
  });
}

module.exports = { loadAll, parseCdragon, normalizeComps };
