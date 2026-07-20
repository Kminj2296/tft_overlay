'use strict';

// 렌더러 초기화 중 발생하는 예외를 메인 프로세스 터미널로도 보이게 한다
// (진단용 — 조용히 멈추는 것보다 에러가 보이는 편이 디버깅에 낫다)
window.addEventListener('error', (e) => {
  console.error('[overlay.js 에러]', e.message, `${e.filename}:${e.lineno}`);
});

// 번들 데이터로 시작 → 라이브(Community Dragon/MetaTFT) 도착 시 교체
let data = window.overlay.data || {};

const COST_NAMES = ['1코스트', '2코스트', '3코스트', '4코스트', '5코스트'];

function renderAll() {
  renderOdds();
  renderComps();
  renderChampionPicker();
  renderRecommendations();
  renderItemStats();
}

window.overlay.onDataUpdated((live) => {
  if (live && typeof live === 'object') {
    data = { ...data, ...live };
    renderAll();
    updateSourceBadge(live.meta);
  }
});

window.overlay.onDataError((msg) => {
  const el = document.getElementById('source');
  if (el) el.textContent = `데이터 오류: ${msg}`;
});

function updateSourceBadge(meta) {
  const el = document.getElementById('source');
  if (!el || !meta) return;
  const s = meta.status || {};
  const setTxt = meta.setName ? `세트 ${meta.setNumber}` : '';
  const cd = s.cdragon === 'live' ? 'CDragon✓' : s.cdragon === 'cache' ? 'CDragon(캐시)' : 'CDragon✕';
  const mt = s.metatft === 'live' ? 'MetaTFT✓' : s.metatft === 'cache' ? 'MetaTFT(캐시)' : 'MetaTFT✕(번들)';
  el.textContent = [setTxt, cd, mt].filter(Boolean).join(' · ');
  el.title = s.metatftError ? `MetaTFT: ${s.metatftError}` : '';
}

// --- Tabs -----------------------------------------------------------------

document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    const name = tab.dataset.tab;
    document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
    document.querySelectorAll('.panel').forEach((p) => p.classList.remove('active'));
    tab.classList.add('active');
    document.querySelector(`.panel[data-panel="${name}"]`).classList.add('active');
  });
});

// --- Roll odds ------------------------------------------------------------

const levelSel = document.getElementById('level');
const oddsBars = document.getElementById('odds-bars');

function currentOdds() {
  const lvl = levelSel.value;
  return (data.rollOdds && data.rollOdds.odds[lvl]) || [0, 0, 0, 0, 0];
}

function renderOdds() {
  const odds = currentOdds();
  oddsBars.innerHTML = '';
  odds.forEach((pct, i) => {
    const row = document.createElement('div');
    row.className = 'odds-row';
    row.innerHTML = `
      <span class="odds-label">${COST_NAMES[i]}</span>
      <span class="odds-track">
        <span class="odds-fill cost-${i + 1}" style="width:${pct}%"></span>
      </span>
      <span class="odds-val">${pct}%</span>`;
    oddsBars.appendChild(row);
  });
  renderCalc();
}

// --- Pull probability calculator ------------------------------------------

const calcCost = document.getElementById('calc-cost');
const calcOwned = document.getElementById('calc-owned');
const calcOthers = document.getElementById('calc-others');
const calcResult = document.getElementById('calc-result');

function renderCalc() {
  const cost = parseInt(calcCost.value, 10);
  const owned = Math.max(0, parseInt(calcOwned.value, 10) || 0);
  const othersGone = Math.max(0, parseInt(calcOthers.value, 10) || 0);

  const tierOdds = currentOdds()[cost - 1] / 100; // 상점 1칸이 이 코스트일 확률
  const tier = data.poolSizes && data.poolSizes.tiers[String(cost)];
  if (!tier) {
    calcResult.innerHTML = '풀 데이터 없음';
    return;
  }

  const copiesPerUnit = tier.copiesPerUnit;
  const uniqueUnits = tier.uniqueUnits;

  // 전체 남은 해당 코스트 카드 수 (대략): 전체 - 내가 뽑은 카드 - 남들이 가져간 카드
  const totalPool = copiesPerUnit * uniqueUnits;
  const remainingTarget = Math.max(0, copiesPerUnit - owned); // 내가 원하는 챔프의 남은 카드
  const remainingTier = Math.max(1, totalPool - owned - othersGone); // 이 코스트 전체 남은 카드

  // 상점 한 칸에서 "이 코스트"가 뜨고, 그게 "내가 원하는 챔프"일 확률
  const perSlot = tierOdds * (remainingTarget / remainingTier);
  const perSlotClamped = Math.max(0, Math.min(1, perSlot));

  // 5칸 새로고침에서 최소 1장 볼 확률
  const perRoll = 1 - Math.pow(1 - perSlotClamped, 5);

  calcResult.innerHTML = `
    <div>상점 1칸당: <span class="big">${(perSlotClamped * 100).toFixed(1)}%</span></div>
    <div>1회 새로고침(5칸)당: <span class="big">${(perRoll * 100).toFixed(1)}%</span></div>
    <div class="k" style="margin-top:6px">
      남은 대상 카드 ${remainingTarget}/${copiesPerUnit} ·
      ${cost}코 전체 남은 카드 약 ${remainingTier}장
    </div>`;
}

levelSel.addEventListener('change', renderOdds);
[calcCost, calcOwned, calcOthers].forEach((el) =>
  el.addEventListener('input', renderCalc)
);

// --- Comps ----------------------------------------------------------------

// 라이브 데이터(MetaTFT+CDragon 조인)는 유닛/아이템을 {name, icon} 객체로 주고,
// 번들 예시 데이터(comps.json)는 아직 이름 문자열만 준다. 둘 다 처리한다.
function labelOf(item) {
  return item && typeof item === 'object' ? item.name : item;
}

function chipHtml(item) {
  if (item && typeof item === 'object' && item.name) {
    const icon = item.icon
      ? `<img class="chip-icon" src="${item.icon}" alt="" loading="lazy" onerror="this.remove()" />`
      : '';
    return `<span class="chip">${icon}${item.name}</span>`;
  }
  return `<span class="chip">${item}</span>`;
}

// 조합 탭과 추천 탭이 같은 카드 UI를 공유한다.
function buildCompCard(c) {
  const card = document.createElement('div');
  card.className = 'comp-card';
  // 유닛(챔피언) 칩은 클릭하면 개별 아이템/3아이템 조합 통계 팝업이 뜬다.
  const units = (c.units || []).map(unitChipHtml).join('');
  const traits = (c.traits || []).map(chipHtml).join('');
  const win = c.winRate ? `<span class="k"> · 1등률 ${c.winRate}</span>` : '';

  // 자동 생성된 조합 이름의 유닛 부분이 실제 캐리와 다르게 보일 수 있어(예:
  // 특성 위주로 이름이 붙어 헷갈림), 실제 캐리(아이템 표본이 가장 많은 유닛)를
  // 별도 줄로 명확히 표시한다.
  const carryHtml = c.carry ? unitChipHtml(c.carry) : '';

  // MetaTFT 실데이터는 유닛별 추천 빌드(itemBuilds)를 준다. 없으면(번들 예시
  // 데이터) 단일 캐리 아이템 목록(carryItems)으로 대체 표시한다.
  let itemsHtml = '';
  if (Array.isArray(c.itemBuilds) && c.itemBuilds.length) {
    itemsHtml = c.itemBuilds
      .map(
        (b) =>
          `<div class="chips item-build-row">${unitChipHtml(b.unit)}<span class="arrow">→</span>${b.items
            .map(chipHtml)
            .join('')}</div>`
      )
      .join('');
  } else if (Array.isArray(c.carryItems) && c.carryItems.length) {
    itemsHtml = `<div class="chips">${c.carryItems.map(chipHtml).join('')}</div>`;
  }

  // 배치도는 조합마다 추가 API 호출이 필요해 클릭 시에만 불러온다(id가
  // 있는 라이브 MetaTFT 조합에서만 가능 — 번들 예시 데이터는 없음).
  const positionBtn = c.id
    ? `<button type="button" class="mini-btn position-btn" data-comp-id="${c.id}" data-comp-name="${c.name}">배치·레벨 타이밍 보기</button>`
    : '';
  // 덱 코드는 챔피언 슬롯만 담는 반쪽짜리 스펙(아이템/배치 없음, 비공식) —
  // 실제 게임 Team Planner에 붙여넣어 확인 필요.
  const deckCodeBtn = c.id
    ? `<button type="button" class="mini-btn deck-code-btn" data-comp-id="${c.id}">덱 코드 복사</button>`
    : '';

  card.innerHTML = `
    <div class="comp-head">
      <span class="tier-badge tier-${c.tier || 'A'}">${c.tier || 'A'}</span>
      <span class="comp-name">${c.name}</span>
    </div>
    ${c.playstyle ? `<div class="line"><span class="k">운영:</span> ${c.playstyle}${win}</div>` : ''}
    ${carryHtml ? `<div class="line"><span class="k">캐리:</span> ${carryHtml}</div>` : ''}
    ${traits ? `<div class="chips">${traits}</div>` : ''}
    ${units ? `<div class="line"><span class="k">구성 (★3 = 3성 목표):</span></div><div class="chips">${units}</div>` : ''}
    ${itemsHtml ? `<div class="line"><span class="k">추천 아이템:</span></div>${itemsHtml}` : ''}
    ${c.levelPlan ? `<div class="line"><span class="k">레벨링:</span> ${c.levelPlan}</div>` : ''}
    ${positionBtn || deckCodeBtn ? `<div class="line btn-row">${positionBtn}${deckCodeBtn}</div>` : ''}`;
  return card;
}

// 챔피언 슬롯만 담는 TFT Team Planner 덱 코드 (비공식/부분 스펙).
// character_id(apiName) 알파벳 순 1-based 인덱스를 16진수 2자리로 사용.
function buildDeckCode(comp) {
  const setCode = data.meta && data.meta.setCode;
  if (!setCode || !Array.isArray(comp.units) || !comp.units.length) return null;
  const slots = comp.units.slice(0, 10).map((u) => {
    const idx = u && typeof u === 'object' ? u.deckIndex : null;
    return idx ? idx.toString(16).toUpperCase().padStart(2, '0') : null;
  });
  if (slots.some((s) => s == null)) return null;
  while (slots.length < 10) slots.push('00');
  return `01${slots.join('')}${setCode}`;
}

async function copyDeckCode(compId, btn) {
  const original = btn.textContent;
  const comp = ((data.comps && data.comps.comps) || []).find((c) => c.id === compId);
  const code = comp ? buildDeckCode(comp) : null;
  if (!code) {
    btn.textContent = '코드 생성 실패';
    setTimeout(() => (btn.textContent = original), 1500);
    return;
  }
  try {
    await navigator.clipboard.writeText(code);
    btn.textContent = '복사됨!';
  } catch (_) {
    btn.textContent = '복사 실패';
  }
  setTimeout(() => (btn.textContent = original), 1500);
}

document.addEventListener('click', (e) => {
  const btn = e.target.closest('.deck-code-btn');
  if (btn && btn.dataset.compId) copyDeckCode(btn.dataset.compId, btn);
});

function renderComps() {
  const list = document.getElementById('comps-list');
  const comps = (data.comps && data.comps.comps) || [];
  list.innerHTML = '';
  comps.forEach((c) => list.appendChild(buildCompCard(c)));
}

// --- 추천: 보유 기물 기반 덱 방향 ------------------------------------------

const heldUnits = new Set();

function unitNameOf(u) {
  return u && typeof u === 'object' ? u.name : u;
}

function renderChampionPicker() {
  const grid = document.getElementById('champion-picker');
  const champs = data.champions || [];
  if (!champs.length) {
    grid.innerHTML = '<p class="hint">챔피언 목록을 아직 못 불러왔습니다 (CDragon 연결 대기중).</p>';
    return;
  }
  grid.innerHTML = '';
  champs.forEach((c) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'champ-pick' + (heldUnits.has(c.name) ? ' selected' : '');
    const icon = c.icon
      ? `<img class="champ-pick-icon" src="${c.icon}" alt="" loading="lazy" onerror="this.remove()" />`
      : '';
    btn.innerHTML = `${icon}<span>${c.name}</span>`;
    btn.addEventListener('click', () => {
      if (heldUnits.has(c.name)) heldUnits.delete(c.name);
      else heldUnits.add(c.name);
      renderChampionPicker();
      renderRecommendations();
    });
    grid.appendChild(btn);
  });
}

function renderRecommendations() {
  const list = document.getElementById('recommend-list');
  document.getElementById('held-count').textContent = `선택된 기물: ${heldUnits.size}개`;

  if (!heldUnits.size) {
    list.innerHTML = '<p class="hint">위에서 지금 들고 있는 기물을 선택해보세요.</p>';
    return;
  }

  const comps = (data.comps && data.comps.comps) || [];
  const scored = comps
    .map((c) => {
      const names = (c.units || []).map(unitNameOf);
      const matched = names.filter((n) => heldUnits.has(n));
      return { comp: c, matched: matched.length, total: names.length };
    })
    .filter((s) => s.matched > 0)
    .sort((a, b) => {
      if (b.matched !== a.matched) return b.matched - a.matched;
      const ap = a.comp.avgPlacement ?? 99;
      const bp = b.comp.avgPlacement ?? 99;
      return ap - bp;
    });

  list.innerHTML = '';
  if (!scored.length) {
    list.innerHTML = '<p class="hint">선택한 기물이 들어가는 메타 조합을 찾지 못했습니다.</p>';
    return;
  }
  scored.slice(0, 10).forEach(({ comp, matched, total }) => {
    const card = buildCompCard(comp);
    const badge = document.createElement('div');
    badge.className = 'match-badge';
    badge.textContent = `보유 일치 ${matched}/${total}`;
    card.prepend(badge);
    list.appendChild(card);
  });
}

document.getElementById('held-clear').addEventListener('click', () => {
  heldUnits.clear();
  renderChampionPicker();
  renderRecommendations();
});

// --- 아이템 통계 (기본/유물·세트 특수/찬란한) -------------------------------

const ITEM_CATEGORY_LABEL = { basic: '기본', artifact: '유물/세트 특수', radiant: '찬란한' };

function renderItemStats() {
  const list = document.getElementById('items-list');
  const cat = document.getElementById('item-category').value;
  const stats = data.itemStats || [];
  if (!stats.length) {
    list.innerHTML = '<p class="hint">아이템 통계를 아직 불러오지 못했습니다.</p>';
    return;
  }
  const rows = cat ? stats.filter((s) => s.category === cat) : stats;
  list.innerHTML = '';
  if (!rows.length) {
    list.innerHTML = '<p class="hint">해당 분류의 아이템이 없습니다.</p>';
    return;
  }
  rows.forEach((s) => {
    const row = document.createElement('div');
    row.className = 'item-stat-row';
    const icon = s.icon
      ? `<img class="item-stat-icon" src="${s.icon}" alt="" loading="lazy" onerror="this.remove()" />`
      : '';
    row.innerHTML = `
      ${icon}
      <span class="item-stat-name">${s.name}</span>
      <span class="item-stat-cat">${ITEM_CATEGORY_LABEL[s.category] || ''}</span>
      <span class="item-stat-avg">${s.avgPlacement}등</span>`;
    list.appendChild(row);
  });
}

document.getElementById('item-category').addEventListener('change', renderItemStats);

// --- 챔피언 클릭 → 개별 아이템 통계 + 3아이템 조합 통계 팝업 -----------------

// 조합 카드의 유닛 칩을 클릭 가능하게 만들기 위한 전용 렌더러(chipHtml과 달리
// data-champ 속성을 붙여 이벤트 위임으로 클릭을 잡는다).
function unitChipHtml(item) {
  const name = labelOf(item);
  const icon =
    item && typeof item === 'object' && item.icon
      ? `<img class="chip-icon" src="${item.icon}" alt="" loading="lazy" onerror="this.remove()" />`
      : '';
  const star = item && typeof item === 'object' && item.isStarTarget ? '<span class="star-badge">★3</span>' : '';
  return `<button type="button" class="chip chip-unit" data-champ="${name}">${icon}${name}${star}</button>`;
}

function openChampModal(name) {
  const modal = document.getElementById('champ-modal');
  document.getElementById('champ-modal-title').textContent = name;
  const body = document.getElementById('champ-modal-body');

  const unitStat = (data.unitBuilds || []).find((u) => u.name === name);
  const comboStat = (data.championCombos || {})[name];

  let html = '';
  if (unitStat) {
    html += `<div class="line"><span class="k">평균 등수:</span> ${unitStat.avgPlacement}${
      unitStat.pickRate ? ` · 픽률 ${unitStat.pickRate}` : ''
    } · 표본 ${unitStat.sampleCount.toLocaleString('ko-KR')}게임</div>`;
    if (unitStat.items && unitStat.items.length) {
      html += `<h3>개별 아이템 (인기순)</h3>`;
      html += unitStat.items
        .map((it) => {
          const badge =
            it.avgPlacement != null ? `<span class="k"> (전체 평균 ${it.avgPlacement}등)</span>` : '';
          return `<div class="line">${chipHtml(it)}${badge}</div>`;
        })
        .join('');
    }
  }
  if (comboStat && comboStat.combos && comboStat.combos.length) {
    html += `<h3>3아이템 조합 (인기순)</h3>`;
    html += comboStat.combos
      .map(
        (c) =>
          `<div class="line combo-row"><span class="chips">${c.items
            .map(chipHtml)
            .join('')}</span><span class="k">평균 ${c.avgPlacement}등 · ${c.count.toLocaleString(
            'ko-KR'
          )}건</span></div>`
      )
      .join('');
  }
  if (!html) {
    html = '<p class="hint">이 챔피언의 통계 데이터를 찾지 못했습니다 (표본 부족일 수 있어요).</p>';
  }
  body.innerHTML = html;
  modal.classList.remove('hidden');
}

document.addEventListener('click', (e) => {
  const btn = e.target.closest('.chip-unit');
  if (btn && btn.dataset.champ) openChampModal(btn.dataset.champ);
});

document.getElementById('champ-modal-close').addEventListener('click', () => {
  document.getElementById('champ-modal').classList.add('hidden');
});
document.getElementById('champ-modal').addEventListener('click', (e) => {
  if (e.target.id === 'champ-modal') document.getElementById('champ-modal').classList.add('hidden');
});

// --- 배치도 + 레벨 타이밍 (조합 상세, on-demand) ----------------------------

// positions: [{name, icon, row(0~3), col(0~6), count}]. row 0=캐리 열(내 쪽),
// row 3=탱커 열(적 방향). 실제 게임 화면처럼 탱커(앞열)를 위, 캐리를 아래로
// 그리려고 row를 3→0 순서로 렌더한다.
function renderHexBoard(positions) {
  const byCell = {};
  positions.forEach((p) => {
    const key = `${p.row}-${p.col}`;
    (byCell[key] = byCell[key] || []).push(p);
  });

  const ROW_LABEL = { 3: '앞열 (탱커, 적 방향)', 0: '뒷열 (캐리)' };
  let rows = '';
  for (let r = 3; r >= 0; r--) {
    // 홀수 행은 반 칸 밀어서 브릭(벽돌) 패턴으로 만든다. relative 오프셋 대신
    // 15칸짜리 그리드에서 각 칸의 grid-column을 직접 계산해 배치하면 칸끼리
    // 겹치거나 썸네일이 잘리는 문제 없이 항상 정확한 크기로 맞는다.
    const shift = r % 2 === 1 ? 1 : 0;
    let cells = '';
    for (let c = 0; c < 7; c++) {
      const units = byCell[`${r}-${c}`] || [];
      const content = units
        .map((u) =>
          u.icon
            ? `<img class="board-icon" src="${u.icon}" alt="${u.name}" title="${u.name}" loading="lazy" onerror="this.remove()" />`
            : `<span class="board-label" title="${u.name}">${u.name}</span>`
        )
        .join('');
      const gridStart = c * 2 + 1 + shift;
      cells += `<div class="board-cell" style="grid-column:${gridStart} / span 2">${content}</div>`;
    }
    rows += `
      <div class="board-row-wrap">
        ${ROW_LABEL[r] ? `<div class="board-row-label">${ROW_LABEL[r]}</div>` : ''}
        <div class="board-row">${cells}</div>
      </div>`;
  }
  return `
    <h3>배치</h3>
    <div class="board-grid">${rows}</div>
    <p class="hint">위=앞열(탱커, 적 방향), 아래=뒷열(캐리) 기준이고, 좌우 배치는 실제 게임과 다를 수 있어요.</p>`;
}

function renderLevelTiming(levels) {
  if (!levels || !levels.length) return '';
  const chips = levels
    .map((l) => `<span class="chip">${l.level}레벨 → ${l.stage}</span>`)
    .join('');
  return `<h3>레벨업 타이밍</h3><div class="chips">${chips}</div>`;
}

// 레벨별 추천 구성 — 레벨업하며 어떤 유닛을 갖춰가는지를 레벨별 아이콘 줄로 표시.
function renderLevelBoards(levelBoards) {
  if (!levelBoards || !levelBoards.length) return '';
  const rows = levelBoards
    .map((lb) => {
      const icons = lb.units
        .map((u) =>
          u.icon
            ? `<img class="lvl-unit-icon" src="${u.icon}" alt="${u.name}" title="${u.name}" loading="lazy" onerror="this.remove()" />`
            : `<span class="chip">${u.name}</span>`
        )
        .join('');
      const avg = lb.avg != null ? `<span class="k">평균 ${lb.avg}등</span>` : '';
      return `<div class="lvl-board-row"><span class="lvl-num">${lb.level}렙</span><span class="lvl-units">${icons}</span>${avg}</div>`;
    })
    .join('');
  return `<h3>레벨별 추천 구성</h3>${rows}`;
}

async function openPositionModal(compId, compName) {
  const modal = document.getElementById('champ-modal');
  document.getElementById('champ-modal-title').textContent = `${compName} · 배치`;
  const body = document.getElementById('champ-modal-body');
  body.innerHTML = '<p class="hint">불러오는 중…</p>';
  modal.classList.remove('hidden');

  const res = await window.overlay.getCompDetail(compId);
  if (!res || !res.ok) {
    body.innerHTML = `<p class="hint">배치 데이터를 불러오지 못했습니다${
      res && res.error ? ` (${res.error})` : ''
    }.</p>`;
    return;
  }

  const { positions, levels, levelBoards } = res.detail;
  let html = '';
  html += positions && positions.length ? renderHexBoard(positions) : '<p class="hint">배치 데이터가 없습니다.</p>';
  html += renderLevelBoards(levelBoards);
  html += renderLevelTiming(levels);
  body.innerHTML = html;
}

document.addEventListener('click', (e) => {
  const btn = e.target.closest('.position-btn');
  if (btn && btn.dataset.compId) openPositionModal(btn.dataset.compId, btn.dataset.compName || '');
});

// --- LCU status + phase ---------------------------------------------------

const statusEl = document.getElementById('status');
const statusText = document.getElementById('status-text');
const phaseEl = document.getElementById('phase');

const PHASE_LABELS = {
  None: '',
  Lobby: '로비',
  Matchmaking: '매칭 대기',
  ReadyCheck: '수락 대기',
  ChampSelect: '증강/준비',
  GameStart: '게임 시작',
  InProgress: '게임 진행중',
  WaitingForStats: '결과 대기',
  PreEndOfGame: '게임 종료',
  EndOfGame: '게임 종료',
};

window.overlay.onLcuConnection((connected) => {
  statusEl.classList.toggle('connected', connected);
  statusEl.classList.toggle('disconnected', !connected);
  statusText.textContent = connected ? '클라이언트 연결됨' : '클라이언트 대기중';
});

window.overlay.onLcuPhase((phase) => {
  phaseEl.textContent = PHASE_LABELS[phase] ?? phase;
  // 인게임/준비 단계면 롤 확률 탭을 자동으로 띄운다.
  if (phase === 'InProgress' || phase === 'GameStart' || phase === 'ChampSelect') {
    document.querySelector('.tab[data-tab="rolls"]').click();
  }
});

// --- Click-through hint + opacity -----------------------------------------

const ctState = document.getElementById('ct-state');
window.overlay.onClickThrough((on) => {
  ctState.textContent = on ? '● 클릭 통과 ON' : '';
});

document.getElementById('opacity').addEventListener('input', (e) => {
  window.overlay.setOpacity(parseFloat(e.target.value));
});

document.getElementById('quit').addEventListener('click', () => window.overlay.quit());

const refreshBtn = document.getElementById('refresh');
if (refreshBtn) {
  refreshBtn.addEventListener('click', () => {
    refreshBtn.classList.add('spin');
    document.getElementById('source').textContent = '갱신 중…';
    window.overlay.refresh();
    setTimeout(() => refreshBtn.classList.remove('spin'), 1200);
  });
}

// --- Init -----------------------------------------------------------------

renderAll();
