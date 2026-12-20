# Memory Map Phase 7-3 · 사진 한 장의 비공개 변환 검사

이 폴더 안에서 합성 JPEG를 만들어 검사한다. 후속 HEIC 검사에서만 합성 JPEG로 HEIC 한 장을 만든다. 개인 사진, 파일 경로, 외부 URL은 입력받지 않는다. 기존 데스크톱 앱의 설치나 실행은 필요 없다.

| 단계 | Worker / 변환 위치 | 실행 범위 |
| --- | --- | --- |
| L | PC / 로컬 시뮬레이터 | 계정 없이 자동 검사한다. |
| R | PC / Cloudflare Images | 본인 확인 후 기본 검사 최대 3회. 후속 JPEG 3회와 HEIC 1회는 각각 별도 실행한다. |
| E | Cloudflare / Cloudflare Images | 2026-12-20 승인 시험 1·2차 종료 및 삭제 확인. 두 시험 모두 무료 CPU 기준을 초과했다. 추가 배포는 별도 승인 대상이다. |

## 1. Windows PowerShell에서 L 실행

1. [Node.js 24 LTS](https://nodejs.org/en/download)를 설치한다. npm이 함께 설치된다. [Wrangler가 공식 지원하는 Windows 환경](https://developers.cloudflare.com/workers/wrangler/install-and-update/)은 Windows 11이다.
2. 작업 브랜치 `codex/phase-7-3-image-probe`의 `experiments\cloudflare-images` 폴더를 파일 탐색기로 연다. 주소 표시줄에 `powershell`을 입력하고 Enter를 누른다.
3. 아래 명령을 **한 줄씩** 실행한다. `node` 버전은 `v24`로 시작하는지, 현재 폴더에 `verify.mjs`가 있는지 확인한다. `npm.cmd`는 PowerShell 실행 정책을 바꾸지 않고 사용할 수 있다.

```powershell
node --version
npm.cmd --version
Get-Item .\verify.mjs
npm.cmd ci
npm.cmd run verify:local
```

처음 설치할 때는 npm 패키지를 내려받을 인터넷 연결이 필요하다. 이미 설치했다면 마지막 한 줄만 다시 실행한다. 브라우저나 두 번째 터미널을 열 필요가 없다.

마지막 JSON의 `phase`가 `L`, `binding`이 `env.IMAGES Images local`, `status`가 `통과`인지 확인한다. [시간을 뺀 예시](example.local.json)와 비교할 수 있다. 최근 기록은 `results/local.json`에 덮어쓴다.

### macOS / Linux

[Wrangler 운영체제 요구사항](https://developers.cloudflare.com/workers/wrangler/install-and-update/)과 Node.js 24 LTS를 확인한다. 저장소 최상위 폴더에서 시작한다.

```sh
cd experiments/cloudflare-images
npm ci
npm run verify:local
```

## 2. R은 본인이 전송할 때만 실행

**연결 전 확인** · [원격 바인딩](https://developers.cloudflare.com/workers/local-development/#remote-bindings)은 Wrangler가 Cloudflare에 임시 연결을 만든다. 이 프로젝트의 Wrangler 4.176.0은 연결에 필요한 `workers.dev` 하위 도메인이 계정에 없으면 자동 등록을 시도할 수 있다. 이 동작은 연결 진단에도 해당한다. 원치 않으면 확인 문구를 입력하지 않는다. 개인 도메인이나 존을 추가할 필요는 없다.

1. 먼저 L을 통과한다. [Cloudflare 대시보드](https://dash.cloudflare.com/)에서 대상 계정, Workers·Images의 무료 상태와 남은 제공량을 확인한다. [Images 사용량](https://developers.cloudflare.com/images/pricing/)이 반영될 수 있다. 결제, 카드 등록, 유료 활성화가 필요하거나 계정이 불분명하면 중단한다.
2. L과 같은 폴더에서 아래 명령을 한 줄씩 실행한다. 로그인은 본인 브라우저에서 승인한다. `whoami`가 표시하는 계정을 본인 PC에서만 확인한다. 비밀번호, 토큰, 일회용 코드, 인증 링크, 로그인 화면이나 계정 출력은 공유하지 않는다.

```powershell
npx.cmd wrangler login
npx.cmd wrangler whoami
```

3. 원하는 계정이 맞고 합성 사진 전송에 동의할 때만 아래 명령을 실행한다.

```powershell
npm.cmd run verify:images
```

macOS / Linux에서는 같은 순서로 `npx wrangler login`, `npx wrangler whoami`, `npm run verify:images`를 실행한다.

4. 안내문을 읽고 전송을 승인할 때만 대문자 `IMAGES`를 입력하고 Enter를 누른다. 빈 줄이나 다른 입력, 비대화형 터미널, CI에서는 서버를 시작하지 않는다. 확인 전에는 검사기가 원격 바인딩에 연결하지 않는다.
5. `env.IMAGES Images remote` 표시를 확인한다. Worker는 PC에서 실행한다. 먼저 본문 없는 인증 실패 요청 2건을 PC에서 검사한다. 이어서 가상 GPS와 촬영일이 포함된 **동일 합성 JPEG 바이트**를 감상용, 썸네일, 다운로드용으로 한 번씩만 전송한다. 첫 오류에서 정지하며 자동 재시도하지 않는다. 앱 저장소에는 보관하지 않는다.
6. `results/images-숫자.json`에서 `binding`, `status`, `attempts`(변환 요청 시도), `reportedTransforms`(Worker 응답으로 확인한 호출 수), `copies`(크기와 메타데이터 검사)를 확인한다. 성공 시 두 횟수는 각각 3이다. 통신이 중단되면 실제 처리 건수는 미확인이다. 사용량·요금은 대시보드 집계 후 시험 전후의 차이를 별도 기록한다. 집계 전에는 `미확인`으로 둔다.

### R 후속 08 · JPEG 3종과 HEIC 1종

기존 사본 3종 검사를 통과한 뒤 같은 보호 기준으로 썸네일을 검사한다. 아래 두 명령은 독립적이다. 각 실행 전에 계정과 무료 잔여량을 확인한다. 개인 사진은 쓰지 않는다. 두 명령에 모두 동의하면 Cloudflare에 최대 4건을 새로 요청한다. 첫 오류에서 해당 실행을 멈추며 자동 재시도하지 않는다.

| PowerShell 명령 | 전송 승인 문구 | 전송 순서 | 결과 파일 |
| --- | --- | --- | --- |
| `npm.cmd run verify:followup` | `FOLLOWUP` | 회전 → 2,400만 화소 → 20MB JPEG 각 1회 | `results/followup-숫자.json` |
| `npm.cmd run verify:heic` | `HEIC` | 합성 HEIC 최대 1회 | `results/heic-숫자.json` |

각 명령을 한 줄씩 실행한다. 안내를 읽고 동의할 때만 해당 대문자를 입력하고 Enter를 누른다. 빈 줄은 취소다. macOS / Linux에서는 `npm.cmd`를 `npm`으로 바꾼다. `inputs`는 전송할 표본, `bindingOutputs`는 Images 응답의 안전성 판정, `copies`는 최종 검사에 통과한 사본이다. 실제 변환 횟수와 요금은 대시보드에서 별도로 확인한다.

| 입력 | 검사 기준 | 로컬 결과 | R 결과와 최종 사본 크기 |
| --- | --- | --- | --- |
| `rotated` | 900 × 600 JPEG의 EXIF 방향 6 적용 후 320 × 480, 모서리 4곳 대조 | 통과 | 통과 · 4곳 일치 · 7,858바이트 |
| `highPixels` | 합성 사진을 6,000 × 4,000으로 확대한 JPEG에서 480 × 320 생성 | 통과 | 통과 · 7,298바이트 |
| `atLimit` | 원래 픽셀을 유지한 20,000,000바이트 JPEG에서 480 × 320 생성 | 통과 | 통과 · 7,250바이트 |
| `overLimit` | 20,000,001바이트 JPEG를 PC의 Worker에서 413으로 차단, 변환 0회 | 통과 | 통과 · 원격 전송 전 차단 |
| `heic` | HEVC로 인코딩한 900 × 600 HEIC에서 480 × 320 생성 | 생성·디코딩·Worker 입력 검증 통과 | 통과 · 7,488바이트 |

20MB는 APP15 패딩으로 맞추고 2,400만 화소는 디코딩할 픽셀 수를 늘렸다. 두 검사는 전송량과 화소 수를 구분한다. 고화소 원본의 세부 묘사나 HDR 품질은 측정하지 않는다.

[Cloudflare 입력 한도와 형식](https://developers.cloudflare.com/images/get-started/limits/)에 따르면 Images 바인딩의 입력 상한은 20MB이고 HEIC는 지원 형식이다. 이 검사기는 해시가 일치하는 합성 HEIC 한 종류만 허용한다. 이 환경의 exifr 7.1.3은 해당 HEIC의 EXIF 위치를 직접 해석하지 못했다. 그래서 표본을 만들 때 디코더가 읽은 EXIF 및 파일 끝의 EXIF를 생성 전 데이터와 대조한다. Worker가 파일 해시를 확인하고 그 범위에서 촬영일·좌표·표식을 다시 대조한다. 예상과 다른 배치는 차단한다. 다른 HEIF 변형, 실기기 HEIC와 HDR은 별도 표본이 없어 미실행이다.

#### 후속 로컬 재검사와 새 PC의 HEIC 준비

현재 작업 PC는 설치를 마쳤다. `npm.cmd run verify:followup:local`은 원격 연결 없이 JPEG 3종을 변환하고 HEIC 입력을 검증한다. `results/local-followup.json`에서 `heicInput.decoded`와 `workerInput`을 확인한다. HEIC 입력 검사는 로컬에서 Worker의 Images 호출 직전까지만 모의 검사한다. 인코더가 없으면 로컬 JPEG 검사는 진행하고 HEIC는 미실행으로 표시한다. 원격 HEIC 명령은 표본 준비 실패 시 연결 전에 멈춘다.

새 PC에서 HEIC까지 검사하려면 프로젝트의 npm 설치 후 실험 폴더에서 다음을 실행한다. Python 3.14.5와 아래 버전의 Windows용 바이너리를 사용해 확인했다. JPEG에는 Python이 필요 없다.

```powershell
python -m venv .probe-heic
.\.probe-heic\Scripts\python.exe -m pip install --only-binary=:all: pillow-heif==1.9.0 Pillow==13.0.0
npm.cmd run verify:followup:local
```

macOS / Linux에서는 `python3 -m venv .probe-heic`, `.probe-heic/bin/python -m pip install --only-binary=:all: pillow-heif==1.9.0 Pillow==13.0.0`, `npm run verify:followup:local` 순서다. 해당 플랫폼의 바이너리가 필요하다. 정리할 때 이 실험 폴더의 `.probe-heic`만 삭제하면 추가 인코더도 제거된다.

## 3. 검사 내용과 결과 해석

| POST 경로 | 요청한 WebP 품질 | 3,024 × 2,016 표본의 기대 해상도 |
| --- | --- | --- |
| `/probe/view` | 82 | 2,048 × 1,365 |
| `/probe/thumb` | 82 | 480 × 320 |
| `/probe/download` | 95 | 3,024 × 2,016 |

- 매 요청에 JPEG 한 장과 출력 한 종류를 대응시킨다. 가로·세로에 같은 상한과 `scale-down`을 적용한다. 감상용 짧은 변은 계산값 1,365.333…에서 올림된 1,366도 허용하고 근거를 기록한다. 다운로드는 별도 요청에서만 만든다.
- L은 타입 검사 → Wrangler `deploy --dry-run` 번들 검사 → 표본 생성 → `dev --local` → 검사 → 서버 종료와 포트 반환 확인 순서다. [Wrangler의 로컬 모드](https://developers.cloudflare.com/workers/wrangler/commands/workers/)로 원격 바인딩을 끈다. R은 [원격 바인딩](https://developers.cloudflare.com/workers/local-development/) 설정에서 `images.remote`만 켜고 `--local`과 `--remote`를 모두 생략한다. 두 설정 모두 미리보기 URL과 workers.dev를 끈다.
- 실행마다 32바이트 난수로 인증값을 만든다. 자식 프로세스 환경과 요청의 Authorization 헤더에만 전달하며 파일로 남기지 않는다. 빈 인증값, 누락, 불일치는 본문을 읽기 전 거부한다. 두 포트는 `127.0.0.1` 전용이며 자식 프로세스의 기동 신호와 바인딩 모드를 확인한다.
- [Images 입력 한도](https://developers.cloudflare.com/images/get-started/limits/) 시험에서는 1MB를 1,000,000바이트로 계산한다. 선언한 길이와 실제 스트림을 모두 검사한다. 이번 실행에서 생성한 표본의 SHA-256만 허용한다. 형식과 원본 EXIF의 촬영일·가상 위치 등을 확인하고 판독 실패도 차단한다.
- [Images 바인딩의 메타데이터 제약](https://developers.cloudflare.com/images/optimization/features/#metadata) 때문에 Worker가 RIFF·WebP 길이, 단일 불투명 VP8 영상 청크, 해상도와 표식을 확인한다. 추가 청크, 원본 반환, 안전성을 판단할 수 없는 결과는 차단한다. 성공 시에만 `200`, `image/webp`, `private, no-store`로 사본을 보낸다. 실패 응답에는 사진을 담지 않는다.
- 검사기는 sharp로 별도 디코딩하고 해상도, EXIF·XMP·IPTC, 추가 청크와 표식을 대조한다. R에서는 사본을 재인코딩하지 않는다. L의 모의 검사로 바인딩에 전달한 품질값을 확인한다. 실제 인코더의 결과와 요금, 서버 CPU는 L에서 판단할 수 없다.
- L의 변환 6회는 기본 3종과 20MB, 작은 사진, 회전 사진 각 1회다. APP15 패딩 전후 픽셀 일치는 전송량 경계만 검증한다. 회전은 EXIF 방향 6인 사진의 네 모서리를 시계 방향 90도 기준과 대조한다.

### 2026-12-20 검사 기록

기준은 `origin/codex/memory-map-planning`의 `e5222a6`이다. Windows x64 빌드 19045, Node.js 24.16.0, npm 11.13.0, Wrangler 4.176.0, sharp 0.35.5, exifr 7.1.3, TypeScript 5.9.3에서 확인했다. 예비 시험의 sharp 0.34.5에 npm 보안 경고가 있어 [수정 버전](https://github.com/advisories/GHSA-wq5f-xc86-pv6w)으로 고정했다.

| ID | 환경 및 판정 | 확인한 근거 |
| --- | --- | --- |
| 01 | L 통과 | 잠금 파일 재설치, 타입·번들 검사, 반복 실행, 종료 후 포트 반환 |
| 02 | L·R 통과 | 인증 누락·오류 각각 401, 변환 0회 |
| 03 | L 통과 · R 기본 실패 · R 별도 사본 통과 | 원본 조건 일치. L의 WebP 3종은 표 순서로 426,498 / 6,252 / 1,504,094바이트. R 기본 검사는 감상용에서 중단했다. 별도 검사에서 Images 응답 3종은 모두 EXIF와 합성 저작권 표식이 남아 차단했고, Worker가 만든 사본 3종은 독립 디코딩·해상도·메타데이터 검사를 통과했다. |
| 04 | L 통과 | 20,000,000바이트 200, 20,000,001바이트는 길이 유무와 관계없이 413 |
| 05 | L 통과 | 위장·손상·연결된 JPEG 거부, 모의 변환 오류 3건 및 위험 출력 39건 차단. 저작권 표식만 포함한 WebP와 원본 EXIF를 유지한 WebP를 구분 |
| 06 | L 통과 | 작은 사진 240 × 160 유지, 회전 후 320 × 480과 네 모서리 일치 |
| 07 | R 연결 통과 · 사용량 및 요금 미확인 | `env.IMAGES Images remote` 확인. 기본 검사 1회, 감상용 진단 2회, 별도 사본 검사 3회, 후속 JPEG 3회, HEIC 1회로 누적 변환 시도 10회. 실제 계정 집계는 미확인이다. |
| 08 | R 후속 JPEG 3종·합성 HEIC 1종 통과 | 회전·2,400만 화소·20MB JPEG와 합성 HEIC의 최종 썸네일 검사 및 20MB 초과 사전 차단 통과. 실기기 HEIC·다른 HEIF 변형·HDR은 미실행이다. |
| 09 | E 1·2차 기능·정리 통과 · 무료 CPU 기준 실패 | 각 시험에서 인증 거절 2건, 정상 사본 6건, 실행 오류 0건. 최적화 후 평균 CPU는 70.3% 줄었지만 최솟값도 10.553ms였다. 두 시험 Worker 모두 삭제했다. |

원본은 명세와 같은 2,074,770바이트다. Linux 예비값 `b9f61a6a11fd2871862e805d832bd51dfbc6b8705b5992e5f4152e901541e644`와 Windows 관측값 `1acf94136c91156087495a48fc0f31e66ae516b3bcf02a6c7b9f5d23a84f83a8`은 다르다. `matchesReference: false`는 바이트 비교 불일치다. 원인은 미확인이며 같은 생성 조건으로 비교했다.

### R 감상용 검사에서 확인한 차단 원인

세 실행 모두 위 Windows 합성 JPEG를 사용했다. 첫 번째는 `502 / transform`, 두 번째는 `502 / unsafe-webp`였으며 당시 기록만으로는 세부 원인을 구분할 수 없다.

세 번째 실행(11시 58분 KST)에서 Images는 `200`과 `image/webp`를 반환했다. Worker가 `VP8X → VP8 → EXIF` 구조에서 EXIF를 읽었고 파일 안에서 합성 저작권 표식을 찾았다. 보호 기준에 따라 Worker가 `502 / unsafe-webp`로 응답해 검사기로 사진이 전달되지 않았다. 따라서 독립 디코딩은 미실행이다. 합성 좌표·촬영일·작가 표식은 검출되지 않았지만 모든 위치 정보가 제거됐는지는 미확인이다.

[Cloudflare의 기본 설정](https://developers.cloudflare.com/images/optimization/features/#metadata)은 EXIF 저작권을 보존한다. Images 바인딩에는 `metadata=none` 옵션이 없다. 같은 원인을 확인하려고 `check:view`를 반복할 필요는 없다.

### R 별도 사본 검사 결과 · 통과

2026-12-20 12시 09분 KST에 Windows에서 `4e50dc6`의 `npm.cmd run verify:copies`로 실행했다. 앞선 세 실행 및 L과 같은 합성 JPEG를 사용했다. 인증 누락과 오류는 각각 401, 변환 0회였다. 정상 요청 3건과 Worker가 보고한 변환 시도 3건이 일치했다. 서버 종료 후 두 포트가 반환됐다.

| 종류 | 최종 해상도 | Images 응답(바이트) | Worker 사본(바이트) | 사본 검사 |
| --- | --- | ---: | ---: | --- |
| 감상용 | 2,048 × 1,365 | 494,160 | 494,094 | 통과 |
| 썸네일 | 480 × 320 | 7,316 | 7,250 | 통과 |
| 다운로드용 | 3,024 × 2,016 | 2,871,234 | 2,871,168 | 통과 |

세 응답 모두 `VP8X → VP8 → EXIF` 구조에 합성 저작권 표식이 남아 `bindingOutputs`에서 실패했다. Worker가 압축된 VP8 영상만 복사해 만든 파일은 각각 66바이트 작아졌다. 검사기가 세 파일을 각각 디코딩하고 해상도와 메타데이터를 확인해 모두 `source: vp8`, `metadataClean: true`로 기록했다. 이 결과의 적용 범위는 이번 합성 JPEG 한 장이다.

다운로드용 Q95 사본은 입력 JPEG보다 796,398바이트(38.4%) 컸다. 해상도와 메타데이터 기준은 통과했다. 파일 크기는 비교용이며 이 한 장으로 다른 사진의 압축률을 추정하지 않는다.

### R 후속 JPEG 검사 결과 · 통과

2026-12-20 12시 34분 KST에 Windows에서 `4d74980`의 `npm.cmd run verify:followup`을 실행했다. 인증 누락과 오인증은 각각 401, 한도 초과는 413으로 PC에서 차단돼 세 요청의 변환 호출은 0회였다. 정상 표본 3종의 변환 요청과 Worker가 보고한 호출은 각 3회였다.

Images 응답은 회전·고화소·20MB 순서로 7,924 / 7,364 / 7,316바이트였다. 모두 EXIF와 합성 저작권 표식이 남아 그대로는 안전성 검사에 실패했다. Worker가 VP8 영상만 복사한 사본은 각각 66바이트 작아졌고 독립 디코딩·해상도·메타데이터 검사를 통과했다. 판정 범위는 이 세 합성 JPEG의 썸네일이다.

### R 후속 합성 HEIC 검사 결과 · 통과

2026-12-20 12시 40분 KST에 Windows에서 `1b87ca9`의 `npm.cmd run verify:heic`을 실행했다. 합성 HEIC(900 × 600, 226,542바이트)의 디코딩과 원본 표식 대조를 통과했다. 인증 누락·오류는 각각 401로 차단돼 변환 호출이 없었다. 정상 요청 1회와 Worker가 보고한 변환 시도 1회가 일치했다.

Images의 WebP 응답(7,554바이트)은 EXIF와 합성 저작권 표식이 남아 안전성 검사에 실패했다. PC에서 실행한 Worker가 VP8 영상만 복사해 만든 480 × 320 WebP(7,488바이트)는 독립 디코딩·해상도·메타데이터 검사를 통과했다. 이 결과는 해시와 EXIF 배치를 미리 확인한 합성 HEIC 한 장의 썸네일에 한정한다.

R에서 별도 사본 3종과 후속 썸네일 4개를 합쳐 최종 사본 7개가 통과했다. 모두 Images 응답에서 저작권 표식이 검출됐고 Worker가 EXIF를 제외한 뒤 각각 66바이트 작아졌다. 기본 R의 실패 기록은 유지한다.

### 선택 사항 · 별도 사본 검사 재현

기본 R의 실패 판정은 유지한다. 아래 명령은 같은 합성 JPEG로 새 변환을 요청하고, Images가 반환한 파일과 Worker가 전달한 사본을 나눠 검사한다. 기존 결과 JSON에는 이미지 바이트가 없어 재사용할 수 없다.

1. PowerShell에서 실험 폴더를 연다. 이미 설치와 로그인을 마쳤다면 다시 할 필요가 없다. 2절의 계정과 무료 잔여량을 확인한다.
2. 추가 전송을 원할 때만 `npm.cmd run verify:copies`를 실행한다. macOS / Linux에서는 `npm run verify:copies`를 쓴다.
3. 안내를 확인한 뒤 대문자 `COPIES`를 입력하고 Enter를 누른다. 감상용, 썸네일, 다운로드용 순으로 각 1회, 최대 3회 전송한다. 무료분이 차감되거나 요금이 발생할 수 있다. 사본을 만들거나 검사할 수 없으면 즉시 멈추고 재시도하지 않는다.
4. `results/copies-숫자.json`에서 `bindingOutputs`는 가공 전 Images 응답의 판정이다. `copies`는 별도 디코딩과 검사를 통과한 사본이다. `source`가 `vp8`이면 영상만 복사했고 `direct`이면 원격 결과 그대로다. 최상위 `status`는 이 별도 사본 검사의 결과다. 사본이 통과해도 저작권 표식이 남은 Images 응답은 계속 `실패`로 기록한다.

이 실험은 [WebP 구조](https://developers.google.com/speed/webp/docs/riff_container)가 정확히 `VP8X → VP8 → EXIF`이고 크기와 플래그가 일치하며 합성 저작권과 허용된 기본 속성만 읽힌 경우에 한해 압축된 VP8 청크를 그대로 사용한다. 다시 인코딩하거나 변환을 추가 요청하지 않는다. 새 사본도 기존 단일 VP8 검사를 통과해야 한다. EXIF 판독 실패, 합성 GPS·촬영일·작가 정보, 추가 청크나 사본 안의 표식은 차단한다.

**검증 범위** · L 모의 시험에서 VP8 바이트와 디코딩한 픽셀이 그대로임을 확인하고 사본 요청 중 위험한 결과 70건을 차단했다. 대소문자를 섞은 표식 8종을 영상 끝의 서로 다른 세 위치에 넣어 검사한다. 최적화 전 R에서는 실제 변환을 Cloudflare Images가 수행했고 Worker는 PC에서 실행됐다. Cloudflare에서 Worker까지 실행한 결과는 5절에 기록했다.

## 4. 실패 대응과 정리

### R에서 서버 시작 단계가 실패한 경우

사진 전송을 재시도하기 전에 같은 폴더에서 `npm.cmd run check:images`를 실행한다. macOS / Linux에서는 `npm run check:images`를 쓴다. 위 원격 연결 동작에 동의할 때만 `CONNECT`를 입력한다. 검사기는 합성 사진 생성과 HTTP 변환 요청을 건너뛰고 Wrangler의 기동 신호와 IMAGES 연결 모드만 확인한 뒤 종료한다. 진단이 통과해도 실제 변환 성공 여부는 미확인이다.

`results/connect-숫자.json`의 `status`, `binding`과 실패 시 표시되는 `reason`, `wranglerExit`, `cloudflareCode`를 확인한다. 숫자 오류 코드가 없는 경우도 있다. 계정 정보가 섞일 수 있는 Wrangler 출력 원문은 저장하지 않는다. 같은 오류가 계속되면 재시도를 멈추고 진단 결과를 확인한다.

### R에서 감상용 변환이 실패한 경우

기존 `502 / transform`은 Worker가 예외를 처리하면서 반환한 값이다. 최초 기록에는 예외 위치와 Images 오류 번호가 없어 원인을 구분할 수 없다. `matchesReference`는 Linux 기준과의 바이트 비교이며 이 값으로 변환을 중단하지 않는다.

추가 전송을 원하면 계정과 남은 무료 제공량을 확인한 뒤 PowerShell에서 `npm.cmd run check:view`를 실행한다. macOS / Linux에서는 `npm run check:view`를 쓴다. **`VIEW`를 입력하면 동일한 합성 JPEG로 감상용 변환을 최대 한 번 더 요청한다.** 사용량이 반영될 수 있다. 성공해도 썸네일·다운로드로 넘어가지 않으며 자동 재시도하지 않는다.

`results/view-숫자.json`에서 다음 항목을 확인한다. 오류 원문, 계정 정보, 사진 데이터는 저장하지 않는다.

- `stage`는 입력 준비(`input`), 옵션 설정(`transform`), 변환 요청(`output`), 응답 생성(`response`), 본문 읽기(`read`), 안전성 검사(`validate`) 중 예외가 난 위치다.
- `imagesCode`는 [Images 오류 번호](https://developers.cloudflare.com/images/reference/troubleshooting/)다. 바인딩에서 별도 번호 없이 HTTP 오류가 나면 [런타임이 9523으로 표시](https://github.com/cloudflare/workerd/blob/main/src/cloudflare/internal/images-api.ts)할 수 있다. 확인 가능한 HTTP 상태는 `upstreamStatus`에 따로 기록한다. `category`는 오류 문구에 근거한 참고용 분류다.
- `reportedTransforms`는 Worker가 보고한 `.output()` 시도 횟수다. Cloudflare에서 실제로 처리하거나 요금을 부과한 건수는 대시보드 집계 후 확인한다.

### `unsafe-webp`가 나온 경우

Worker가 사본을 반환하지 않고 `stage: validate`와 `webp` 진단만 남긴다. [Cloudflare의 기본 설정](https://developers.cloudflare.com/images/optimization/features/#metadata)에서는 EXIF 저작권이 남을 수 있다. `unsafe-webp`만으로 GPS나 저작권이 발견됐다고 판단할 수는 없다.

| 항목 | 해석 |
| --- | --- |
| `webp.issue` | `metadata`는 메타데이터 청크, `marker`는 표식, `layout`은 단일 VP8 이외의 구조다. `dimensions`는 크기 불일치다. 그 밖의 값은 형식·길이·패딩·프레임 검사 실패를 가리킨다. |
| `webp.chunks` | 확인한 [WebP 내부 구획](https://developers.google.com/speed/webp/docs/riff_container) 목록이다. 미등록 이름은 `other`로 표시한다. `VP8X`만으로 개인정보 잔존 여부를 판단하지 않는다. |
| `webp.signals` | `copyright`, `artist`, `date`는 합성 표식 발견, `gps-match`는 합성 좌표 일치를 뜻한다. `exif-read`는 EXIF 판독, `exif-unreadable`은 판독 실패다. 표식이 없거나 판독에 실패해도 위치 제거를 보증하지 않는다. |
| `webp.bytes`, `webp.frame` | 바인딩에서 받은 바이트 수와 읽을 수 있었던 VP8 헤더 크기다. 디코딩은 차단된 사본에 대해 실행되지 않는다. |

기본 검사에서는 실패한 사본을 저장하거나 보정해 통과시키지 않는다. 세부 진단을 추가하기 전의 기록에는 차단 사유가 일부 누락돼 있다.

### 공통 점검

- 명령을 찾지 못하면 PowerShell을 다시 열고 `node --version`, `npm.cmd --version`을 확인한다. 모듈 오류가 나면 이 폴더에서 `npm.cmd ci`를 실행한다. 버전 확인은 `npm.cmd ls --depth=0`으로 한다.
- 포트 충돌 시 기존 서버로 요청하지 않고 끝난다. `Get-NetTCPConnection -LocalPort 18733,19733 -ErrorAction SilentlyContinue`로 확인한다. 본인이 시작한 중복 검사만 닫는다. 실험 폴더에 별도 `.env`, `.dev.vars` 파일을 두지 않는다.
- 실패 시 `failedStep`, `unexpectedStatus`, `block`을 확인한다. `format`은 응답 형식 오류, `unsafe-webp`는 청크·해상도·표식 등 검증 실패, `quota`는 한도 오류, `transform`은 변환 실패다. R의 시작 정보가 불분명하면 전송을 보류한다. 로그인, 대상 계정, Images 사용 가능 여부와 잔여량부터 확인하고 무작정 재실행하지 않는다.
- 검사 도중에는 Ctrl+C로 중단할 수 있다. 원본과 사본은 메모리에서만 처리한다. 종료 후 필요하면 **이 실험 폴더 안의** `results`, `.wrangler`, `node_modules`만 탐색기에서 지운다. 로그인 세션까지 종료하려면 의존성을 지우기 전에 `npx.cmd wrangler logout`을 실행한다. macOS / Linux는 `npx wrangler logout`을 쓴다.

## 5. E · 승인된 서버 CPU 측정 결과

### 1차 · 최적화 전

**무료 CPU 기준 실패** · 2026-12-20 13시 01분 57초부터 13시 02분 03초까지(KST, 요청 시작 기준) `3609f82`의 Worker로 시험했다. 감상용·썸네일·다운로드용을 각각 2번 순서대로 요청했다. 변환 6건이 모두 HTTP 200으로 끝났지만 [Workers Free의 HTTP 요청당 CPU 10ms](https://developers.cloudflare.com/workers/platform/limits/)를 모두 초과했다. 이 구현으로 무료 한도를 안정적으로 지킨다고 판단할 수 없다.

| 순서 | 요청 | HTTP | CPU(ms) | 서버 경과(ms) | PC 수신 완료(ms) | 사본(바이트) |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 인증 누락 | 401 | 0 | 0 | 158 | 0 |
| 2 | 인증 오류 | 401 | 0 | 0 | 153 | 0 |
| 3 | 감상용 첫 요청 | 200 | 51 | 893 | 1,260 | 494,094 |
| 4 | 감상용 반복 | 200 | 45 | 540 | 664 | 494,094 |
| 5 | 썸네일 첫 요청 | 200 | 31 | 269 | 345 | 7,250 |
| 6 | 썸네일 반복 | 200 | 31 | 155 | 229 | 7,250 |
| 7 | 다운로드용 첫 요청 | 200 | 136 | 1,452 | 1,607 | 2,871,168 |
| 8 | 다운로드용 반복 | 200 | 112 | 1,347 | 1,498 | 2,871,168 |

- **측정 방법** · 저장 로그 조회가 403으로 거부돼 시험 Worker의 [실시간 로그](https://developers.cloudflare.com/workers/observability/logs/real-time-logs/)에서 요청별 `cpuTime`, `wallTime`, `outcome`을 대조했다. 0ms 표시는 밀리초 미만의 작업을 포함할 수 있다. PC 시간은 요청 전부터 본문 수신 완료까지이며 독립 디코딩 시간은 제외했다.
- **기능** · 인증 거절 2건은 본문과 변환 호출 모두 0이었다. 정상 6건은 R과 같은 2,074,770바이트 합성 JPEG를 사용했다. 모두 Images 응답에 저작권 표식이 남았고, Worker가 EXIF를 제외한 뒤 사본 6개의 디코딩·해상도·메타데이터 검사가 통과했다. 전체 8건의 실행 결과는 `ok`, `exceededCpu`는 0건이었다. [Cloudflare는 CPU 한도를 넘는 관측값과 오류 없는 실행이 함께 나타날 수 있다고 설명한다](https://developers.cloudflare.com/workers/observability/metrics-and-analytics/). 종류별 표본 2건으로 성공률을 추정하지 않는다.
- **대조** · 당일 계정 Workers 요청 수가 13건에서 21건으로 증가했다. 삭제 후 이름별 분석에는 행이 없었다. 13시 01분 45초부터 13시 02분 10초까지의 계정 집계는 8건·오류 0건·최대 CPU 136,056µs·최대 경과 1,452,414µs로 실시간 기록과 부합했다. 요청별 판정은 실시간 기록을 사용했다.
- **정리** · 미리보기 URL이 꺼진 상태에서 시험했다. 종료 후 시험 주소와 실시간 로그 연결을 닫고, 생성 시 받은 ID로 해당 Worker와 임시 인증값을 제거했다. 관리 API의 설정 조회 404와 이름 조회 0건을 재확인했다. 구독 목록은 전후 모두 0건이었다. R 10회와 E 6회를 합친 변환 시도는 16회다. Images 사용량·청구 조회 권한이 없어 실제 집계와 금액은 미확인이다.

### CPU 원인 분리를 위한 로컬 점검

같은 번들을 Node.js에서 실행해 원본 검사와 사본 검사를 나눠 측정했다. 예열 3회 이후 11회 경과 시간의 중앙값이다. 입력 해시와 EXIF 대조는 2.06ms였다. 로컬에서 만든 저작권 포함 다운로드용 모의 WebP(2,743,406바이트)의 검사·복사는 23.27ms였고 이 중 사본 생성 전후 두 번의 문자열 변환과 표식 검색이 19.62ms였다. 실제 서버에서 단계별 CPU 비중은 확인하지 못했다.

### 최적화 전후 비교 · 로컬

원본이 한 번에 들어오면 받은 바이트를 재사용하고, 크기·해시·EXIF를 확인한 원본을 스트림으로 Images에 넘긴다. WebP 전체를 문자열로 변환하던 부분은 바이트에서 표식 후보를 찾고 정확히 대조하도록 바꿨다. 압축 영상은 한 번만 검사한다. 사본은 버릴 확장 헤더 자리에 12바이트짜리 새 헤더를 쓰고 검사한 뒤 영상 끝까지만 응답한다.

Windows에서 1절의 설치를 마친 뒤 실험 폴더의 PowerShell에서 다음 명령을 실행한다. 로그인이나 전송 없이 현재 코드의 시간을 측정한다.

```powershell
npm.cmd run bench:local
```

같은 PC에서 기준 코드 `16d6f71`과 최적화한 코드를 아래와 같이 비교했다. Node.js 24.16.0에서 종류별로 5회 예열 후 21회 경과 시간의 중앙값을 구했다. 입력은 2,074,770바이트 합성 JPEG 한 장이다. Images 대신 미리 만든 합성 저작권 포함 WebP를 돌려준다.

| 종류 | 모의 WebP 바이트 | 사본 검사·응답 생성 전 → 후 (ms) | 모의 Worker 전체 전 → 후 (ms) | 전체 시간 감소 |
| --- | ---: | ---: | ---: | ---: |
| 감상용 | 449,932 | 4.552 → 1.208 | 8.668 → 3.812 | 56.0% |
| 썸네일 | 7,208 | 0.266 → 0.197 | 4.398 → 2.535 | 42.4% |
| 다운로드용 | 2,743,406 | 21.685 → 3.034 | 27.480 → 5.479 | 80.1% |

`validationMedianMs`는 WebP 바이트를 받은 때부터 응답 생성까지다. `mockWorkerMedianMs`는 인증, 한 번에 들어온 원본의 읽기·해시·EXIF 검사, 모의 바인딩의 입력 소비, 사본 검사와 응답 생성을 포함한다. 네트워크, 실제 인코딩, 클라이언트 수신·디코딩은 제외한다. 실행 환경과 입력 스트림 분할에 따라 달라진다.

별도 대조에서 세 종류 모두 최적화 전후 사본 바이트가 같고 디코딩한 픽셀도 일치했다. 로컬 workerd에서도 각 종류별로 EXIF 포함 응답 차단, 정상 사본 일치, 영상에 표식을 숨긴 사본 차단을 확인했다. 실제 서버 측정 결과는 아래 2차 시험에 기록했다.

### 2차 · 최적화 후

**기능·정리 통과, 무료 CPU 기준 실패.** 2026-12-20 13시 52분 59초부터 13시 53분 04초까지(KST, 요청 시작 기준) `1510fd3`을 시험했다. 1차와 같은 합성 JPEG, 크기·품질 설정과 요청 순서를 사용했다. 아래 표의 CPU와 서버 경과 시간은 1차 표와 같은 정수 밀리초 실시간 로그 값이다.

| 순서 | 요청 | HTTP | CPU(ms) | 서버 경과(ms) | PC 수신 완료(ms) | 사본(바이트) |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 인증 누락 | 401 | 0 | 0 | 164 | 0 |
| 2 | 인증 오류 | 401 | 0 | 0 | 127 | 0 |
| 3 | 감상용 첫 요청 | 200 | 23 | 1,151 | 1,589 | 494,094 |
| 4 | 감상용 반복 | 200 | 22 | 403 | 542 | 494,094 |
| 5 | 썸네일 첫 요청 | 200 | 14 | 292 | 376 | 7,250 |
| 6 | 썸네일 반복 | 200 | 10 | 89 | 170 | 7,250 |
| 7 | 다운로드용 첫 요청 | 200 | 28 | 1,182 | 1,354 | 2,871,168 |
| 8 | 다운로드용 반복 | 200 | 21 | 940 | 1,120 | 2,871,168 |

**CPU 비교** · 정수 로그에서 10ms로 표시된 썸네일 반복도 실제로는 10.553ms였다. 두 시험 모두 계정 분석 API의 초별 CPU 최솟값과 최댓값(µs)을 실시간 로그와 대조했다. 초마다 1~2건이었고, 정수 밀리초와 건수가 일치했다. 아래 평균과 감소율은 인증 거절을 제외하고 반올림 전 값으로 계산했다.

| 종류 | 1차 CPU 두 건(ms) | 2차 CPU 두 건(ms) | 평균 전 → 후(ms) | 감소율 |
| --- | --- | --- | --- | ---: |
| 감상용 | 51.311 / 45.733 | 23.753 / 22.177 | 48.52 → 22.97 | 52.7% |
| 썸네일 | 31.465 / 31.303 | 14.799 / 10.553 | 31.38 → 12.68 | 59.6% |
| 다운로드용 | 136.056 / 112.319 | 28.737 / 21.240 | 124.19 → 24.99 | 79.9% |
| 변환 전체 | 6건 | 6건 | 68.03 → 20.21 | 70.3% |

- **판정** · 2차 변환 6건이 모두 [Workers Free 요청당 CPU 10ms](https://developers.cloudflare.com/workers/platform/limits/)를 넘었다. 8건 모두 실행 결과가 `ok`였고 CPU 초과로 종료된 요청은 없었다. 종류별 2건으로 장기 운영의 성공률이나 개별 최적화의 효과를 추정할 수 없다.
- **사본** · 인증 실패 2건은 본문 0바이트, 변환 0회였다. Images 응답 6건에는 합성 저작권 표식이 남았다. Worker가 EXIF를 제외한 사본 6건은 독립 디코딩·해상도·메타데이터 검사를 통과했다. 각 사본의 크기와 바이트 수가 1차와 일치했다.
- **계정 대조** · 당일 Workers 요청은 21건에서 29건으로 늘었다. 삭제 후 Worker 이름별 집계는 비어 있었다. 13시 52분 45초부터 13시 53분 20초까지 계정 집계는 8건·오류 0건이었고, 이 중 13시 53분 01초 이후 6건의 CPU는 10,553~28,737µs였다.
- **정리** · `memory-map-p73-e-3eef9945f9`의 미리보기는 꺼 두었다. 시험 주소와 실시간 로그를 닫고 생성 ID로 Worker와 임시 인증값을 삭제했다. 삭제 후 설정 조회 404, 같은 이름의 Worker 0건, 구독 목록 전후 0건을 확인했다. R 10회와 E 1·2차 각 6회로 누적 변환 시도는 22회다. Images 사용량·청구 조회는 403으로 거절돼 실제 청구량과 금액은 미확인이다.

### 2차 이후 원본 읽기 개선 · 로컬 검증

세 종류의 사본과 인증·해시·메타데이터 검사를 모두 유지했다. 길이가 명시된 요청은 Workers의 [`readAtLeast`](https://developers.cloudflare.com/workers/runtime-apis/streams/readablestreambyobreader/)로 버퍼에 직접 받는다. 선언한 길이보다 한 바이트 더 읽을 공간을 두어 실제 본문이 길면 즉시 차단한다. 길이를 모르거나 이 API가 없는 환경에서는 기존 방식으로 수신량을 센다.

Windows의 로컬 workerd에서 `1510fd3`과 변경 코드를 번갈아 실행했다. 원본 읽기부터 모의 Images가 입력 스트림을 다 읽는 시점까지의 경과 시간이다. 6회씩 예열했고 2,074,770바이트 합성 JPEG는 31회씩, 같은 픽셀의 20MB 경계 표본은 9회씩 측정했다.

| 입력 | 읽기 중앙값 전 → 후 | 입력 처리 전체 중앙값 전 → 후 |
| --- | ---: | ---: |
| 2,074,770바이트 | 9 → 2ms | 17 → 9ms |
| 20,000,000바이트 | 102 → 74ms | 167 → 137ms |

기본 JPEG의 변경 후 단계별 평균은 읽기 2.355ms, 해시 대조 6.903ms, EXIF 대조 0.065ms, 모의 전달 0.032ms였다. 실제 Images 변환, 출력 검사와 응답 전송은 제외했다. **서버 CPU는 재측정하지 않았다.** Node의 `bench:local`은 기존 읽기 경로를 사용한다. 변경된 Workers 경로의 기능은 `npm.cmd run verify:local`에서 검사한다.

추가 로컬 검사에서 길이를 한 바이트 크게 또는 작게 신고한 요청을 모두 400으로 거절했다. 실제 크기 20,000,001바이트를 20,000,000바이트로 신고하거나 길이를 생략한 경우 모두 413이었다. 모의 Images를 연결한 workerd에서는 인증 차단 2건과 정상 사본 6건을 확인했다. 정상 요청은 전달된 원본 바이트 수와 해시가 일치했고 사본의 픽셀과 메타데이터 검사도 통과했다.

별도 시험에서 같은 JPEG를 PC에서 폭 2,048px로 미리 줄여 품질 90으로 저장하니 750,788바이트가 됐다. 같은 회차의 입력 처리 중앙값은 원래 3,024px 표본 11ms, 축소 표본 4ms였다. 이 경우 원래 해상도의 다운로드 사본은 만들 수 없고 재인코딩에 따른 품질 차이도 생길 수 있다. 실험의 기본 입력과 출력 규격은 바꾸지 않았다.

### 시험 조건과 정리 절차

**배포 범위** · 사용자가 확인한 Workers Free 계정에 시험마다 전용 Worker 하나를 새로 만들었다. 1차는 `memory-map-p73-e-4f85a6b06c`, 2차는 `memory-map-p73-e-3eef9945f9`였다. 기존 Worker, 도메인과 계정 설정은 변경하지 않았다. 추가 시험에는 별도 승인이 필요하다. 무료 제공량을 확인할 때 Workers 요청 집계와 Images 고유 변환 집계를 구분한다. [Images 요금 기준](https://developers.cloudflare.com/images/pricing/)에 따라 같은 달에 같은 입력과 같은 옵션으로 반복한 요청의 횟수만으로 청구 건수를 계산할 수 없다.

[workers.dev 주소](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)는 인터넷에서 접속 가능하다. HTTPS로만 시험하고 미리보기 URL은 끈다. 처음부터 임시 인증값과 이번 합성 JPEG 한 장의 해시로 제한한다. 인증값은 Authorization 헤더로만 보내고, 비어 있거나 불일치하면 본문 처리 전에 거부한다. 이미지와 인증값, 요청 헤더 원문은 시험 결과에 저장하지 않는다. [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/)에는 IP 등 요청 정보가 일정 기간 남을 수 있다.

| 순서 | 시험 요청 | 예상 응답 | Images 호출 상한 |
| --- | --- | --- | --- |
| 1–2 | 본문 없이 감상용에 인증 누락·잘못된 인증 각 1회 | 각각 401, 빈 본문 | 0 |
| 3–4 | 감상용 첫 요청·반복 | 2,048 × 1,365 또는 1,366 | 2 |
| 5–6 | 썸네일 첫 요청·반복 | 480 × 320 | 2 |
| 7–8 | 다운로드용 첫 요청·반복 | 3,024 × 2,016 | 2 |

시험 클라이언트가 보내는 요청은 최대 8건으로 제한한다. 정상 요청은 R의 사본 검사와 동일하게 처리한다. 한 번에 하나씩 실행하고 인증 차단·해상도·메타데이터 검사 실패나 오류가 있으면 후속 요청을 중단한다. 자동 재시도하지 않는다. 첫 요청은 각 종류의 첫 관측이며 새 서버 인스턴스에서 실행됐다는 의미는 없다.

1. Cloudflare 대시보드에서 Workers & Pages를 열고 시험 Worker 이름을 확인한다. 요청별 기록에서 `$workers.cpuTimeMs`(CPU), `$workers.wallTimeMs`(대기 포함), `outcome`을 확인한다. 저장 로그에 접근할 수 없으면 시험 전 실시간 로그를 연결한다. PC에서는 요청 시작부터 응답 본문 수신 완료까지 별도로 측정한다. 서버 시간이 누락되면 미확인으로 둔다. 로그의 정수 밀리초는 내림값으로 0은 1ms 미만일 수 있다.
2. [Metrics](https://developers.cloudflare.com/workers/observability/metrics-and-analytics/)에서 CPU 한도 초과 건수와 기타 오류를 확인한다. 요청별 결과를 [Workers Free HTTP 요청당 CPU 10ms 기준](https://developers.cloudflare.com/workers/platform/limits/)과 비교한다. 인증 거절과 변환 성공 요청을 분리한다. 적은 표본이나 집계 백분위만으로 처리 여유를 확정하지 않는다.
3. 실패 시에도 시험 주소를 닫고 이번에 생성한 Worker와 임시 인증값만 제거한다. 대시보드에서 삭제와 사용량 반영을 확인한다. 삭제가 확인되지 않으면 미정리 상태로 남긴다. 추가 시험과 유료 전환은 이 범위에 포함되지 않는다.

**2026-12-20 로컬 사전 점검** · 배포 없는 번들 검사와 `--local` 환경에서 위 순서대로 8건을 확인했다. 인증 실패 2건은 401·본문 0바이트·변환 0회, 정상 6건은 200과 WebP 독립 검사 통과였다. 종료 후 두 포트가 반환됐다.
