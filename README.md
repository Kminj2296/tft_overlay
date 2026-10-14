# TFT Overlay (macOS)

맥에서 쓰는 롤토체스(TFT) 오버레이입니다. 게임 위에 항상 떠 있는 반투명 창으로
**롤 확률, 특성/시너지, 메타 조합, 아이템 조합표**를 보여주고, 리그 클라이언트(LCU)에
연결해 **게임 단계(로비/준비/인게임)를 실시간으로 감지**합니다.

데이터는 **Community Dragon**(공식 CDN, 챔피언/특성/아이템)과 **MetaTFT**(메타 조합/승률)에서
받아오며, 실패하면 번들 JSON으로 자동 대체됩니다. MetaTFT는 비공식 소스이니 아래
[데이터 소스](#데이터-소스-하이브리드) 주의사항을 확인하세요.

> **⚠️ 2026년 패치 18.1부터 맥 네이티브 TFT 클라이언트 지원이 중단됐습니다**(맥은 PBE만 지원).
> Apple Silicon 맥에서는 아이패드 앱을 PlayCover로 실행하는 비공식 방법이 있고, 이 오버레이는
> 그 경우를 자동 감지해 **수동 모드**로 동작합니다. → [docs/playcover.md](docs/playcover.md)

## 주요 기능

- **롤 확률**: 레벨별 상점 등장 확률을 막대그래프로 표시
- **뽑기 확률 계산기**: 코스트/소진된 카드 수를 넣으면 상점 1칸·1회 새로고침당 등장 확률 계산
- **조합**: 티어별 메타 덱, 캐리/아이템/레벨링/배치 가이드
- **특성**: 시너지 활성화 단계와 효과
- **아이템**: 기본 아이템 조합 레시피 (재료로 필터링)
- **LCU 실시간 연동**: 클라이언트 연결 상태와 게임 단계 표시. 준비/인게임에 진입하면
  롤 확률 탭 자동 표시
- **PlayCover 모바일 감지**: 아이패드용 TFT를 PlayCover로 실행하면 `모바일(PlayCover) · 수동 모드`로
  표시하고 롤 확률 탭을 띄움 (모바일엔 LCU가 없어 게임 단계는 알 수 없음)
- **자동 데이터 갱신**: Community Dragon + MetaTFT에서 최신 데이터 fetch(6시간 캐시),
  ⟳ 버튼으로 강제 새로고침. 하단 상태줄에 출처/세트 표시

## 설치 & 실행

```bash
cd tft_overlay
npm install
npm start
```

> Node.js 18+ 권장. `npm install`이 Electron을 내려받습니다.

배포용 `.app`/`.dmg`를 만들려면:

```bash
npm run dist   # electron-builder --mac
```

## 단축키

| 단축키 | 동작 |
| --- | --- |
| `⌘⇧O` | 클릭 통과 on/off (켜면 클릭이 게임으로 전달됨) |
| `⌘⇧H` | 오버레이 숨기기/보이기 |

- 창은 **제목표시줄을 드래그**해서 옮기고, 가장자리를 드래그해 **크기 조절**합니다.
- 우측 상단 슬라이더로 **투명도**를 조절합니다.

## macOS에서 오버레이가 게임 위에 보이려면

- 리그/롤토체스를 **테두리 없는 창(Borderless) 또는 창 모드**로 실행하세요.
  macOS의 **전용 전체화면(별도 Space)** 에서는 다른 앱 오버레이가 위로 뜨지 않습니다.
- 오버레이는 `setVisibleOnAllWorkspaces(..., { visibleOnFullScreen: true })`로
  전체화면 위 표시를 시도하지만, 게임을 창/보더리스로 두는 편이 가장 안정적입니다.
- 첫 실행 시 macOS가 **손쉬운 사용/화면 기록** 권한을 요구할 수 있습니다
  (글로벌 단축키·항상 위 표시용). 시스템 설정 > 개인정보 보호 및 보안에서 허용하세요.

## LCU(실시간 연동)는 무엇을 읽나요?

리그 클라이언트가 로컬에 여는 API(LCU)에 락파일 인증으로 접속해
`/lol-gameflow/v1/gameflow-phase`(게임 단계)를 2초마다 확인합니다.
자격증명은 다음 순서로 찾습니다.

1. 락파일: `~/Library/Application Support/Riot Games/League of Legends/lockfile` 등
2. 실패 시 `ps`로 `LeagueClientUx` 프로세스 인자(`--app-port`, `--remoting-auth-token`) 스캔

모든 통신은 `127.0.0.1`(로컬)에서만 일어나며 외부로 나가지 않습니다.

> **참고:** Riot은 TFT의 **인게임 보드 상태(현재 골드·기물·상점 카드)** 를 실시간
> API로 제공하지 않습니다. 그래서 오버레이는 단계 감지 + 정적 참고 데이터 + 직접
> 입력하는 계산기 방식으로 동작합니다.

## 데이터 소스 (하이브리드)

앱이 실행되면 메인 프로세스가 데이터를 받아와 오버레이에 채웁니다. 하단 상태줄에
현재 출처(`CDragon✓ · MetaTFT✓/✕`)와 세트 번호가 표시되고, ⟳ 버튼으로 강제 새로고침합니다.
받아온 데이터는 6시간 동안 디스크에 캐시되고, 실패하면 아래 우선순위로 **자동 fallback** 합니다.

| 데이터 | 1순위 (자동) | fallback |
| --- | --- | --- |
| 챔피언/특성/아이템 조합 | **Community Dragon** (공식 CDN, `raw.communitydragon.org`) | 번들 JSON |
| 메타 조합/승률 | **MetaTFT** (비공식, `api.metatft.com`) | 캐시 → 번들 JSON |
| 롤 확률/풀 크기 | 번들 JSON (상수) | — |

### ⚠️ MetaTFT 관련 주의

- MetaTFT는 **공식 공개 API가 아닙니다.** Cloudflare로 보호되며 데이터센터/봇 요청은
  차단(403)됩니다. **일반 가정용 네트워크의 맥에서는 통할 수 있으나 보장하지 못하며**,
  구조가 바뀌면 언제든 깨질 수 있고 서비스 이용약관에 어긋날 소지가 있습니다.
- 차단되면 하단 상태줄에 `MetaTFT✕(번들)`로 표시되고 예시 조합이 대신 나옵니다.
  엔드포인트/응답 매핑은 `src/main/datasource.js`의 `METATFT_COMPS_URL`,
  `normalizeComps()`에서 수정할 수 있습니다.
- 100% 합법·안정만 원하면 `src/main/datasource.js`에서 MetaTFT 호출부를 지우고
  `src/data/comps.json`을 직접 편집해 쓰세요.

### 번들 JSON 직접 편집

`src/data/`의 JSON은 fallback 겸 편집용입니다. 롤 확률·풀 크기는 세트 상수이니
현재 세트 기준으로 맞춰두면 됩니다. 수정 후 앱을 재실행하면 반영됩니다.

| 파일 | 내용 |
| --- | --- |
| `rollOdds.json` | 레벨별 상점 등장 확률(%) |
| `poolSizes.json` | 코스트별 카드 수(풀 구성) |
| `comps.json` | 메타 조합 (MetaTFT 실패 시 fallback) |
| `traits.json` | 특성 (CDragon 실패 시 fallback) |
| `items.json` | 아이템 조합 (CDragon 실패 시 fallback) |

## 프로젝트 구조

```
src/
  main/
    main.js        # Electron 메인: 오버레이 창, 단축키, IPC, 데이터 갱신
    lcu.js         # LCU 락파일/프로세스 탐지 + 게임 단계 폴링
    playcover.js   # PlayCover로 실행한 TFT 모바일 앱 감지
    datasource.js  # Community Dragon + MetaTFT fetch/캐시/파싱 + fallback
  preload.js       # 안전한 API 노출 + 번들 데이터 로드
  renderer/
    overlay.html   # 오버레이 UI
    overlay.css
    overlay.js     # 탭/확률/계산기/조합/특성/아이템 렌더
  data/            # fallback 및 편집용 참고 데이터(JSON)
scripts/
  install-playcover.sh  # PlayCover 설치 스크립트 (IPA는 포함하지 않음)
docs/
  playcover.md     # 맥에서 아이패드 TFT 실행 + 키맵 가이드
```

## 라이선스

MIT. 이 프로젝트는 Riot Games와 무관하며, 공식 승인을 받지 않았습니다.
