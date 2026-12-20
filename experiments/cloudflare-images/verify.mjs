import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { makePhoto } from './fixture.mjs';
import { bundle, checkPorts, origin, withWorker } from './wrangler.mjs';
import {
  checkGuards, checkInputs, checkLimit, checkOrientation, hash, inspectCopy, inspectFixture, localSamples,
} from './checks.mjs';

async function confirmImages(mode) {
  console.log('Wrangler가 Cloudflare 원격 연결을 시작합니다. 계정에 workers.dev 하위 도메인이');
  console.log('없으면 Wrangler가 자동 등록을 시도할 수 있습니다. 공개 배포는 하지 않습니다.');
  if (mode === 'connect') {
    console.log('R 연결 진단만 실행합니다. 사진 생성·전송 및 변환 요청은 0회입니다.');
  } else {
    console.log('가상 GPS와 촬영일이 있는 동일한 합성 JPEG 한 장을 Cloudflare Images로');
    console.log(mode === 'view' ? '감상용 진단에만 최대 1회 전송합니다.' :
      '감상용·썸네일·다운로드용 각 1회, 최대 3회 전송합니다.');
    if (mode === 'copies') console.log('Images 응답과 EXIF를 제외한 Worker 사본을 구분해 검사합니다.');
    console.log('무료 제공량이 차감되거나 계정 요금이 발생할 수 있습니다. 자동 재시도는 없습니다.');
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY || process.env.CI) return false;
  const input = createInterface({ input: process.stdin, output: process.stdout });
  try {
    if (mode === 'connect') return await input.question('원격 연결 진단에 동의하면 CONNECT 입력 > ') === 'CONNECT';
    if (mode === 'view') return await input.question('감상용 한 건 전송에 동의하면 VIEW 입력 > ') === 'VIEW';
    if (mode === 'copies') return await input.question('별도 사본 검사와 전송에 동의하면 COPIES 입력 > ') === 'COPIES';
    return await input.question('계정과 무료 잔여량을 확인하고 전송에 동의하면 IMAGES 입력 > ') === 'IMAGES';
  } finally {
    input.close();
  }
}

function webpDiagnostic(headers) {
  const field = key => headers.get('x-probe-webp-' + key) ?? '';
  const issue = field('issue');
  const details = {
    chunks: field('chunks').split(',').filter(name => ['VP8', 'VP8L', 'VP8X', 'ICCP', 'ALPH',
      'ANIM', 'ANMF', 'EXIF', 'XMP', 'IPTC', 'C2PA', 'JUMB', 'other'].includes(name)),
    signals: field('signals').split(',').filter(name => ['exif-read', 'exif-unreadable', 'gps-match',
      'artist', 'copyright', 'date', 'metadata-signature'].includes(name)),
  };
  if (['signature', 'riff-size', 'chunk-size', 'chunk-count', 'padding', 'metadata',
    'layout', 'marker', 'frame', 'dimensions'].includes(issue)) details.issue = issue;
  if (/^\d{1,9}$/.test(field('bytes'))) details.bytes = Number(field('bytes'));
  if (/^\d{1,5}x\d{1,5}$/.test(field('frame'))) details.frame = field('frame');
  return details;
}

async function verify(mode) {
  const remote = mode !== 'local';
  const checkOnly = mode === 'connect';
  const viewOnly = mode === 'view';
  const testCopies = mode === 'copies';
  const token = randomBytes(32).toString('hex');
  const report = {
    phase: { local: 'L', connect: 'R 연결 진단', view: 'R 감상용 진단', images: 'R', copies: 'R 별도 사본 검사' }[mode],
    time: new Date().toISOString(), node: process.version,
    binding: '미확인', attempts: 0, reportedTransforms: 0, copies: {},
    billing: remote ? '미확인 · 대시보드 집계 후 확인' : '해당 없음',
  };
  if (testCopies) report.bindingOutputs = {};
  let step;
  function start(label) {
    step = label;
    console.log(label);
  }
  async function request(kind, body, status = 200, { auth = token, type = 'image/jpeg', method = 'POST' } = {}) {
    const headers = { 'Content-Type': type };
    if (auth) headers.Authorization = 'Bearer ' + auth;
    if (status === 200) {
      if (remote) assert(report.attempts < (viewOnly ? 1 : 3));
      if (testCopies) headers['X-Probe-Copy'] = 'vp8';
      report.attempts++;
    }
    const res = await fetch(origin + '/probe/' + kind, {
      method, headers, body, duplex: 'half', redirect: 'error', signal: AbortSignal.timeout(60_000),
    });
    const calls = res.headers.get('x-probe-transforms');
    if (calls === '1') report.reportedTransforms++;
    if (res.status !== status) {
      report.unexpectedStatus = res.status;
      const block = res.headers.get('x-probe-block');
      if (['format', 'unsafe-webp', 'quota', 'transform'].includes(block)) report.block = block;
      if (block === 'unsafe-webp') report.webp = webpDiagnostic(res.headers);
      if (testCopies && block === 'unsafe-webp') report.bindingOutputs[kind] = { status: '실패', ...report.webp };
      const stage = res.headers.get('x-probe-stage');
      const category = res.headers.get('x-probe-category');
      const code = res.headers.get('x-probe-images-code');
      const upstream = res.headers.get('x-probe-upstream');
      if (['input', 'transform', 'output', 'response', 'read', 'validate'].includes(stage)) report.stage = stage;
      if (['activation', 'access', 'limit', 'image', 'options', 'timeout', 'network',
        'stream', 'binding', 'type', 'unknown'].includes(category)) report.category = category;
      if (/^9\d{3}$/.test(code)) report.imagesCode = Number(code);
      if (/^[45]\d{2}$/.test(upstream)) report.upstreamStatus = Number(upstream);
    }
    assert.equal(res.status, status);
    assert.equal(calls, status === 200 ? '1' : '0');
    if (testCopies && status === 200) {
      const source = res.headers.get('x-probe-copy');
      assert(source === 'vp8' || source === 'direct');
      if (source === 'vp8') {
        const diagnostic = webpDiagnostic(res.headers);
        assert.equal(diagnostic.issue, 'metadata');
        report.bindingOutputs[kind] = { status: '실패', ...diagnostic };
      }
    }
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert(!res.headers.has('access-control-allow-origin'));
    const bytes = Buffer.from(await res.arrayBuffer());
    if (status === 200) assert.equal(res.headers.get('content-type'), 'image/webp');
    else assert.equal(bytes.length, 0);
    return bytes;
  }

  try {
    if (!remote) {
      start('01 · Wrangler 번들 검사 (--dry-run)');
      await bundle();
    }
    let jpeg, samples, hashes = 'none';
    if (!checkOnly) {
      start('03 · 합성 원본 검사');
      jpeg = await makePhoto();
      report.fixture = await inspectFixture(jpeg);
      samples = remote ? {} : await localSamples(jpeg);
      hashes = [report.fixture.sha256, ...Object.values(samples).map(hash)].join(',');
    }
    start('서버 시작 · 포트 18733/19733 및 IMAGES 연결 확인');
    await withWorker(remote, token, hashes, async bindingMode => {
      report.binding = 'env.IMAGES Images ' + bindingMode;
      console.log(report.binding);
      if (checkOnly) return;
      start('02 · 인증 누락 및 오류');
      // Empty bodies in R keep even a faulty auth guard from submitting an image.
      const body = remote ? undefined : jpeg;
      await request('view', body, 401, { auth: null });
      await request('thumb', body, 401, { auth: 'wrong' });
      report.auth = { missing: 401, invalid: 401, transforms: 0 };

      let thumb;
      for (const [kind, w, h] of [['view', 2048, 1365], ['thumb', 480, 320], ['download', 3024, 2016]]) {
        start('03 · ' + kind);
        const bytes = await request(kind, jpeg);
        report.copies[kind] = (await inspectCopy(bytes, w, h)).result;
        if (testCopies) {
          report.copies[kind].source = report.bindingOutputs[kind] ? 'vp8' : 'direct';
          report.bindingOutputs[kind] ??= { status: '통과', bytes: bytes.length };
        }
        if (viewOnly) return;
        if (kind === 'thumb') thumb = bytes;
      }
      if (remote) return;

      start('04 · 20,000,000바이트 경계 및 스트림');
      report.limit = await checkLimit(jpeg, samples.atLimit, request);
      start('05 · 위장·손상 입력 및 경로 제한');
      await checkInputs(jpeg, request);
      start('05 · 인증·크기 조기 차단, 변환 실패 및 유출 모의 검사');
      report.guards = await checkGuards(jpeg, thumb, token);
      start('06 · 축소 제한 및 회전 방향');
      report.orientation = await checkOrientation(samples, request);
    });
    start('서버 종료 및 포트 반환');
    await checkPorts();
    report.status = '통과';
  } catch (error) {
    report.status = '실패';
    report.failedStep = step;
    if (error.diagnostic) Object.assign(report, error.diagnostic);
    if (error.message === 'startup timeout') report.reason = 'Wrangler 시작 시간 60초 초과';
    if (error.message === 'wrong port') report.reason = 'Wrangler가 다른 주소 또는 포트에서 시작됨';
    if (['EACCES', 'EPERM'].includes(error.code)) report.reason = '로컬 접근 권한 오류';
    if (error.code === 'EADDRINUSE') report.reason = '포트 사용 중';
    if (error.message === 'binding unconfirmed') {
      report.status = '미확인';
      report.reason = 'IMAGES 시작 정보 불일치';
    }
    if (error.message === 'unexpected env file') report.reason = '실험 폴더 내 .dev.vars 또는 .env 확인';
    process.exitCode = 1;
  }
  console.log(JSON.stringify(report, null, 2));
  await mkdir('results', { recursive: true });
  const name = remote ? mode + '-' + Date.now() : 'local';
  await writeFile('results/' + name + '.json', JSON.stringify(report, null, 2) + '\n');
}

async function main() {
  const mode = process.argv[2];
  if (process.argv.length !== 3 || !['local', 'images', 'connect', 'view', 'copies'].includes(mode)) {
    throw new Error('unsupported arguments');
  }
  if (mode !== 'local' && !await confirmImages(mode)) {
    console.log('R 미실행 · 전송 없음');
    process.exitCode = 1;
    return;
  }
  await verify(mode);
}

main().catch(() => {
  console.error('검사 실행 또는 결과 기록 실패 · 실행 명령과 폴더 쓰기 권한을 확인하세요.');
  process.exitCode = 1;
});
