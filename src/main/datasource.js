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
const METATFT_RANK_QS =
  'queue=1100&patch=current&days=3&rank=CHALLENGER,DIAMOND,EMERALD,GRANDMASTER,MASTER,PLATINUM&permit_filter_adjustment=true';
const METATFT_UNIT_ITEMS_URL = `${METATFT_BASE}/unit_items_processed?${METATFT_RANK_QS}`;
const METATFT_ITEMS_MATCHES_URL = `https://api-hc.metatft.com/tft-stat-api/items_matches?${METATFT_RANK_QS}`;
const METATFT_COMP_DETAIL_BASE = `${METATFT_BASE}/comp_details`;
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
    // TFT 팀 플래너 덱 코드는 character_id(apiName) 알파벳 순으로 매긴
    // 1부터 시작하는 16진수 인덱스를 쓴다(공개된 부분 스펙, 아이템/배치는
    // 인코딩 방법이 알려져 있지 않아 챔피언 슬롯만 담는다).
    const sorted = set.champions
      .filter((c) => c.apiName && c.name && !looksUntranslated(c.name))
      .slice()
      .sort((a, b) => a.apiName.localeCompare(b.apiName));
    sorted.forEach((c, i) => {
      champByApi[c.apiName] = { name: c.name, icon: resolveIconUrl(c.icon), deckIndex: i + 1 };
    });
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

// comps_data의 levelling은 "lvl 6" 같은 짧은 문자열 하나만 준다(라운드별
// 상세 가이드는 아님). 표시용으로 한글화만 한다.
function formatLevelling(s) {
  if (typeof s !== 'string' || !s) return '';
  const m = s.match(/^lvl\s*(\d+)$/i);
  return m ? `목표 ${m[1]}레벨` : s;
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

  const unitApiNames = String(c.units_string || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const units = unitApiNames.map((api) => translateUnit(api, maps.champByApi));

  const traits = String(c.traits_string || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((api) => translateTrait(api, maps.traitByApi))
    .filter((v, i, arr) => arr.indexOf(v) === i);

  const builds = Array.isArray(c.builds)
    ? c.builds.slice().sort((a, b) => (b.count || 0) - (a.count || 0))
    : [];
  const itemBuilds = builds.slice(0, 4).map((b) => ({
    unit: translateUnit(b.unit, maps.champByApi),
    items: (Array.isArray(b.buildName) ? b.buildName : []).map((i) =>
      translateItem(i, maps.itemByApi)
    ),
  }));

  // 이름은 MetaTFT가 매긴 "특성+유닛" 스코어 기준인데, 실제 아이템을 가장 많이
  // 받는 캐리(itemBuilds[0], 표본 수 기준 1위 빌드)와 다를 때가 있어 헷갈릴 수
  // 있다. 그래서 이름의 유닛 부분은 실제 캐리를 우선 쓴다.
  const nameEntries = Array.isArray(c.name)
    ? c.name.slice().sort((a, b) => (b.score || 0) - (a.score || 0))
    : [];
  const topTrait = nameEntries.find((n) => n.type === 'trait');
  const traitLabel = topTrait ? translateTrait(topTrait.name, maps.traitByApi) : '';
  const carryUnit = itemBuilds[0] ? itemBuilds[0].unit : units[0] || null;
  const unitLabel = (carryUnit && carryUnit.name) || '조합';
  const name = [traitLabel, unitLabel].filter(Boolean).join(' ') + ' 조합';

  // stars: 3성을 노리는 핵심 유닛(우선순위 순). 표시용으로만 쓰고 원본 순서 유지.
  const starNames = new Set(
    String(Array.isArray(c.stars) ? c.stars.join(',') : '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );
  const starUnits = Array.isArray(c.stars)
    ? c.stars.map((api) => translateUnit(api, maps.champByApi))
    : [];
  const unitsWithStar = units.map((u) => ({
    ...u,
    isStarTarget: [...starNames].some((api) => translateUnit(api, maps.champByApi).name === u.name),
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
    carry: carryUnit,
    carryItems: itemBuilds[0] ? itemBuilds[0].items : [],
    itemBuilds,
    starUnits,
    units: unitsWithStar,
    traits,
    winRate,
    sampleCount,
    levelPlan: formatLevelling(c.levelling),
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

// --- 챔피언별 아이템 통계 (unit_items_processed + items_matches) -----------
//
// unit_items_processed: 챔피언별 { avg, pick(픽률), items:[{itemName}, ...상위10] }
// items_matches: 아이템별 전역 순위 분포 { itemName, places:[1등..8등 횟수] }
//                -> 가중평균으로 "이 아이템을 든 게임들의 평균 등수" 계산

function avgPlacementFromPlaces(places) {
  if (!Array.isArray(places) || places.length < 8) return null;
  const total = places.reduce((a, b) => a + b, 0);
  if (!total) return null;
  const weighted = places.reduce((sum, count, i) => sum + count * (i + 1), 0);
  return weighted / total;
}

function buildItemStatsByApi(itemsMatchesJson) {
  const arr = itemsMatchesJson && Array.isArray(itemsMatchesJson.results) ? itemsMatchesJson.results : [];
  const byApi = {};
  for (const r of arr) {
    if (!r || !r.itemName) continue;
    const avg = avgPlacementFromPlaces(r.places);
    if (avg != null) byApi[r.itemName] = avg;
  }
  return byApi;
}

function normalizeUnitItems(unitItemsJson, itemsMatchesJson, maps = {}) {
  const champByApi = maps.champByApi || {};
  const itemByApi = maps.itemByApi || {};
  const units = unitItemsJson && unitItemsJson.units;
  if (!units || typeof units !== 'object') return null;

  const itemAvgByApi = buildItemStatsByApi(itemsMatchesJson);

  const result = Object.values(units)
    .map((u) => {
      const avgPlacement = num(u.avg);
      if (!u || !u.unit || avgPlacement == null) return null;
      const champ = translateUnit(u.unit, champByApi);
      const items = (Array.isArray(u.items) ? u.items : [])
        .slice(0, 10)
        .map((it) => {
          const item = translateItem(it.itemName, itemByApi);
          const itemAvg = itemAvgByApi[it.itemName];
          return { ...item, avgPlacement: itemAvg != null ? Number(itemAvg.toFixed(2)) : null };
        });
      return {
        name: champ.name,
        icon: champ.icon,
        avgPlacement: Number(avgPlacement.toFixed(2)),
        pickRate: num(u.pick) != null ? fmtPct(u.pick) : '',
        sampleCount: u.count || 0,
        items,
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.avgPlacement - b.avgPlacement);

  return result.length ? result : null;
}

// apiName 패턴으로 아이템 분류 (CDragon에 명시적 카테고리 필드가 없어 휴리스틱
// 사용 — "찬란한"은 이름에 Radiant가 들어감, 세트 전용 프리픽스(TFT17_Item_)는
// 유물/문장 등 특수 아이템으로 취급). 실제와 다르면 조정 필요.
function categorizeItemApi(apiName) {
  if (/radiant/i.test(apiName)) return 'radiant';
  if (/^TFT\d+_Item_/.test(apiName)) return 'artifact';
  return 'basic';
}

// 아이템 탭용 전역 아이템 통계 (기본/유물/찬란한 구분, 평균 등수순)
function normalizeItemStats(itemsMatchesJson, itemByApi) {
  const arr =
    itemsMatchesJson && Array.isArray(itemsMatchesJson.results) ? itemsMatchesJson.results : [];
  const rows = arr
    .map((r) => {
      if (!r || !r.itemName) return null;
      const avg = avgPlacementFromPlaces(r.places);
      if (avg == null) return null;
      const item = translateItem(r.itemName, itemByApi);
      const sampleCount = Array.isArray(r.places) ? r.places.reduce((a, b) => a + b, 0) : 0;
      return {
        name: item.name,
        icon: item.icon,
        category: categorizeItemApi(r.itemName),
        avgPlacement: Number(avg.toFixed(2)),
        sampleCount,
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.avgPlacement - b.avgPlacement);
  return rows.length ? rows : null;
}

// 챔피언별 3아이템 조합 통계 — comps_data의 클러스터별 builds(유닛+3아이템+표본
// 수+평균등수)를 전체 클러스터에서 챔피언 단위로 집계한다. MetaTFT가 상위
// 메타 조합에서 수집한 표본이라 "인기 있는 메타 빌드" 관점에 가깝다.
function aggregateChampionBuilds(dataJson, maps) {
  const clusterDetails =
    dataJson && dataJson.results && dataJson.results.data && dataJson.results.data.cluster_details;
  if (!clusterDetails || typeof clusterDetails !== 'object') return null;

  const byUnitApi = {};
  for (const c of Object.values(clusterDetails)) {
    const builds = Array.isArray(c.builds) ? c.builds : [];
    for (const b of builds) {
      if (!b || !b.unit || !Array.isArray(b.buildName) || !b.buildName.length) continue;
      const key = b.buildName.slice().sort().join('|');
      if (!byUnitApi[b.unit]) byUnitApi[b.unit] = {};
      const bucket = byUnitApi[b.unit];
      if (!bucket[key]) bucket[key] = { items: b.buildName, count: 0, placeSum: 0 };
      bucket[key].count += b.count || 0;
      bucket[key].placeSum += (b.avg || 0) * (b.count || 0);
    }
  }

  const champByApi = (maps && maps.champByApi) || {};
  const itemByApi = (maps && maps.itemByApi) || {};
  const result = {};
  for (const [unitApi, combos] of Object.entries(byUnitApi)) {
    const champ = translateUnit(unitApi, champByApi);
    const list = Object.values(combos)
      .filter((x) => x.count > 0)
      .map((x) => ({
        items: x.items.map((i) => translateItem(i, itemByApi)),
        count: x.count,
        avgPlacement: Number((x.placeSum / x.count).toFixed(2)),
      }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);
    if (list.length) result[champ.name] = { name: champ.name, icon: champ.icon, combos: list };
  }
  return Object.keys(result).length ? result : null;
}

function placementToTier(avg) {
  if (avg == null) return 'A';
  if (avg <= 4.2) return 'S';
  if (avg <= 4.5) return 'A';
  return 'B';
}

// --- 조합 상세 (배치도 + 레벨 타이밍) ---------------------------------------
//
// comp_details?comp=<clusterId>&cluster_id=<clusterId 앞 3자리>
// 20개 조합을 한 번에 다 부르면 느린 네트워크에서 부담이 커서, 사용자가
// 조합 카드에서 "배치 보기"를 누를 때만 개별 호출한다(on-demand).
//
// - positioning.units[apiName].positions: [{cell:"cell_N", count}, ...] 유닛별
//   실제 배치 칸 인기 순위. cell_N은 1~28, 4행(앞뒤)×7열 보드로 역산.
// - levels: [{level, stage, round, count}] 이 레벨에 도달한 시점(스테이지-라운드)

function deriveClusterIdPrefix(compId) {
  const n = parseInt(compId, 10);
  if (Number.isNaN(n)) return null;
  return Math.floor(n / 1000);
}

async function fetchCompDetail(compId) {
  const clusterPrefix = deriveClusterIdPrefix(compId);
  const url = `${METATFT_COMP_DETAIL_BASE}?comp=${encodeURIComponent(compId)}&cluster_id=${clusterPrefix}`;
  return httpGetJson(url, { headers: METATFT_HEADERS, timeout: 25000 });
}

// cell_N(1~28) -> {row, col} : row 0=뒷열(1~7), row 3=앞열(적 방향, 22~28)
function cellToRowCol(cellStr) {
  const m = String(cellStr || '').match(/cell_(\d+)/);
  if (!m) return null;
  const n = parseInt(m[1], 10) - 1;
  if (Number.isNaN(n) || n < 0 || n > 27) return null;
  return { row: Math.floor(n / 7), col: n % 7 };
}

function normalizeCompDetail(json, maps = {}) {
  const champByApi = maps.champByApi || {};
  const r = json && json.results;
  if (!r) return null;

  // 최종 보드 크기 = 이 조합이 도달하는 최고 레벨(레벨 = 보드 유닛 수).
  // 이걸로 "가장 많이 쓰인 상위 N 유닛"만 뽑아 최종 보드를 재구성한다.
  let boardSize = 8;
  if (Array.isArray(r.levels) && r.levels.length) {
    const maxLevel = r.levels.reduce((m, l) => Math.max(m, (l && l.level) || 0), 0);
    if (maxLevel >= 4 && maxLevel <= 10) boardSize = maxLevel;
  }

  let positions = null;
  if (r.positioning && r.positioning.units && typeof r.positioning.units === 'object') {
    // positioning.units엔 이 조합 판에서 곁들여진 픽까지 다 들어있다. 유닛별
    // 총 표본(모든 칸 count 합)으로 인기순 정렬 후 상위 boardSize명만 남기면
    // 실제 최종 보드(캐리 뒤·탱커 앞)가 자연스럽게 재구성된다. "대표 유닛만"
    // 필터링하던 이전 방식은 후반에 추가되는 유닛을 빠뜨려 잘못됐다.
    const ranked = Object.values(r.positioning.units)
      .filter(
        (u) =>
          u && u.unit && champByApi[u.unit] && Array.isArray(u.positions) && u.positions.length
      )
      .map((u) => ({
        unit: u.unit,
        total: u.positions.reduce((s, p) => s + (p.count || 0), 0),
        ranked: u.positions.slice().sort((a, b) => (b.count || 0) - (a.count || 0)),
      }))
      .sort((a, b) => b.total - a.total)
      .slice(0, boardSize);

    // 최선호 칸이 겹칠 수 있어(여러 유닛이 같은 칸 선호), 표본이 가장 확실한
    // 유닛부터 자기 최선호 칸을 배정하고 겹치면 다음 칸으로 넘어가 해소한다.
    const claimed = new Set();
    positions = [];
    for (const entry of ranked) {
      const pick = entry.ranked.find((p) => !claimed.has(p.cell)) || entry.ranked[0];
      const rc = cellToRowCol(pick.cell);
      if (!rc) continue;
      claimed.add(pick.cell);
      const champ = translateUnit(entry.unit, champByApi);
      positions.push({ name: champ.name, icon: champ.icon, row: rc.row, col: rc.col, count: pick.count });
    }
  }

  let levels = null;
  if (Array.isArray(r.levels)) {
    levels = r.levels
      .filter((l) => l && l.stage && l.round)
      .map((l) => ({ level: l.level, stage: `${l.stage}-${l.round}`, count: l.count || 0 }))
      .sort((a, b) => a.level - b.level);
  }

  const levelBoards = buildLevelBoards(r, champByApi);

  if (!positions && !levels && !levelBoards.length) return null;
  return { positions: positions || [], levels: levels || [], levelBoards };
}

// 레벨별 추천 구성(레벨업하며 어떤 유닛을 추가하는지). early_options(저렙,
// key="4","5"...)와 options(고렙, key="6","7"...)를 합쳐, 레벨별로 표본이 가장
// 많은(=가장 흔한) 구성을 뽑는다. early_options는 unit_list, options는
// units_list 필드에 유닛을 "&"로 연결해 담는다.
function buildLevelBoards(r, champByApi) {
  const merged = {}; // level(string) -> {listStr, avg, count}
  const consume = (obj, unitField) => {
    if (!obj || typeof obj !== 'object') return;
    for (const [lvl, arr] of Object.entries(obj)) {
      if (!Array.isArray(arr) || !arr.length) continue;
      const best = arr.reduce((m, o) => ((o.count || 0) > (m.count || 0) ? o : m), arr[0]);
      const listStr = best[unitField];
      if (!listStr) continue;
      if (!merged[lvl] || (best.count || 0) > merged[lvl].count) {
        merged[lvl] = { listStr, avg: best.avg, count: best.count || 0 };
      }
    }
  };
  consume(r.early_options, 'unit_list');
  consume(r.options, 'units_list');

  return Object.keys(merged)
    .map(Number)
    .filter((n) => !Number.isNaN(n))
    .sort((a, b) => a - b)
    .map((lvl) => {
      const m = merged[String(lvl)];
      const units = String(m.listStr)
        .split('&')
        .map((s) => s.trim())
        .filter((api) => champByApi[api])
        .map((api) => translateUnit(api, champByApi));
      return { level: lvl, units, avg: m.avg != null ? Number(m.avg.toFixed(2)) : null };
    })
    .filter((x) => x.units.length);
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
    // items_matches는 보조 데이터라 실패해도 나머지를 막지 않는다(catch로 null).
    const [statsJson, dataJson, unitItemsJson, itemsMatchesJson] = await Promise.all([
      httpGetJson(METATFT_STATS_URL, { headers: METATFT_HEADERS, timeout: 25000 }),
      httpGetJson(METATFT_DATA_URL, { headers: METATFT_HEADERS, timeout: 25000 }),
      httpGetJson(METATFT_UNIT_ITEMS_URL, { headers: METATFT_HEADERS, timeout: 25000 }),
      httpGetJson(METATFT_ITEMS_MATCHES_URL, { headers: METATFT_HEADERS, timeout: 25000 }).catch(
        () => null
      ),
    ]);
    return { statsJson, dataJson, unitItemsJson, itemsMatchesJson };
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
  const uCache = readCache(cacheDir, 'unitBuilds');
  const iCache = readCache(cacheDir, 'itemStats');
  const bCache = readCache(cacheDir, 'championCombos');
  const useCachedComps = !force && cCache && nowMs() - cCache.ts < CACHE_TTL_MS;

  // CDragon 파싱(맵 생성)과 MetaTFT 원본 fetch는 서로 의존성이 없으니 병렬 진행.
  // MetaTFT 응답의 유닛/특성/아이템 코드를 한글로 바꾸는 "정규화"만 두 결과가
  // 모두 준비된 뒤 CPU 단계로 수행한다 (네트워크 대기는 아님).
  const [game, metaRaw] = await Promise.all([
    loadCdragon({ cacheDir, force, gCache, status }),
    useCachedComps ? Promise.resolve(null) : fetchMetaTftRaw(status),
  ]);

  // 조합/아이템/조합상세 정규화에 공통으로 쓰는 apiName -> {name,icon} 번역 맵.
  // main.js가 comp_details(배치도) on-demand 호출 시 재사용할 수 있도록
  // result._maps로도 내보낸다(렌더러로는 보내지 않고 main 프로세스에서만 사용).
  const maps = game
    ? { champByApi: game.champByApi, traitByApi: game.traitByApi, itemByApi: game.itemByApi }
    : {};

  let comps = null;
  let unitBuilds = null;
  let itemStats = null;
  let championCombos = null;
  if (useCachedComps) {
    comps = cCache.value;
    unitBuilds = uCache ? uCache.value : null;
    itemStats = iCache ? iCache.value : null;
    championCombos = bCache ? bCache.value : null;
    status.metatft = 'cache';
  } else if (metaRaw) {
    try {
      const normalized = normalizeMetaComps(metaRaw.statsJson, metaRaw.dataJson, maps);
      if (!normalized) throw new Error('metatft: 응답 구조가 예상과 다름(조합 정규화 실패)');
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
    try {
      const normalizedUnits = normalizeUnitItems(
        metaRaw.unitItemsJson,
        metaRaw.itemsMatchesJson,
        maps
      );
      if (normalizedUnits) {
        writeCache(cacheDir, 'unitBuilds', normalizedUnits);
        unitBuilds = normalizedUnits;
      } else if (uCache) {
        unitBuilds = uCache.value;
      }
    } catch (_) {
      if (uCache) unitBuilds = uCache.value;
    }
    try {
      const normalizedItemStats = normalizeItemStats(metaRaw.itemsMatchesJson, maps.itemByApi || {});
      if (normalizedItemStats) {
        writeCache(cacheDir, 'itemStats', normalizedItemStats);
        itemStats = normalizedItemStats;
      } else if (iCache) {
        itemStats = iCache.value;
      }
    } catch (_) {
      if (iCache) itemStats = iCache.value;
    }
    try {
      const combos = aggregateChampionBuilds(metaRaw.dataJson, maps);
      if (combos) {
        writeCache(cacheDir, 'championCombos', combos);
        championCombos = combos;
      } else if (bCache) {
        championCombos = bCache.value;
      }
    } catch (_) {
      if (bCache) championCombos = bCache.value;
    }
  } else if (cCache) {
    comps = cCache.value;
    unitBuilds = uCache ? uCache.value : null;
    itemStats = iCache ? iCache.value : null;
    championCombos = bCache ? bCache.value : null;
    status.metatft = 'cache';
  }

  // 3) 조립 + fallback (bundled)
  const bundledComps = readBundled(dataDir, 'comps');

  const result = {
    rollOdds: readBundled(dataDir, 'rollOdds'),
    poolSizes: readBundled(dataDir, 'poolSizes'),
    comps: comps ? { comps } : bundledComps,
    unitBuilds: unitBuilds || [],
    itemStats: itemStats || [],
    championCombos: championCombos || {},
    champions: game ? game.champions : [],
    meta: {
      setNumber: game ? game.setNumber : null,
      setName: game ? game.setName : null,
      // 덱 코드 접미사 형식(예: "TFTSet17"). setNumber가 없으면 코드 생성 불가.
      setCode: game && game.setNumber != null ? `TFTSet${game.setNumber}` : null,
      status,
      updatedAt: nowMs(),
    },
    _maps: maps,
  };
  return result;
}

function fetchFirstOk(urls, i = 0) {
  return httpGetJson(urls[i]).catch((err) => {
    if (i + 1 < urls.length) return fetchFirstOk(urls, i + 1);
    throw err;
  });
}

module.exports = {
  loadAll,
  parseCdragon,
  normalizeMetaComps,
  normalizeUnitItems,
  normalizeItemStats,
  aggregateChampionBuilds,
  fetchCompDetail,
  normalizeCompDetail,
};
