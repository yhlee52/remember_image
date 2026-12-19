# Memory Map

## 비공개 웹 앨범 · V1.0 MVP

가족과 친구가 각자 고른 사진을 한 앨범에 모으고, 날짜와 장소로 다시 찾는 비공개 웹 서비스입니다. 첫 배포의 목표는 사진을 안전하게 보관하고 승인된 모임 안에서 공유하는 것입니다.

**[V1.0 시범 운영 기준](docs/Memory_Map_V1_MVP.md)** · [열람용 PDF](docs/Memory_Map_V1_MVP.pdf) · [탐색](docs/PHASE_4.md) · [화면](docs/PHASE_5.md) · [기술과 비용](docs/PHASE_6.md) · [검증 기록](docs/PHASE_6_CHECKS.md) · [Phase 7 인계](docs/SESSION_HANDOFF.md)

- 이메일·비밀번호로 로그인하고 운영자 승인과 해당 모임 초대 수락을 거칩니다. 운영자 한 명만 모임을 만들며 모든 모임에 참여합니다.
- 첫 한 달은 운영자 포함 3~5명, 월 0원 목표로 시작합니다. 회당 30장, 장당 20MB, 운영 공간 8GB가 기본값입니다. 원본은 비공개로 보존하고 다른 사업자에 백업합니다.
- 앨범과 사진은 최신순입니다. 날짜와 장소를 직접 고치고 모임 안에서 검색하거나 지도로 다시 찾습니다. 공유 전 초안은 올린 사람만 봅니다.
- **2026-12-20 · Phase 6 기획 검토 완료, 웹 구현 전**입니다. 실제 사진을 받기 전에 인증·위치 보호·삭제·복원·비용을 시험합니다. 다음은 Phase 7 구현 명세와 출시 시험입니다.

---

## 기존 데스크톱 앱

아래의 기능, 실행 절차와 개발 후보는 로컬 데스크톱 프로토타입에 해당합니다.

Memory Map은 로컬 사진 폴더를 촬영 시간과 위치로 탐색하는 데스크톱 사진 보관함 프로토타입입니다. 사진 원본은 앱 밖의 사용자가 선택한 폴더에 그대로 두고, 앱은 EXIF 메타데이터와 썸네일 색인만 로컬에 저장합니다.

## 현재 구현된 기능

- 사용자가 원하는 로컬 사진 폴더 선택
- 하위 폴더를 포함한 사진 검색
- EXIF 원본 촬영 시각, GPS, 카메라, 방향 정보 추출
- EXIF 촬영 시각이 없을 때 `YYYYMMDD_HHMMSS` 파일명 사용
- 연도와 날짜로 묶은 타임라인 갤러리
- 완전히 오프라인인 OpenStreetMap + Natural Earth 전 세계 벡터 지도
- 국가·도·주 경계와 도시, 간선도로, 철도, 토지 이용, 강과 호수를 줌 단계에 맞춰 표시
- 지도 줌 수준에 따라 사진 위치를 자동으로 합치고 나누는 군집화
- 사진 상세 보기와 원본 이미지 열기
- 선택한 사진을 보관함 폴더로 복사해 추가
- 사진을 영구 삭제하지 않고 운영체제 휴지통으로 이동
- SQLite 메타데이터 색인과 파일 기반 썸네일 캐시
- 타임라인을 200장 단위로 조회하고 화면 근처의 썸네일만 지연 로딩
- 지도에서는 썸네일을 제외한 경량 좌표 데이터만 별도로 로딩
- 변경되지 않은 사진은 EXIF 분석과 썸네일 생성을 생략

## 기술 구성

- Tauri 2: 데스크톱 셸과 네이티브 기능 연결
- React + TypeScript + Vite: 사용자 화면
- Rust: 폴더 검색, EXIF 분석, 썸네일 생성, 파일 작업
- SQLite: 로컬 사진 색인
- MapLibre GL JS: 지도 렌더링과 동적 사진 군집화
- Protomaps PMTiles: OpenStreetMap + Natural Earth 기반 전 세계 오프라인 벡터 지도
- Natural Earth 10m: 저용량 원본 지도 데이터와 재생성 도구

상세 지도 본체는 줌 0~8을 담은 약 552MB PMTiles 단일 파일이며, 오프라인 글꼴과 아이콘을 포함한 전체 지도 자산은 약 585MB입니다. PMTiles 파일은 용량 때문에 Git에 포함하지 않으며 아래의 `npm run maps:detailed` 명령으로 생성합니다. 낮은 줌에서는 국가와 주요 도시가 보이고, 확대할수록 광역 경계, 더 작은 도시, 간선도로, 철도, 토지 이용과 수계가 나타납니다. 줌 8보다 더 확대할 수는 있지만 마지막 벡터 타일을 확대하므로 동네 골목이나 건물 단위의 새로운 정보는 추가되지 않습니다.

## 개발 환경 준비

Windows에서 다음 도구가 필요합니다.

1. Node.js 20 이상
2. Rust stable MSVC 도구 체인
3. Microsoft C++ Build Tools의 `Desktop development with C++`
4. Microsoft Edge WebView2 Runtime

Rust가 없다면 PowerShell에서 설치할 수 있습니다.

```powershell
winget install --id Rustlang.Rustup --exact
rustup default stable-msvc
```

설치 직후 터미널이 `cargo`를 찾지 못하면 터미널을 다시 열어주세요.

현재 터미널에서만 Cargo 경로를 즉시 적용하려면 다음 명령을 사용할 수 있습니다.

```powershell
$env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
```

## 설치 및 실행

프로젝트 폴더에서 의존성을 설치합니다.

```powershell
npm install
npm run maps:detailed
```

개발 모드로 데스크톱 앱을 실행합니다.

```powershell
npm run tauri dev
```

앱이 열리면 **사진 폴더 선택하기**를 누르고 테스트 폴더를 선택합니다.

```text
C:\path\to\your\photos
```

선택한 폴더 경로는 앱의 로컬 저장소에 기억되며 다음 실행 때 자동으로 다시 읽습니다. 첫 스캔에서는 모든 사진의 썸네일을 생성하므로 시간이 조금 걸릴 수 있고, 이후 스캔부터는 변경된 파일만 다시 처리합니다.

이전 버전의 Base64 썸네일이 SQLite에 들어 있는 경우 첫 실행 때 자동으로 파일 캐시로 이전하고 데이터베이스 공간을 회수합니다.

## 대용량 사진 보관함 구조

수천~수만 장에서도 전체 썸네일이 한꺼번에 메모리로 들어오지 않도록 다음과 같이 분리되어 있습니다.

- SQLite: 파일 경로, 촬영 시간, GPS, 카메라와 이미지 크기 등 작은 메타데이터만 저장
- 썸네일 캐시: 앱 데이터 폴더의 `thumbnails` 아래에 480px JPEG 파일로 저장
- 타임라인: 촬영 시간순으로 200장씩 SQL 페이지 조회
- 화면: 현재 화면 주변 500px 안에 들어온 썸네일만 요청
- 지도: 위치가 있는 사진의 경로·시간·위도·경도만 조회
- 변경 스캔: 폴더의 파일 정보와 DB 색인을 한 번에 읽어 비교하고, 새 파일과 수정 파일만 병렬 처리
- DB 쓰기: 여러 사진을 하나의 SQLite 트랜잭션으로 저장

자동 테스트는 10,000개의 메타데이터 행에서 중간 페이지 200개만 반환하고, 응답 JSON에 썸네일 데이터나 캐시 경로가 포함되지 않는지 검증합니다. 이는 대량 데이터 조회 구조에 대한 테스트이며, 실제 10,000개 원본 파일의 최초 이미지 디코딩 시간은 PC와 저장장치 성능에 따라 달라집니다.

## 배포용 앱 빌드

```powershell
npm run tauri build
```

빌드 결과는 다음 폴더 아래에 생성됩니다.

```text
src-tauri\target\release\
src-tauri\target\release\bundle\
```

## 검증 명령

프런트엔드 타입 검사와 프로덕션 번들 빌드:

```powershell
npm run build
```

Rust 단위 테스트:

```powershell
cargo test --manifest-path src-tauri\Cargo.toml
```

실제 사진 폴더까지 포함한 인덱싱 테스트:

```powershell
$env:MEMORY_MAP_TEST_PHOTOS='C:\path\to\photos'
cargo test --manifest-path src-tauri\Cargo.toml scans_configured_photo_library -- --nocapture
```

실제 사진 테스트는 시스템 임시 폴더에 별도의 SQLite 파일을 만들고 테스트가 끝나면 제거합니다. 사진 원본은 변경하지 않습니다.

### 오프라인 지도 데이터 갱신

배포용 앱은 생성된 지도 데이터를 포함하므로 실행 중에는 인터넷이 필요하지 않습니다. 소스 저장소에는 대용량 PMTiles 파일을 포함하지 않으므로 최초 개발 환경 준비 시, 또는 최신 OpenStreetMap 기반 전 세계 상세 지도로 갱신할 때 다음 명령을 실행합니다.

```powershell
npm run maps:detailed
```

이 명령은 최근 Protomaps 일일 빌드를 찾아 전 세계 줌 0~8만 `public/maps/world-z8.pmtiles`로 추출합니다. 실행 중에는 인터넷 연결과 약 1GB 이상의 여유 공간이 필요합니다. 기존 지도는 새 파일 생성이 성공한 뒤에만 교체됩니다.

저용량 Natural Earth 원본 자산만 다시 생성하려면 다음 명령을 사용합니다.

```powershell
npm run maps:build
```

생성 스크립트는 필요한 속성만 남기고 라벨 중복과 좌표 정밀도를 정리해 `public/maps`에 저장합니다. 데이터 생성 과정에는 인터넷 연결이 필요하지만, 완성된 앱은 해당 파일을 로컬에서만 읽습니다.

### Windows에서 `EBUSY ... memory_map_lib.dll` 오류가 발생할 때

Cargo가 빌드 중인 DLL을 Vite가 감시하면 Windows 파일 잠금 오류가 날 수 있습니다. 이 프로젝트의 `vite.config.ts`는 `src-tauri`를 Vite 감시 대상에서 제외하도록 설정되어 있습니다. 수정 전 실행 프로세스가 남아 있다면 터미널에서 `Ctrl+C`를 누른 뒤 다시 실행하세요.

```powershell
npm run tauri dev
```

## 사진과 로컬 데이터 처리

- 지원 형식: JPG/JPEG, PNG, WebP, TIFF
- 원본 사진: 사용자가 선택한 폴더에 유지
- 사진 추가: 선택한 파일을 현재 보관함 폴더로 복사
- 사진 삭제: 운영체제 휴지통으로 이동
- 앱 색인: Windows의 앱 데이터 폴더 아래 `com.memorymap.desktop/memory-map.sqlite3`
- 썸네일 캐시: 같은 앱 데이터 폴더 아래 `com.memorymap.desktop/thumbnails/`
- 네트워크 전송: 없음
- 지도 데이터: 로컬 빌드에서 생성한 약 552MB의 Protomaps PMTiles와 약 23.4MB의 Natural Earth 10m 자료를 앱 번들에 포함
- 지도 출처와 이용 조건: OpenStreetMap ODbL Produced Work, Protomaps BSD-3 스타일, Natural Earth 공개 도메인 데이터

사진 원본, 로컬 색인 데이터베이스, 환경 변수 파일과 생성된 PMTiles 파일은 Git에 포함되지 않도록 `.gitignore`에 등록되어 있습니다.

## 프로토타입의 제한 사항

- HEIC/HEIF는 아직 지원하지 않습니다.
- 전 세계 지도는 줌 8까지만 내장되어 있어 간선도로 수준이며, 동네 골목과 건물은 표시하지 않습니다.
- 역지오코딩과 장소명 검색은 아직 없습니다.
- 폴더를 외부에서 변경한 경우 현재는 **새로고침** 버튼을 눌러야 합니다.
- 대량 사진의 최초 색인은 백그라운드 스레드에서 실행되지만 세부 진행률과 취소 버튼은 아직 없습니다.
- 지도는 수만 개 좌표를 클라이언트에서 군집화합니다. 수십만 장 규모에서는 SQLite 기반 공간 군집화가 추가로 필요합니다.
- 모바일에서는 사진 보관함 권한과 파일 가져오기를 플랫폼별로 연결해야 합니다.

## 데스크톱 앱의 다음 개발 후보

1. 폴더 변경 자동 감지와 색인 진행률·취소
2. 군집 원에 대표 사진 썸네일 표시
3. 월·일·시간 범위를 드래그해서 탐색하는 타임라인
4. 즐겨찾기, 태그, 앨범
5. 오프라인 행정구역 데이터와 선택적 역지오코딩
6. 수십만 장을 위한 SQLite R-Tree 공간 군집화
7. HEIC/HEIF 지원
8. Android와 iOS 사진 보관함 연동
