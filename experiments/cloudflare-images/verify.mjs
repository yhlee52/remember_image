import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { makePhoto } from './fixture.mjs';
import { bundle, checkPorts, origin, withWorker } from './wrangler.mjs';
import {
  checkGuards, checkInputs, checkLimit, checkOrientation, hash, inspectCopy, inspectFixture, localSamples,
} from './checks.mjs';

async function confirmImages() {
  console.log('R · Worker는 PC에서 실행합니다. 가상 GPS와 촬영일이 있는 동일한 합성 JPEG 한 장을');
  console.log('Cloudflare Images로 감상용·썸네일·다운로드용 각 1회, 최대 3회 전송합니다.');
  console.log('무료 제공량이 차감되거나 계정 요금이 발생할 수 있습니다. 자동 재시도는 없습니다.');
  if (!process.stdin.isTTY || !process.stdout.isTTY || process.env.CI) return false;
  const input = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await input.question('계정과 무료 잔여량을 확인하고 전송에 동의하면 IMAGES 입력 > ') === 'IMAGES';
  } finally {
    input.close();
  }
}

async function verify(remote) {
  const token = randomBytes(32).toString('hex');
  const report = {
    phase: remote ? 'R' : 'L', time: new Date().toISOString(), node: process.version,
    binding: '미확인', attempts: 0, reportedTransforms: 0, copies: {},
    billing: remote ? '미확인 · 대시보드 집계 후 확인' : '해당 없음',
  };
  let step;
  function start(label) {
    step = label;
    console.log(label);
  }
  async function request(kind, body, status = 200, { auth = token, type = 'image/jpeg', method = 'POST' } = {}) {
    const headers = { 'Content-Type': type };
    if (auth) headers.Authorization = 'Bearer ' + auth;
    if (status === 200) {
      if (remote) assert(report.attempts < 3);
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
    }
    assert.equal(res.status, status);
    assert.equal(calls, status === 200 ? '1' : '0');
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
    start('03 · 합성 원본 검사');
    const jpeg = await makePhoto();
    report.fixture = await inspectFixture(jpeg);
    const samples = remote ? {} : await localSamples(jpeg);
    const hashes = [report.fixture.sha256, ...Object.values(samples).map(hash)].join(',');
    start('서버 시작 · 포트 18733/19733 및 IMAGES 연결 확인');
    await withWorker(remote, token, hashes, async mode => {
      report.binding = 'env.IMAGES Images ' + mode;
      console.log(report.binding);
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
  const name = remote ? 'images-' + Date.now() : 'local';
  await writeFile('results/' + name + '.json', JSON.stringify(report, null, 2) + '\n');
}

async function main() {
  const mode = process.argv[2];
  if (process.argv.length !== 3 || !['local', 'images'].includes(mode)) {
    throw new Error('unsupported arguments');
  }
  if (mode === 'images' && !await confirmImages()) {
    console.log('R 미실행 · 전송 없음');
    process.exitCode = 1;
    return;
  }
  await verify(mode === 'images');
}

main().catch(() => {
  console.error('검사 실행 또는 결과 기록 실패 · 실행 명령과 폴더 쓰기 권한을 확인하세요.');
  process.exitCode = 1;
});
