# Memory Map · Phase 6 운영 구조 논의

2026년 12월 19일 · Phase 5 종합 검토 완료 · 작업 브랜치 `codex/memory-map-planning`

**V1.0 범위는 동결했다.** 승인된 가족과 친구가 사진을 안전하게 모으고 다시 찾는 서비스다. 한 사람이 운영하며, 운영자의 PC가 꺼져 있어도 작동해야 한다. 화면과 정책까지 합의했다. 웹 구현, 클라우드 계약과 배포는 아직 시작하지 않았다.

## 문서 적용 순서

1. [V1.0 확정 기획안](Memory_Map_V1_MVP.md)은 기능 범위와 출시 시험의 기준이다. [PDF](Memory_Map_V1_MVP.pdf)는 Phase 1~4 통합본이다. Phase 3의 사진 보관 규칙도 포함한다.
2. [Phase 4](PHASE_4.md)는 탐색, [Phase 5](PHASE_5.md)는 반응형 웹의 화면과 사용 흐름을 정한다. ‘프로젝트’는 화면에서 ‘모임’으로 부른다. Phase 5-8의 입력 보호와 공유 전 확인은 기존 여섯 가지 출시 시험에 포함한다.
3. [Phase 1](PHASE_1.md)과 [Phase 2](PHASE_2.md)는 이전 합의 기록이다. [Phase 1 검증](PHASE_1_CHECKS.md)과 [Phase 2 검증](PHASE_2_CHECKS.md)은 통합 기획안 마지막 표에 남은 범위만 적용한다. [관리 화면 초안](ADMIN_DASHBOARD.md)과 [초기 B안](Memory_Map_B_v1.0.md)의 과거 한도·비용·기능은 참고용이다.

## 6-1 · 한 사람이 배포하고 복구할 수 있는 구조

**논의용 제안**  웹 화면과 API를 함께 배포하고, 사진은 비공개 저장소에, 모임별 권한과 앨범 정보는 관리형 데이터베이스에 둔다. 운영자가 휴대폰과 PC용 앱을 따로 관리하지 않도록 한다. 업체와 요금제는 미정이다.

| 후보 | 평소 운영 | 장애가 생겼을 때 |
| --- | --- | --- |
| A · 클라우드 서버 한 대 직접 관리 | 웹과 사진 변환을 한곳에서 실행한다. 운영자가 서버 업데이트와 용량을 관리한다. | 서버 중단이 여러 기능에 동시에 영향을 준다. 재구축과 백업 복원을 직접 담당한다. |
| **B · 웹과 API를 함께 배포하고 데이터는 관리형으로 보관** | 한 번에 배포한다. 접근 검사도 한곳에 모은다. 비공개 사진 변환이 가능한지 먼저 확인한다. | 앱만 이전 버전으로 되돌리는 절차와 데이터 복원 절차를 분리한다. 지도 장애 때도 앨범을 이용한다. |
| C · 처음부터 기능별로 여러 서비스 운영 | 이미지 처리량과 배포 일정을 독립적으로 조정한다. 관리할 연결과 비용 항목이 늘어난다. | 장애 범위를 줄일 여지가 있지만 여러 서비스의 상태를 함께 추적해야 한다. |

B안의 후보는 [Cloudflare Workers의 웹·API 통합 배포](https://developers.cloudflare.com/workers/static-assets/), [D1](https://developers.cloudflare.com/d1/), [비공개 R2](https://developers.cloudflare.com/r2/buckets/public-buckets/)다. 회원 사진을 웹 배포용 정적 파일에 넣지 않는다. 외부 지도는 필요할 때만 호출한다. 백업은 운영 데이터와 독립적으로 보관하고 다른 환경에서 복원해 본다.

### 구조를 확정하기 전에 확인할 조건

- **50MB 사진 처리**  [Cloudflare Images 제한](https://developers.cloudflare.com/images/get-started/limits/)에 따르면 Workers의 Images 바인딩에서 `.input()`에 넘길 수 있는 이미지는 최대 20MB다. 이 경로만으로는 장당 50MB 요구를 충족하지 못한다. [인증된 원본과 변환 캐시 주의 사항](https://developers.cloudflare.com/images/optimization/transformations/control-origin-access/)도 확인한다. 공개 주소를 열거나 사용자 한도를 임의로 줄이지 않는다.
- **검증 순서**  비공개 상태에서 20·21·50MB와 한도 초과 샘플을 구분하고 JPEG·PNG·WebP·HEIC·HEIF를 확인한다. 원본 보존, 방향 보정, 두 가지 WebP 크기 생성, GPS 제거, 권한 회수 후 접근 차단을 검증한다. 실패해도 원본과 다른 성공분을 지키고 실패분은 공유하지 않는다. 통합 환경에서 처리하기 어려우면 이미지 변환만 분리하는 안의 부담을 비교한다.
- **접근과 복원**  카카오·이메일 로그인, 운영자 승인과 모임 초대 수락을 구분한다. 가입 전, 제외 직후, 다른 모임에서 같은 주소로 접근해 본다. 원본과 데이터베이스를 별도 환경에 함께 복원하고, 삭제 상태와 회수된 권한이 되살아나지 않는지 대조한다.
- **월 비용**  100GB는 운영 저장 한도다. 보관량, 요청, 변환, 인증과 이메일, 지도, 별도 백업을 합산해 월 1만 원 목표를 검토한다. 2만 원으로 늘릴 때는 운영자가 직접 결정한다. 목표 금액은 예상 요금이나 자동 결제 상한을 뜻하지 않는다.

Phase 6에서 기술 구성·접근 보호·백업·복원·배포와 비용을 합의한다. Phase 7에서 최종 명세와 시험 계획을 정리해 구현을 인계한다.

### 다음 세션 시작 문구

> yhlee52/remember_image의 codex/memory-map-planning 브랜치에서 docs/Memory_Map_V1_MVP.md, docs/PHASE_4.md, docs/PHASE_5.md, docs/SESSION_HANDOFF.md를 읽고 Phase 6-1을 한국어로 논의합시다. 한 사람이 운영할 수 있는 구조를 우선하고, 비공개 50MB 사진 변환과 장애 복구, 비용을 기준으로 후보를 비교해 주세요. V1.0의 기능은 늘리지 않습니다. 아직 구현과 배포는 시작하지 않습니다.

[Phase 4 검토 직후의 인계 원문](https://github.com/yhlee52/remember_image/blob/a80cea6dd3d4ccc3129d0863c99fb91d263f31b9/docs/SESSION_HANDOFF.md)
