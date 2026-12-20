import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { makePhoto } from './fixture.mjs';
import { hash, inspectCopy, inspectFixture } from './checks.mjs';
import { hiddenPhoto } from './hidden-photo.mjs';
import { checkPorts, origin, withWorker } from './wrangler.mjs';

async function verify() {
  const jpeg = await makePhoto();
  const { sha256 } = await inspectFixture(jpeg);
  const token = randomUUID();
  const calls = [];
  await withWorker(false, token, sha256, async mode => {
    assert.equal(mode, 'local');
    const groups = {
      family: new Map([['owner', 'editor'], ['member', 'admin']]),
      friends: new Map([['member', 'admin']]),
    };
    const currentRole = (user, group) => groups[group].get(user);

    async function transform(kind, body) {
      assert.equal(hash(body), sha256);
      calls.push(kind);
      const res = await fetch(origin + '/probe/' + kind, {
        method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(60000),
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'image/jpeg', 'X-Probe-Copy': 'vp8' },
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('x-probe-processor'), 'object');
      assert.equal(res.headers.get('x-probe-transforms'), '1');
      assert.equal(res.headers.get('cache-control'), 'private, no-store');
      assert.equal(res.headers.get('content-type'), 'image/webp');
      assert(!res.headers.has('access-control-allow-origin'));
      return Buffer.from(await res.arrayBuffer());
    }

    const options = { owner: 'owner', group: 'family', jpeg, currentRole, transform };
    assert.throws(() => hiddenPhoto({ ...options, group: 'friends' }), /upload denied/);
    // Damage just the selected response, after a real local conversion.
    let damage = 'thumb';
    const photo = hiddenPhoto({ ...options, async transform(kind, body) {
      const bytes = await transform(kind, body);
      if (kind !== damage) return bytes;
      damage = undefined;
      return bytes.subarray(0, 10);
    } });
    await assert.rejects(photo.prepare(), /copy rejected/);
    assert.equal(photo.publish('owner'), false);
    assert.equal(await photo.read('member', 'view'), undefined);
    assert((await photo.read('owner', 'original')).equals(jpeg));
    assert.deepEqual(await Promise.all([photo.prepare(), photo.prepare()]), [true, true]);
    assert(await photo.prepare());
    assert.deepEqual(calls, ['view', 'thumb', 'thumb']);
    console.log('통과 · 손상된 썸네일 차단, 원본 보존, 동시 재시도 시 실패한 사본만 한 번 재처리');

    for (const kind of ['thumb', 'view', 'download', 'original']) {
      assert.equal(await photo.read('member', kind), undefined);
    }
    groups.family.set('owner', 'viewer');
    assert.equal(photo.publish('owner'), false);
    groups.family.set('owner', 'editor');
    assert.equal(photo.publish('member'), false);
    assert(photo.publish('owner'));
    assert.equal(photo.publish('owner'), false);
    groups.family.set('member', 'viewer');
    const view = await photo.read('member', 'view');
    assert((await photo.read('member', 'download')).equals(view));
    assert.equal(await photo.read('member', 'original'), undefined);
    assert.equal(calls.length, 3);
    console.log('통과 · 초안 비공개, 공유 직전 권한 재확인, 열람자는 감상용만 다운로드');

    groups.family.set('member', 'editor');
    assert.equal(await photo.read('member', 'original'), undefined);
    damage = 'download';
    await assert.rejects(photo.read('member', 'download'), /copy rejected/);
    assert((await photo.read('member', 'view')).equals(view));
    const safe = await photo.read('member', 'download');
    await inspectCopy(safe, 3024, 2016);
    assert.equal(calls.length, 5);
    console.log('통과 · 고화질 사본 검사 실패 시 원본 대체 차단, 감상용 유지');
    const pending = photo.read('member', 'download');
    groups.family.delete('member');
    assert.equal(await pending, undefined);
    assert.equal(await photo.read('member', 'thumb'), undefined);
    assert.equal(await photo.read('member', 'download'), undefined);
    assert.equal(currentRole('member', 'friends'), 'admin');
    assert.equal(calls.length, 6);
    console.log('통과 · 위치 숨김 사본 요청 시 생성, 처리 중 권한 회수, 다른 모임 권한 분리');

    groups.family.set('member', 'admin');
    const late = photo.read('member', 'download');
    assert.equal(photo.trash('member'), false);
    assert(photo.trash('owner'));
    assert.equal(await late, undefined);
    assert.equal(await photo.read('owner', 'original'), undefined);
    assert.equal(await photo.prepare(), false);
    assert.equal(photo.publish('owner'), false);
    assert.deepEqual(calls, ['view', 'thumb', 'thumb', 'download', 'download', 'download', 'download']);
    assert.equal(hash(jpeg), sha256);
    console.log('통과 · 삭제 중 도착한 사본 차단, 재처리와 재공유 차단');
  }, { localObject: true });
  await checkPorts();
  console.log('비공개 사진 흐름 통과 · 로컬 변환 ' + calls.length + '회, 포트 반환 완료');
}

verify().catch(() => {
  console.error('비공개 사진 흐름 검사 실패 · 위에서 마지막으로 통과한 항목과 로컬 실행 환경을 확인하세요.');
  process.exitCode = 1;
});
