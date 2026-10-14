#!/usr/bin/env bash
# PlayCover(아이패드 앱을 Apple Silicon 맥에서 실행하는 오픈소스 도구) 설치 스크립트.
# TFT IPA는 포함/다운로드하지 않습니다. 본인이 준비한 복호화 IPA를 PlayCover에 직접 끌어다 놓으세요.
#
# 사용법:  bash scripts/install-playcover.sh
set -euo pipefail

REPO="PlayCover/PlayCover"
APP_NAME="PlayCover.app"
DEST="/Applications"

info() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31m오류:\033[0m %s\n' "$*" >&2; exit 1; }

# 1. 환경 확인 --------------------------------------------------------------
[[ "$(uname -s)" == "Darwin" ]] || fail "macOS에서만 실행할 수 있습니다."
[[ "$(uname -m)" == "arm64" ]] || fail "Apple Silicon(M1 이상) 맥이 필요합니다. 인텔 맥은 PlayCover를 쓸 수 없습니다."

os_major="$(sw_vers -productVersion | cut -d. -f1)"
(( os_major >= 12 )) || fail "macOS 12(Monterey) 이상이 필요합니다. 현재: $(sw_vers -productVersion)"
info "확인 완료: Apple Silicon, macOS $(sw_vers -productVersion)"

if [[ -d "$DEST/$APP_NAME" ]]; then
  info "$DEST/$APP_NAME 이(가) 이미 있습니다. 최신 버전으로 덮어씁니다."
fi

# 2. 최신 릴리스 DMG 주소 찾기 ----------------------------------------------
info "GitHub에서 PlayCover 최신 릴리스를 찾는 중…"
release_json="$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest")" \
  || fail "릴리스 정보를 가져오지 못했습니다. 네트워크를 확인하세요."

dmg_url="$(printf '%s' "$release_json" \
  | grep -Eo '"browser_download_url": *"[^"]+\.dmg"' \
  | head -n 1 \
  | sed -E 's/.*"(https[^"]+)"/\1/')"
tag="$(printf '%s' "$release_json" | grep -Eo '"tag_name": *"[^"]+"' | head -n 1 | sed -E 's/.*"([^"]+)"$/\1/')"
[[ -n "$dmg_url" ]] || fail "릴리스에서 .dmg 파일을 찾지 못했습니다. https://github.com/$REPO/releases 에서 직접 받아 주세요."
info "버전 $tag: $dmg_url"

# 3. 다운로드 + 마운트 + 복사 ----------------------------------------------
tmp="$(mktemp -d)"
mnt="$tmp/mnt"
cleanup() {
  hdiutil detach "$mnt" -quiet 2>/dev/null || true
  rm -rf "$tmp"
}
trap cleanup EXIT

info "다운로드 중…"
curl -fL --progress-bar -o "$tmp/PlayCover.dmg" "$dmg_url"

info "DMG 마운트 중…"
mkdir -p "$mnt"
hdiutil attach "$tmp/PlayCover.dmg" -nobrowse -readonly -mountpoint "$mnt" -quiet

src="$(find "$mnt" -maxdepth 1 -name '*.app' | head -n 1)"
[[ -n "$src" ]] || fail "DMG 안에서 .app을 찾지 못했습니다."

info "$DEST 에 설치 중… (관리자 암호를 물어볼 수 있습니다)"
if [[ -w "$DEST" ]]; then
  rm -rf "$DEST/$APP_NAME"
  ditto "$src" "$DEST/$APP_NAME"
else
  sudo rm -rf "$DEST/$APP_NAME"
  sudo ditto "$src" "$DEST/$APP_NAME"
fi

# 4. "확인되지 않은 개발자" 경고 해제 --------------------------------------
# GitHub에서 받은 앱이라 Gatekeeper 격리 속성이 붙습니다. 공식 릴리스만 해제합니다.
xattr -dr com.apple.quarantine "$DEST/$APP_NAME" 2>/dev/null \
  || sudo xattr -dr com.apple.quarantine "$DEST/$APP_NAME" 2>/dev/null || true

info "설치 완료: $DEST/$APP_NAME"
cat <<'MSG'

다음 단계
  1. PlayCover를 열고, 준비한 TFT의 복호화 IPA 파일을 창에 끌어다 놓습니다.
  2. 라이브러리에서 TFT를 우클릭 → 설정에서 해상도/화면 비율을 맞춥니다.
  3. 게임 중 ⌘K 로 키맵 편집기를 열어 D(리롤)/F(경험치) 등을 배치합니다.
  자세한 내용: docs/playcover.md

MSG
open -a "$DEST/$APP_NAME" || true
