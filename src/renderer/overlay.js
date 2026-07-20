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
  renderTraits();
  refreshItemFilter();
  renderItems(document.getElementById('item-filter').value || '');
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
  const units = (c.units || []).map(chipHtml).join('');
  const traits = (c.traits || []).map(chipHtml).join('');
  const win = c.winRate ? `<span class="k"> · 1등률 ${c.winRate}</span>` : '';

  // MetaTFT 실데이터는 유닛별 추천 빌드(itemBuilds)를 준다. 없으면(번들 예시
  // 데이터) 단일 캐리 아이템 목록(carryItems)으로 대체 표시한다.
  let itemsHtml = '';
  if (Array.isArray(c.itemBuilds) && c.itemBuilds.length) {
    itemsHtml = c.itemBuilds
      .map(
        (b) =>
          `<div class="chips item-build-row">${chipHtml(b.unit)}<span class="arrow">→</span>${b.items
            .map(chipHtml)
            .join('')}</div>`
      )
      .join('');
  } else if (Array.isArray(c.carryItems) && c.carryItems.length) {
    itemsHtml = `<div class="chips">${c.carryItems.map(chipHtml).join('')}</div>`;
  }

  card.innerHTML = `
    <div class="comp-head">
      <span class="tier-badge tier-${c.tier || 'A'}">${c.tier || 'A'}</span>
      <span class="comp-name">${c.name}</span>
    </div>
    ${c.playstyle ? `<div class="line"><span class="k">운영:</span> ${c.playstyle}${win}</div>` : ''}
    ${traits ? `<div class="chips">${traits}</div>` : ''}
    ${units ? `<div class="line"><span class="k">구성:</span></div><div class="chips">${units}</div>` : ''}
    ${itemsHtml ? `<div class="line"><span class="k">추천 아이템:</span></div>${itemsHtml}` : ''}
    ${c.levelPlan ? `<div class="line"><span class="k">레벨링:</span> ${c.levelPlan}</div>` : ''}
    ${c.positioning ? `<div class="line"><span class="k">배치:</span> ${c.positioning}</div>` : ''}`;
  return card;
}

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

// --- Traits ---------------------------------------------------------------

function renderTraits() {
  const list = document.getElementById('traits-list');
  const traits = (data.traits && data.traits.traits) || [];
  list.innerHTML = '';
  traits.forEach((t) => {
    const card = document.createElement('div');
    card.className = 'trait-card';
    const hasEffectText = (t.breakpoints || []).some((b) => b.effect);
    let body;
    if (hasEffectText) {
      body = (t.breakpoints || [])
        .map((b) => `<div class="bp"><span class="count">${b.count}</span><span>${b.effect}</span></div>`)
        .join('');
    } else {
      const counts = (t.breakpoints || [])
        .map((b) => `<span class="count">${b.count}</span>`)
        .join(' ');
      body = `<div class="bp">${counts}</div>${t.desc ? `<div class="line">${t.desc}</div>` : ''}`;
    }
    card.innerHTML = `<div class="trait-name">${t.name}</div>${body}`;
    list.appendChild(card);
  });
}

// --- Items ----------------------------------------------------------------

// 라이브 데이터는 {name, icon}, 번들 예시 데이터는 이름 문자열 — 둘 다 처리.
function labelOf(item) {
  return item && typeof item === 'object' ? item.name : item;
}

function itemThumbHtml(item, extraClass) {
  const label = labelOf(item);
  const icon =
    item && typeof item === 'object' && item.icon
      ? `<img class="item-icon" src="${item.icon}" alt="" loading="lazy" onerror="this.remove()" />`
      : '';
  return `<span class="item-thumb${extraClass ? ` ${extraClass}` : ''}">${icon}${label}</span>`;
}

function renderItems(filter) {
  const list = document.getElementById('items-list');
  const recipes = (data.items && data.items.recipes) || [];
  list.innerHTML = '';
  recipes
    .filter((r) => !filter || labelOf(r.a) === filter || labelOf(r.b) === filter)
    .forEach((r) => {
      const row = document.createElement('div');
      row.className = 'item-row';
      row.innerHTML = `
        ${itemThumbHtml(r.a)}<span class="plus">+</span>
        ${itemThumbHtml(r.b)}<span class="eq">=</span>
        ${itemThumbHtml(r.result, 'res')}`;
      list.appendChild(row);
    });
}

const itemFilterSel = document.getElementById('item-filter');

function refreshItemFilter() {
  const current = itemFilterSel.value;
  const comps = (data.items && data.items.components) || [];
  itemFilterSel.innerHTML = '<option value="">전체</option>';
  comps.forEach((c) => {
    const label = labelOf(c);
    const opt = document.createElement('option');
    opt.value = label;
    opt.textContent = label;
    itemFilterSel.appendChild(opt);
  });
  // 이전 선택 유지(존재할 때)
  if (comps.map(labelOf).includes(current)) itemFilterSel.value = current;
}

itemFilterSel.addEventListener('change', () => renderItems(itemFilterSel.value));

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
