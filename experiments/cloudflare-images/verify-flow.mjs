import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { makePhoto } from './fixture.mjs';
import { hash, inspectCopy, inspectFixture } from './checks.mjs';
import { openPhotos } from './hidden-photo.mjs';
import { checkPorts, localCopy, withWorker } from './wrangler.mjs';

async function verify() {
  const jpeg = await makePhoto();
  const { sha256 } = await inspectFixture(jpeg);
  const token = randomUUID();
  const calls = [];
  await withWorker(false, token, sha256, async mode => {
    assert.equal(mode, 'local');
    let damage = 'thumb';
    const store = openPhotos(':memory:', async (kind, body) => {
      assert.equal(hash(body), sha256);
      calls.push(kind);
      const bytes = await localCopy(token, kind, body);
      if (kind !== damage) return bytes;
      damage = undefined;
      return bytes.subarray(0, 10);
    });
    try {
      store.setRole('owner', 'family', 'editor');
      store.setRole('member', 'family', 'admin');
      store.setRole('member', 'friends', 'admin');
      const options = { owner: 'owner', team: 'family', request: 'first', size: jpeg.length, digest: sha256 };
      assert.throws(() => store.begin({ ...options, team: 'friends' }), /upload denied/);
      const photo = store.photo(store.begin(options));
      photo.append('owner', 0, jpeg);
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
      store.setRole('owner', 'family', 'viewer');
      assert.equal(photo.publish('owner'), false);
      store.setRole('owner', 'family', 'editor');
      assert.equal(photo.publish('member'), false);
      assert(photo.publish('owner'));
      assert.equal(photo.publish('owner'), false);
      store.setRole('member', 'family', 'viewer');
      const view = await photo.read('member', 'view');
      assert((await photo.read('member', 'download')).equals(view));
      assert.equal(await photo.read('member', 'original'), undefined);
      assert.equal(calls.length, 3);
      console.log('통과 · 초안 비공개, 공유 직전 권한 재확인, 열람자는 감상용만 다운로드');

      store.setRole('member', 'family', 'editor');
      assert.equal(await photo.read('member', 'original'), undefined);
      damage = 'download';
      await assert.rejects(photo.read('member', 'download'), /copy rejected/);
      assert((await photo.read('member', 'view')).equals(view));
      const safe = await photo.read('member', 'download');
      await inspectCopy(safe, 3024, 2016);
      assert.equal(calls.length, 5);
      console.log('통과 · 고화질 사본 검사 실패 시 원본 대체 차단, 감상용 유지');
      const pending = photo.read('member', 'download');
      store.setRole('member', 'family', null);
      assert.equal(await pending, undefined);
      assert.equal(await photo.read('member', 'thumb'), undefined);
      assert.equal(await photo.read('member', 'download'), undefined);
      assert(store.begin({ ...options, owner: 'member', team: 'friends' }));
      assert.equal(calls.length, 6);
      console.log('통과 · 위치 숨김 사본 요청 시 생성, 처리 중 권한 회수, 다른 모임 권한 분리');

      store.setRole('member', 'family', 'admin');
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
    } finally {
      store.close();
    }
  }, { localObject: true });
  await checkPorts();
  console.log('비공개 사진 흐름 통과 · 로컬 변환 ' + calls.length + '회, 포트 반환 완료');
}

verify().catch(() => {
  console.error('비공개 사진 흐름 검사 실패 · 위에서 마지막으로 통과한 항목과 로컬 실행 환경을 확인하세요.');
  process.exitCode = 1;
});
