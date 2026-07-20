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

// MetaTFT 비공식 엔드포인트 (브라우저 DevTools Network 탭에서 실측한 실제 요청).
// 응답 형식이 바뀌면 여기와 normalizeMetaComps를 수정.
const METATFT_BASE = 'https://api-hc.metatft.com/tft-comps-api';
const METATFT_STATS_URL =
  `${METATFT_BASE}/comps_stats?queue=1100&patch=current&days=3` +
  '&rank=CHALLENGER,DIAMOND,EMERALD,GRANDMASTER,MASTER,PLATINUM&permit_filter_adjustment=true';
const METATFT_DATA_URL = `${METATFT_BASE}/comps_data?queue=1100`;
const METATFT_HEADERS = { Referer: 'https://www.metatft.com/', Origin: 'https://www.metatft.com' };
const METATFT_MIN_SAMPLE = 300; // 표본이 너무 적은 클러스터(노이즈) 제외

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

// "용병" 이벤트 아이템 등 일부는 한글화가 안 돼 name이 "tft_item_name_xxx" 같은
// 원본 로컬라이제이션 키 그대로 온다. 이런 항목은 조합표에서 제외한다.
function looksUntranslated(name) {
  return typeof name === 'string' && name.includes('_') && /^[a-z0-9_]+$/i.test(name);
}

// CDragon 데이터의 icon 경로(게임 내부 대소문자 경로, .dds/.tex 확장자)를
// 실제로 접근 가능한 raw.communitydragon.org PNG URL로 바꾼다.
function resolveIconUrl(iconPath) {
  if (!iconPath || typeof iconPath !== 'string') return null;
  const normalized = iconPath.toLowerCase().replace(/\.(dds|tex)$/i, '.png');
  return `https://raw.communitydragon.org/latest/game/${normalized}`;
}

function parseItems(cdragon) {
  const items = Array.isArray(cdragon.items) ? cdragon.items : [];
  const byApi = {};
  for (const it of items) {
    if (it.apiName && it.name && !looksUntranslated(it.name)) {
      byApi[it.apiName] = { name: it.name, icon: resolveIconUrl(it.icon) };
    }
  }

  const componentsByName = new Map();
  const recipes = [];
  for (const it of items) {
    const comp = it.composition;
    if (Array.isArray(comp) && comp.length === 2 && it.name && !looksUntranslated(it.name)) {
      const a = byApi[comp[0]];
      const b = byApi[comp[1]];
      if (a && b) {
        recipes.push({ a, b, result: { name: it.name, icon: resolveIconUrl(it.icon) } });
        componentsByName.set(a.name, a);
        componentsByName.set(b.name, b);
      }
    }
  }
  return {
    components: [...componentsByName.values()].sort((x, y) => x.name.localeCompare(y.name, 'ko')),
    recipes,
    byApi,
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
    .filter(
      (c) =>
        c.name && !looksUntranslated(c.name) && typeof c.cost === 'number' && c.cost > 0 && c.cost <= 6
    )
    .map((c) => ({
      name: c.name,
      cost: c.cost,
      traits: Array.isArray(c.traits) ? c.traits : [],
      icon: resolveIconUrl(c.icon),
    }))
    .sort((a, b) => a.cost - b.cost || a.name.localeCompare(b.name, 'ko'));
}

function stripTags(s) {
  return String(s)
    .replace(/<[^>]+>/g, '')
    .replace(/%i:[^%]+%/g, '')
    // CDragon 특성 설명은 "@변수명@" 템플릿 토큰을 치환 전 그대로 담고 있고,
    // 실제 수치는 활성화 단계(effects)별로 달라 여기서는 정확히 계산할 수
    // 없다. 괄호로 감싼 템플릿 조각과 남은 토큰을 제거해 최소한 읽히게 한다.
    .replace(/\([^()]*@[^()]*\)/g, '')
    .replace(/@[^@]+@%?/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([.,)])/g, '$1')
    .trim();
}

// MetaTFT는 유닛/특성/아이템을 "TFT17_Jax" 같은 내부 apiName으로만 준다.
// 화면에 표시할 한글 이름(+아이콘)은 Community Dragon에서 apiName -> {name,icon}
// 맵으로 만든다. 아이템 맵은 parseItems()가 이미 만든 것을 그대로 재사용한다.
function buildApiNameMaps(set, itemByApi) {
  const champByApi = {};
  if (set && Array.isArray(set.champions)) {
    for (const c of set.champions)
      if (c.apiName && c.name && !looksUntranslated(c.name))
        champByApi[c.apiName] = { name: c.name, icon: resolveIconUrl(c.icon) };
  }
  const traitByApi = {};
  if (set && Array.isArray(set.traits)) {
    for (const t of set.traits)
      if (t.apiName && t.name && !looksUntranslated(t.name)) traitByApi[t.apiName] = t.name;
  }
  return { champByApi, traitByApi, itemByApi: itemByApi || {} };
}

function parseCdragon(cdragon) {
  const set = pickLatestSet(cdragon);
  const items = parseItems(cdragon);
  return {
    setNumber: set ? set.number : null,
    setName: set ? set.name : null,
    items: { components: items.components, recipes: items.recipes },
    traits: set ? parseTraits(set) : [],
    champions: set ? parseChampions(set) : [],
    ...buildApiNameMaps(set, items.byApi),
  };
}

// --- MetaTFT comps normalization ------------------------------------------
//
// comps_stats: 클러스터(조합군)별 순위 분포 { cluster, places:[1등..8등 횟수, 총합], count }
// comps_data : 클러스터별 구성 { cluster_details: { "<id>": { units_string, traits_string,
//              name:[{name,type,score}], overall:{avg,count}, builds:[...] } } }
// 두 응답을 cluster id로 조인하고, 유닛/특성/아이템의 내부 apiName은 Community
// Dragon에서 만든 맵으로 한글 이름으로 변환한다.

function num(...vals) {
  for (const v of vals) if (typeof v === 'number' && !Number.isNaN(v)) return v;
  return null;
}

function fmtPct(v) {
  const n = v > 1 ? v : v * 100;
  return `${n.toFixed(1)}%`;
}

function stripTftPrefix(apiName) {
  return String(apiName || '')
    .replace(/^TFT\d*[A-Za-z]*_/, '')
    .replace(/_/g, ' ')
    .trim();
}

// 유닛/아이템은 {name, icon} 객체로 반환한다(썸네일 표시용). 특성은 아이콘이
// 필요 없어 문자열 그대로 반환한다.
function translateUnit(apiName, champByApi) {
  return champByApi[apiName] || { name: stripTftPrefix(apiName), icon: null };
}

function translateTrait(apiName, traitByApi) {
  const base = String(apiName || '').replace(/_[0-9]+$/, '');
  return traitByApi[base] || stripTftPrefix(base);
}

function translateItem(apiName, itemByApi) {
  return itemByApi[apiName] || { name: stripTftPrefix(apiName), icon: null };
}

function buildStatsByCluster(statsJson) {
  const arr = statsJson && Array.isArray(statsJson.results) ? statsJson.results : null;
  if (!arr) return null;
  const byCluster = {};
  for (const entry of arr) {
    if (!entry || !entry.cluster) continue;
    const places = Array.isArray(entry.places) ? entry.places : [];
    if (places.length < 9) continue;
    const count = entry.count || places[8];
    if (!count) continue;
    byCluster[entry.cluster] = {
      top1: places[0] / count,
      top4: (places[0] + places[1] + places[2] + places[3]) / count,
      count,
    };
  }
  return byCluster;
}

function normalizeCluster(id, c, stat, maps) {
  if (!c || typeof c !== 'object') return null;
  const avgPlacement = num(c.overall && c.overall.avg);
  const sampleCount = (c.overall && c.overall.count) || (stat && stat.count) || 0;
  if (avgPlacement == null || !sampleCount) return null;

  const units = String(c.units_string || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((api) => translateUnit(api, maps.champByApi));

  const traits = String(c.traits_string || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((api) => translateTrait(api, maps.traitByApi))
    .filter((v, i, arr) => arr.indexOf(v) === i);

  const nameEntries = Array.isArray(c.name)
    ? c.name.slice().sort((a, b) => (b.score || 0) - (a.score || 0))
    : [];
  const topTrait = nameEntries.find((n) => n.type === 'trait');
  const topUnit = nameEntries.find((n) => n.type === 'unit');
  const traitLabel = topTrait ? translateTrait(topTrait.name, maps.traitByApi) : '';
  const unitLabel = topUnit
    ? translateUnit(topUnit.name, maps.champByApi).name
    : (units[0] && units[0].name) || '조합';
  const name = [traitLabel, unitLabel].filter(Boolean).join(' ') + ' 조합';

  const builds = Array.isArray(c.builds)
    ? c.builds.slice().sort((a, b) => (b.count || 0) - (a.count || 0))
    : [];
  const itemBuilds = builds.slice(0, 4).map((b) => ({
    unit: translateUnit(b.unit, maps.champByApi),
    items: (Array.isArray(b.buildName) ? b.buildName : []).map((i) =>
      translateItem(i, maps.itemByApi)
    ),
  }));

  const winRate = stat ? fmtPct(stat.top1) : '';
  const top4Rate = stat ? fmtPct(stat.top4) : '';

  return {
    id,
    name,
    tier: placementToTier(avgPlacement),
    avgPlacement,
    playstyle:
      `평균 등수 ${avgPlacement.toFixed(2)}` +
      (top4Rate ? ` · Top4 ${top4Rate}` : '') +
      ` · 표본 ${sampleCount.toLocaleString('ko-KR')}게임`,
    carry: itemBuilds[0] ? itemBuilds[0].unit.name : (units[0] && units[0].name) || '',
    carryItems: itemBuilds[0] ? itemBuilds[0].items : [],
    itemBuilds,
    units,
    traits,
    winRate,
    sampleCount,
    levelPlan: '',
    positioning: '',
    _source: 'MetaTFT',
  };
}

// statsJson: comps_stats 응답, dataJson: comps_data 응답, maps: buildApiNameMaps() 결과
function normalizeMetaComps(statsJson, dataJson, maps = {}) {
  const m = { champByApi: {}, traitByApi: {}, itemByApi: {}, ...maps };
  const statsByCluster = buildStatsByCluster(statsJson) || {};
  const clusterDetails =
    dataJson && dataJson.results && dataJson.results.data && dataJson.results.data.cluster_details;
  if (!clusterDetails || typeof clusterDetails !== 'object') return null;

  const comps = Object.entries(clusterDetails)
    .map(([id, c]) => normalizeCluster(id, c, statsByCluster[id], m))
    .filter(Boolean)
    .filter((c) => c.sampleCount >= METATFT_MIN_SAMPLE)
    .sort((a, b) => a.avgPlacement - b.avgPlacement)
    .slice(0, 20);

  return comps.length ? comps : null;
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

// comps_stats/comps_data 두 응답을 병렬로 받아온다 (정규화는 CDragon 맵이
// 준비된 뒤 loadAll에서 수행 — 네트워크 fetch 자체는 CDragon과 무관하므로
// 여기서는 순수 fetch만 담당해 병렬성을 유지한다).
async function fetchMetaTftRaw(status) {
  try {
    const [statsJson, dataJson] = await Promise.all([
      httpGetJson(METATFT_STATS_URL, { headers: METATFT_HEADERS, timeout: 25000 }),
      httpGetJson(METATFT_DATA_URL, { headers: METATFT_HEADERS, timeout: 25000 }),
    ]);
    return { statsJson, dataJson };
  } catch (err) {
    status.metatftError = String(err.message || err);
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
  const useCachedComps = !force && cCache && nowMs() - cCache.ts < CACHE_TTL_MS;

  // CDragon 파싱(맵 생성)과 MetaTFT 원본 fetch는 서로 의존성이 없으니 병렬 진행.
  // MetaTFT 응답의 유닛/특성/아이템 코드를 한글로 바꾸는 "정규화"만 두 결과가
  // 모두 준비된 뒤 CPU 단계로 수행한다 (네트워크 대기는 아님).
  const [game, metaRaw] = await Promise.all([
    loadCdragon({ cacheDir, force, gCache, status }),
    useCachedComps ? Promise.resolve(null) : fetchMetaTftRaw(status),
  ]);

  let comps = null;
  if (useCachedComps) {
    comps = cCache.value;
    status.metatft = 'cache';
  } else if (metaRaw) {
    try {
      const maps = game
        ? { champByApi: game.champByApi, traitByApi: game.traitByApi, itemByApi: game.itemByApi }
        : {};
      const normalized = normalizeMetaComps(metaRaw.statsJson, metaRaw.dataJson, maps);
      if (!normalized) throw new Error('metatft: 응답 구조가 예상과 다름(정규화 실패)');
      writeCache(cacheDir, 'comps', normalized);
      status.metatft = 'live';
      comps = normalized;
    } catch (err) {
      status.metatftError = String(err.message || err);
      if (cCache) {
        comps = cCache.value;
        status.metatft = 'cache';
      }
    }
  } else if (cCache) {
    comps = cCache.value;
    status.metatft = 'cache';
  }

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

module.exports = { loadAll, parseCdragon, normalizeMetaComps };
