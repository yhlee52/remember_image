import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rmdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { hash, inspectCopy, inspectFixture } from './checks.mjs';
import { makePhoto } from './fixture.mjs';
import { openPhotos } from './hidden-photo.mjs';
import { checkPorts, localCopy, withWorker } from './wrangler.mjs';

const owner = 'owner';
const team = 'family';
const split = 1_000_000;
const database = dir => join(dir, 'photo.sqlite');
let step = '합성 표본 준비';

// The child waits with its SQLite handle open. Only this test's parent can
// receive the checkpoint and terminate the child. No image or key in logs.
async function checkpoint(stage, id) {
  process.send({ stage, id });
  await once(process, 'disconnect');
  throw new Error('parent disconnected');
}

async function interruptedUpload({ dir, stage, token, upload }) {
  assert(/^\.probe-restart-[A-Za-z0-9]{6}$/.test(dir));
  const jpeg = await makePhoto();
  assert.equal(hash(jpeg), upload.digest);
  const store = openPhotos(database(dir), async (kind, body) => {
    if (kind === 'thumb') return checkpoint('thumb', id);
    assert.equal(kind, 'view');
    return localCopy(token, kind, body);
  });
  if (stage === 'partial') {
    store.setRole(owner, team, 'editor');
    store.setRole('member', team, 'viewer');
  }
  const id = store.begin(upload);
  const photo = store.photo(id);
  const prefix = jpeg.subarray(0, split);
  if (stage === 'partial') {
    assert.equal(photo.append(owner, 0, prefix), split);
    return checkpoint(stage, id);
  }
  assert.equal(stage, 'thumb');
  assert.equal(store.usage().used, split);
  assert.equal(store.usage().reserved, jpeg.length - split + 510_000);
  assert.deepEqual(photo.status(owner), { state: 'receiving', received: split, hasView: false, hasThumb: false });
  assert.equal(await photo.read(owner, 'original'), undefined);
  assert(!photo.publish(owner));
  assert.deepEqual(store.pending(), []);
  assert.throws(() => photo.append('member', 0, prefix), /upload denied/);
  assert.equal(photo.append(owner, 0, prefix), split);
  assert.throws(() => photo.append(owner, 0, jpeg.subarray(1, split)), /offset conflict/);
  assert.throws(() => photo.append(owner, split + 1, jpeg.subarray(split + 1)), /offset conflict/);
  const tail = jpeg.subarray(split);
  const damaged = Buffer.from(tail);
  damaged[0] ^= 1;
  assert.throws(() => photo.append(owner, split, damaged), /original mismatch/);
  assert.equal(photo.status(owner).received, split);
  assert.equal(photo.append(owner, split, tail), jpeg.length);
  await photo.prepare();
}

function interrupt(input) {
  return new Promise((resolve, reject) => {
    const child = fork(new URL(import.meta.url), [], { silent: true, windowsHide: true });
    let stopped;
    const timeout = setTimeout(() => child.kill('SIGKILL'), 90000);
    child.once('error', reject);
    child.once('message', ({ stage, id }) => {
      if (stage === input.stage && child.kill('SIGKILL')) stopped = id;
    });
    child.once('close', (code, signal) => {
      clearTimeout(timeout);
      if (stopped && (signal === 'SIGKILL' || code === 1)) resolve(stopped);
      else reject(new Error('missing checkpoint'));
    });
    child.send(input);
  });
}

async function verify(dir) {
  const jpeg = await makePhoto();
  const { sha256: digest } = await inspectFixture(jpeg);
  const upload = { owner, team, request: 'first', size: jpeg.length, digest };
  step = '부분 전송 후 강제 종료';
  const id = await interrupt({ stage: 'partial', dir, upload });
  const token = randomUUID();
  step = '로컬 Worker 시작 및 이어받기';
  await withWorker(false, token, digest, async mode => {
    assert.equal(mode, 'local');
    assert.equal(await interrupt({ stage: 'thumb', dir, upload, token }), id);
    console.log('통과 · 1,000,000바이트 보존, 중복 구간·누락·손상 검사 후 나머지 전송');

    step = '두 번째 종료 후 미완료 사본 복구';
    const calls = [];
    const store = openPhotos(database(dir), async (kind, body) => {
      calls.push(kind);
      return localCopy(token, kind, body);
    });
    try {
      const unfinished = store.pending();
      assert.deepEqual(unfinished, [id]);
      const photo = store.photo(unfinished[0]);
      assert.deepEqual(photo.status(owner), { state: 'draft', received: jpeg.length, hasView: true, hasThumb: false });
      assert(!photo.publish(owner));
      assert((await photo.read(owner, 'original')).equals(jpeg));
      const view = await photo.read(owner, 'view');
      await inspectCopy(view, 2048, 1365);
      assert.equal(store.usage().used, jpeg.length + view.length);
      assert.equal(store.usage().reserved, 10_000);
      assert.equal(await photo.read('member', 'view'), undefined);
      assert(await photo.prepare());
      assert.deepEqual(calls, ['thumb']);
      assert.deepEqual(store.pending(), []);
      assert.equal(store.usage().reserved, 0);
      assert((await photo.read(owner, 'view')).equals(view));
      assert.equal(await photo.read('member', 'thumb'), undefined);
      assert(photo.publish(owner));
      console.log('통과 · 재시작 후 원본·감상용 일치, 썸네일만 복구, 직접 공유 전까지 비공개');
    } finally {
      store.close();
    }

    step = '재등록·권한 변경·삭제 검증';
    let newId;
    const reopened = openPhotos(database(dir), (kind, body) => localCopy(token, kind, body));
    const other = openPhotos(database(dir), () => assert.fail());
    try {
      const photo = reopened.photo(id);
      assert.equal(other.begin(upload), id);
      assert.equal(photo.append(owner, 0, jpeg), jpeg.length);
      assert.throws(() => other.begin({ ...upload, digest: hash(jpeg.subarray(1)) }), /request conflict/);
      assert.throws(() => other.begin({ ...upload, size: 20_000_001 }), /invalid upload/);
      assert(!photo.publish(owner));
      await inspectCopy(await photo.read('member', 'thumb'), 480, 320);
      // Simulate a wrong stored blob. A previous successful check must not
      // allow an original with GPS to leave through the thumbnail path.
      const fault = new DatabaseSync(database(dir));
      try {
        fault.prepare('UPDATE photos SET thumb=original WHERE id=?').run(id);
      } finally {
        fault.close();
      }
      await assert.rejects(photo.read('member', 'thumb'), /copy rejected/);
      await inspectCopy(await photo.read('member', 'view'), 2048, 1365);
      console.log('통과 · 저장 중 잘못 바뀐 썸네일 차단, 정상 감상용 유지');
      const second = { ...upload, request: 'selected-again' };
      newId = reopened.begin(second);
      assert.notEqual(newId, id);
      const draft = reopened.photo(newId);
      draft.append(owner, 0, jpeg);
      console.log('통과 · 재시도 시 기존 등록·공유 유지, 같은 파일의 새 선택은 별도 초안');

      const revoked = draft.prepare();
      other.setRole(owner, team, null);
      other.setRole(owner, team, 'editor');
      assert.equal(await revoked, false);
      assert(!draft.status(owner).hasView);
      const pending = draft.prepare();
      assert(other.photo(newId).trash(owner));
      assert.equal(await pending, false);
      assert(photo.trash(owner));
    } finally {
      other.close();
      reopened.close();
    }

    step = '삭제 후 재시작';
    const last = openPhotos(database(dir), () => assert.fail());
    try {
      assert.deepEqual(last.pending(), []);
      assert.equal(last.usage().used, 2 * jpeg.length);
      assert.equal(last.usage().reserved, 0);
      assert.throws(() => last.begin(upload), /request conflict/);
      for (const key of [id, newId]) {
        const deleted = last.photo(key);
        assert.deepEqual(deleted.status(owner), { state: 'trash', received: jpeg.length, hasView: false, hasThumb: false });
        assert.equal(await deleted.prepare(), false);
        assert.equal(await deleted.read('member', 'view'), undefined);
        assert.equal(deleted.publish(owner), false);
      }
      console.log('통과 · 권한 회수·재부여와 처리 중 삭제 후 낡은 결과 차단, 재시작 후 재공유 불가');
    } finally {
      last.close();
    }
  }, { localObject: true });
  await checkPorts();
}

async function run() {
  if (process.send) return interruptedUpload((await once(process, 'message'))[0]);
  const dir = await mkdtemp('.probe-restart-');
  try {
    await verify(dir);
  } finally {
    // Delete only the files from the unique directory created by this run.
    for (const suffix of ['', '-journal', '-wal', '-shm']) {
      await unlink(database(dir) + suffix).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
    await rmdir(dir);
  }
  console.log('재시작 검사 통과 · 강제 종료 2회, 임시 DB 정리 및 포트 반환 완료');
}

run().catch(() => {
  console.error('재시작 검사 실패 · ' + step);
  process.exitCode = 1;
});
