/* ─────────────────────────────────────────────────────────────
   AI 비서실 대시보드 설정
   비밀값은 절대 넣지 않습니다. 아래 두 값만 채우면 됩니다.

   1) GOOGLE_CLIENT_ID : Google Cloud Console → 사용자 인증 정보 → OAuth 웹 클라이언트 ID
                          (승인된 JavaScript 출처에 이 페이지 주소를 등록)
   2) RELAY_BASE_URL   : Render에 올린 릴레이 주소 (예: https://ai-office-relay.onrender.com)

   두 값이 비어 있으면 화면을 둘러볼 수 있는 '미리보기 모드'로 동작합니다.
   실제 사용 시 값을 채우면 미리보기는 자동으로 꺼집니다.
   ───────────────────────────────────────────────────────────── */
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "503645091392-3fsho7o7iikpbk7bp6adofvc9v4ao0h1.apps.googleusercontent.com",
  RELAY_BASE_URL: "https://ai-office-relay-6g14.onrender.com",

  /* 선택 */
  DEMO_MODE: false,       // true로 두면 강제로 미리보기 모드
  OFFICE_POLL_MS: 25000,  // 비서실 지시 탭 폴링 주기 (25초)
  ROOM_POLL_MS: 28000     // 에이전트 채팅방 동기화 주기 (28초)
};
