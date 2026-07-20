'use strict';

const { data } = window.overlay;

const COST_NAMES = ['1코스트', '2코스트', '3코스트', '4코스트', '5코스트'];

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

function renderComps() {
  const list = document.getElementById('comps-list');
  const comps = (data.comps && data.comps.comps) || [];
  list.innerHTML = '';
  comps.forEach((c) => {
    const card = document.createElement('div');
    card.className = 'comp-card';
    const items = (c.carryItems || []).map((i) => `<span class="chip">${i}</span>`).join('');
    const units = (c.units || []).map((u) => `<span class="chip">${u}</span>`).join('');
    card.innerHTML = `
      <div class="comp-head">
        <span class="tier-badge tier-${c.tier}">${c.tier}</span>
        <span class="comp-name">${c.name}</span>
      </div>
      <div class="line"><span class="k">운영:</span> ${c.playstyle || ''}</div>
      <div class="line"><span class="k">캐리:</span> ${c.carry || ''}</div>
      <div class="chips">${items}</div>
      <div class="line"><span class="k">구성:</span></div>
      <div class="chips">${units}</div>
      <div class="line"><span class="k">레벨링:</span> ${c.levelPlan || ''}</div>
      <div class="line"><span class="k">배치:</span> ${c.positioning || ''}</div>`;
    list.appendChild(card);
  });
}

// --- Traits ---------------------------------------------------------------

function renderTraits() {
  const list = document.getElementById('traits-list');
  const traits = (data.traits && data.traits.traits) || [];
  list.innerHTML = '';
  traits.forEach((t) => {
    const card = document.createElement('div');
    card.className = 'trait-card';
    const bps = (t.breakpoints || [])
      .map(
        (b) => `<div class="bp"><span class="count">${b.count}</span><span>${b.effect}</span></div>`
      )
      .join('');
    card.innerHTML = `<div class="trait-name">${t.name}</div>${bps}`;
    list.appendChild(card);
  });
}

// --- Items ----------------------------------------------------------------

function renderItems(filter) {
  const list = document.getElementById('items-list');
  const recipes = (data.items && data.items.recipes) || [];
  list.innerHTML = '';
  recipes
    .filter((r) => !filter || r.a === filter || r.b === filter)
    .forEach((r) => {
      const row = document.createElement('div');
      row.className = 'item-row';
      row.innerHTML = `
        <span>${r.a}</span><span class="plus">+</span>
        <span>${r.b}</span><span class="eq">=</span>
        <span class="res">${r.result}</span>`;
      list.appendChild(row);
    });
}

function setupItemFilter() {
  const sel = document.getElementById('item-filter');
  const comps = (data.items && data.items.components) || [];
  comps.forEach((c) => {
    const opt = document.createElement('option');
    opt.value = c;
    opt.textContent = c;
    sel.appendChild(opt);
  });
  sel.addEventListener('change', () => renderItems(sel.value));
}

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

// --- Init -----------------------------------------------------------------

renderOdds();
renderComps();
renderTraits();
setupItemFilter();
renderItems('');
