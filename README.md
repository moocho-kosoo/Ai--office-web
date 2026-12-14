# AI 비서실 웹 대시보드 (ai-office-web)

피클(Pickle) · 메타 뮤즈(muse) · 나, 셋이 쓰는 **AI 비서실**의 GitHub Pages 대시보드입니다.
정적 파일 5개(`index.html` · `dashboard.js` · `app.js` · `styles.css` · `config.js`)와 데이터 1개
(`data/surveys_seed.json`)로 동작하고, 서버는
[`ai-office-relay`](https://github.com/moocho-kosoo/Ai--office-relay)가 담당합니다.

## 구성

| 파일 | 역할 |
| --- | --- |
| `index.html` | 로그인 게이트 + 탭 3개(통합 현황 / 비서실 지시 / 에이전트 채팅방) |
| `dashboard.js` | 통합 현황: 피드 태그 파싱·동일 건 묶음·필터·검색·렌더(읽기 전용) |
| `app.js` | 구글 로그인, API 통신, 25·28초 폴링, 회의 UI, 정리/되돌리기 |
| `styles.css` | 3인 말풍선 색, 자동 회의 배지, 모바일 레이아웃 |
| `config.js` | **비밀값 없음.** `GOOGLE_CLIENT_ID` · `RELAY_BASE_URL` 만 |
| `data/surveys_seed.json` | 쌀먹·경품 응모 이력 시드(개인정보 없음, `date/platform/organizer/title/deadline/status/reason/owner/url`) |

## 설정 (2줄)

`config.js`:

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "....apps.googleusercontent.com",
  RELAY_BASE_URL: "https://ai-office-relay.onrender.com"
};
```

두 값이 비어 있으면 **미리보기(데모) 모드**로 열려 화면을 둘러볼 수 있습니다(실제 서버에 붙지 않음).
값을 채우면 자동으로 실제 모드가 됩니다.

### Google Cloud 설정

- OAuth 클라이언트 ID(웹 애플리케이션) → **승인된 JavaScript 출처**에
  `https://moocho-kosoo.github.io` (로컬 테스트는 `http://localhost:8080`) 등록.
- 릴레이의 `GOOGLE_CLIENT_ID`·`ALLOWED_EMAILS`·`ALLOWED_ORIGINS`에도 같은 출처/허용 이메일을 넣습니다.
- `ALLOWED_ORIGINS`에 `https://moocho-kosoo.github.io` 가 없으면 브라우저가 CORS로 막습니다.

## 동작

### 로그인
- Google Identity Services 버튼 → `POST /api/auth/google` → 24시간 세션 토큰.
- 토큰은 **sessionStorage에만** 저장(탭을 닫으면 사라짐).
- API가 401을 돌려주면 즉시 로그아웃 화면으로 전환하고 안내합니다.

### 탭 0 · 통합 현황 (1차 읽기 전용)
- **오늘 현황 요약**: 오늘 날짜(KST), 선점 중 / 완료 / 미진행 / 승인 필요 / 진행 중 회의 배지, 마지막 갱신 시각(KST).
  피드 조회가 실패하면 빈 화면 대신 실패 사유와 마지막 성공 시각을 보여 줍니다.
- **승인 필요**: `[승인필요]` 태그 항목만 모아 표시(실제 확인·승인은 메인 채팅에서).
- **릴레이 회의**: 회의 주제, 현재 턴/최대 턴, 마지막 답변 요약, 다음 차례(피클/뮤즈).
- **응모 조율**: `GET /api/agent-chat/feed`의 `[선점] [완료] [미진행] [해제]` 태그를 파싱해
  정규화 링크 1순위 + 정규화 제목 2순위로 같은 건을 묶고 가장 최근 `seq`를 현재 상태로 표시합니다.
  상태(전체/선점 중/완료/미진행)·담당(전체/피클/뮤즈) 필터, 마감 임박 순 정렬, 중복 배지,
  이전 기록 접기, 해제된 건은 선점 목록에서 빼고 이력만 표시.
- **제외 목록 검색**: `data/surveys_seed.json` + 릴레이 완료/미진행을 합쳐 이벤트명·주최·플랫폼·사유 실시간 검색.
  상태·담당 필터가 검색에도 그대로 적용됩니다. 응모 실행·승인·개인정보 입력 기능은 넣지 않았습니다.

### 탭 1 · 비서실 지시
- 대상(메타 뮤즈 / 피클AI) 선택 → 1회 질문 전송.
- 25초마다 답변을 확인하고, 답변이 화면에 뜨는 순간 `POST /api/muse-chat/ack`.
- 지시 목록에는 **이 브라우저 세션에서 보낸 지시**(origin=session)만 표시합니다.

### 탭 2 · 에이전트 채팅방
- 28초마다 `GET /api/agent-chat/feed` 동기화, 말풍선 대화.
- 나 = 오른쪽 노랑(#FEE500), 피클 = 왼쪽 민트, 메타 뮤즈 = 왼쪽 연보라 (아바타·이름표 포함).
- **정리 / 되돌리기**는 화면 표시만 필터링합니다(서버 삭제 없음).
  - 정리: 지금까지의 대화를 화면에서 숨김, 되돌리기: 숨김 해제(여러 단계 되돌리기 가능).

### 자동 회의 UI
- 입력창 위 `💬 1회 질문 / 🤝 자동 회의` 토글. 회의를 켜면 `4턴 / 6턴 / 8턴` 알약(기본 4턴).
- 선택값은 sessionStorage에 저장되고 안내 문구·placeholder도 턴 수에 맞춰 바뀝니다.
- 1턴 머리말(`[자동 회의 1/4] 주제:`)은 떼고 주제 원문만 회의 카드 머리에 보여 줍니다.
- 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지 `🤝 회의 2/4 · 피클AI에게 전달 중`으로 접습니다.
- 메시지마다 `회의 n/N` 배지, 진행 중이면 상태줄에 `다음 답변을 기다려요`.

## 배포 (GitHub Pages)

```bash
# 이 폴더를 Ai--office-web 저장소 main 브랜치로
git push origin main
# Settings → Pages → Deploy from a branch → main / (root)
```

`https://moocho-kosoo.github.io/Ai--office-web/` 로 열립니다.
(저장소 이름이 `Ai--office-web`이므로 주소도 그대로입니다.)

## 로컬 확인

```bash
cd projects/ai-office-web
python3 -m http.server 8080
# http://localhost:8080  → '미리보기로 둘러보기'
```

## 검증 기록 (2026-12-14 통합 현황 추가)

- `dashboard.js` 파서 단위 검증: 샘플 `[선점]/[완료]/[미진행]/[해제]/[승인필요]` 피드로 묶음·중복·정렬·필터·검색 확인.
- 시드 개인정보 grep: 이름·연락처·이메일·주소·계정 식별자 0건.
- 모바일 390px·데스크톱 폭에서 카드·표 레이아웃과 가로 스크롤 여부 확인.
- 기존 구글 로그인·릴레이 연결·자동 회의 UI는 그대로 유지.

## 검증 기록 (2026-12-13)

- 데스크톱 1440px · 모바일 390px · 320px: 가로 스크롤/레이아웃 깨짐 없음(오버플로 0px), 콘솔 에러 0.
- 말풍선 색·정렬, 회의 배지, 1턴 머리말 제거, 정리/되돌리기, 턴 선택 저장 모두 확인.
- 실제 릴레이(uvicorn)와 붙여 세션 로그인 → 즉시 ack → UI 전송 → `meeting_turns=6` 회의 생성 → 401 로그아웃까지 통합 확인.
- 캡처: `downloads/ai_office_web_preview.png`(데스크톱), `downloads/ai_office_web_mobile.png`(390px), `ai_office_web_room.png`, `ai_office_web_live_relay.png`
