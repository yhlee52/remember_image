// Local only. All large usage values are integers. No Worker, server or cloud client.
import assert from 'node:assert/strict';
import { mkdtemp, rmdir, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import sharp from 'sharp';
import { hash } from './checks.mjs';
import { openPhotos } from './hidden-photo.mjs';

const capacity = 8_000_000_000;
const team = 'family';
const owner = 'alice';
const other = 'bob';

function sample(i) {
  return sharp({ create: { width: 3024, height: 2016, channels: 3,
    background: { r: i * 7, g: 100, b: 190 } } }).jpeg().toBuffer();
}

function copy(kind, jpeg) {
  assert(['view', 'thumb'].includes(kind));
  return sharp(jpeg).resize(kind === 'view' ? 2048 : 480).webp({ quality: 82 }).toBuffer();
}

function request(jpeg, name = 'one') {
  return { owner, team, request: name, size: jpeg.length, digest: hash(jpeg) };
}

function localStore(options, transform = copy) {
  const store = openPhotos(':memory:', transform, options);
  store.setRole(owner, team, 'editor');
  store.setRole(other, team, 'viewer');
  return store;
}

function boundaries(input, cost) {
  for (const [edge, previous, level] of [
    [5_600_000_000, 0, 70], [6_800_000_000, 70, 85],
    [7_600_000_000, 85, 95], [8_000_000_000, 95, 95],
  ]) {
    for (const delta of [-1, 0, 1]) {
      const baseline = edge + delta - cost;
      const db = localStore({ baseline });
      try {
        const before = db.usage();
        assert.equal(before.used, baseline);
        assert.equal(before.warning, previous);
        if (edge + delta > capacity) {
          assert.throws(() => db.begin(input), /storage full/);
          assert.deepEqual(db.usage(), before);
        } else {
          const id = db.begin(input);
          assert.equal(db.begin(input), id);
          assert.deepEqual(db.usage(), { capacity, used: baseline, reserved: cost, total: edge + delta,
            available: capacity - edge - delta, warning: delta < 0 ? previous : level });
        }
      } finally {
        db.close();
      }
    }
  }
  console.log('통과 · 70%, 85%, 95%, 8GB 경계 각각 -1, 0, +1바이트 총 12건');
}

// Both writers use independent connections to the same small SQLite file.
// Wait until both have opened it before competing for the final reservation.
function compete({ path, input, gate }) {
  const store = openPhotos(path, copy);
  try {
    const ready = new Int32Array(gate);
    if (Atomics.add(ready, 0, 1) === 0) {
      assert.notEqual(Atomics.wait(ready, 0, 1, 15000), 'timed-out');
    } else Atomics.notify(ready, 0);
    try {
      parentPort.postMessage({ id: store.begin(input) });
    } catch (error) {
      assert.match(error.message, /storage full/);
      parentPort.postMessage({ full: true });
    }
  } finally {
    store.close();
  }
}

function writer(data) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: data });
    let result;
    worker.once('message', value => { result = value; });
    worker.once('error', reject);
    worker.once('exit', code => code === 0 && result ? resolve(result) : reject(new Error('writer failed')));
  });
}

async function race(input, cost) {
  const dir = await mkdtemp('.probe-space-');
  const path = join(dir, 'space.sqlite');
  const gate = new SharedArrayBuffer(4);
  const baseline = capacity - cost;
  try {
    const db = openPhotos(path, copy, { baseline });
    try {
      for (const user of [owner, other]) db.setRole(user, team, 'editor');
      const inputs = [input, { ...input, owner: other }];
      const done = await Promise.allSettled(inputs.map(input => writer({ path, input, gate })));
      const results = done.map(item => {
        if (item.status === 'rejected') throw item.reason;
        return item.value;
      });
      assert.equal(results.filter(item => item.id).length, 1);
      assert.equal(results.filter(item => item.full).length, 1);
      const winner = results.findIndex(item => item.id);
      assert.equal(db.begin(inputs[winner]), results[winner].id);
      assert.deepEqual(db.usage(), { capacity, used: baseline, reserved: cost, total: capacity,
        available: 0, warning: 95 });
      assert(db.photo(results[winner].id).trash(inputs[winner].owner));
      assert.equal(db.usage().available, cost);
      assert(db.begin(inputs[1 - winner]));
      assert.equal(db.usage().total, capacity);
    } finally {
      db.close();
    }
    const bytes = (await stat(path)).size;
    assert(bytes < 1_000_000);
    console.log('통과 · 두 사용자 동시 예약 1건 허용, 1건 차단 · 실제 임시 DB', bytes, '바이트');
  } finally {
    await unlink(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await rmdir(dir);
  }
}

async function settle(jpeg, cost) {
  const input = request(jpeg);
  const baseline = capacity - cost;
  const db = localStore({ baseline });
  try {
    const photo = db.photo(db.begin(input));
    const split = 1234;
    photo.append(owner, 0, jpeg.subarray(0, split));
    assert.equal(db.usage().used, baseline + split);
    assert.equal(db.usage().reserved, cost - split);
    assert.equal(db.usage().total, capacity);
    photo.append(owner, split, jpeg.subarray(split));
    assert.equal(db.usage().reserved, 510_000);
    assert(await photo.prepare());
    const view = await photo.read(owner, 'view');
    const thumb = await photo.read(owner, 'thumb');
    const total = baseline + input.size + view.length + thumb.length;
    assert(total < capacity);
    assert.deepEqual(db.usage(), { capacity, used: total, reserved: 0, total,
      available: capacity - total, warning: 95 });
    assert(photo.publish(owner));
    assert.equal(db.usage().used, total);

    db.setLimit(capacity * 2);
    assert.equal(db.usage().warning, 0);
    db.setLimit(total - 1);
    assert.equal(db.usage().warning, 95);
    assert.equal(db.usage().available, 0);
    assert.throws(() => db.begin(request(jpeg, 'over')), /storage full/);
    assert((await photo.read(other, 'view')).equals(view));
    assert((await photo.read(other, 'download')).equals(view));
    assert((await photo.read(owner, 'original')).equals(jpeg));
    assert(photo.trash(owner));
    assert.equal(db.usage().used, baseline + input.size);
    assert.equal(db.usage().reserved, 0);
    console.log('통과 · 부분 수신·초안·공유·휴지통 정산, 한도 변경 시 경고 재계산과 기존 파일 보호');
  } finally {
    db.close();
  }

  // Give the thumbnail one byte too little. An exact retry after a one-byte
  // increase must reuse the original and the already committed view.
  const viewBudget = (await copy('view', jpeg)).length;
  const thumbBudget = (await copy('thumb', jpeg)).length - 1;
  const calls = [];
  const tight = localStore({
    baseline: capacity - input.size - viewBudget - thumbBudget, viewBudget, thumbBudget,
  }, (kind, body) => {
    calls.push(kind);
    return copy(kind, body);
  });
  try {
    const photo = tight.photo(tight.begin(input));
    photo.append(owner, 0, jpeg);
    await assert.rejects(photo.prepare(), /storage full/);
    assert(!photo.publish(owner));
    assert.deepEqual(photo.status(owner), { state: 'draft', received: input.size, hasView: true, hasThumb: false });
    assert((await photo.read(owner, 'original')).equals(jpeg));
    assert.equal(tight.usage().reserved, thumbBudget);
    assert.equal(tight.usage().total, capacity);
    tight.setLimit(capacity + 1);
    assert(await photo.prepare());
    assert.deepEqual(calls, ['view', 'thumb', 'thumb']);
    assert.equal(tight.usage().reserved, 0);
    assert.equal(tight.usage().used, capacity + 1);
    console.log('통과 · 사본 저장 공간 1바이트 부족 시 비공개 유지, 여유 확보 후 썸네일만 재처리');
  } finally {
    tight.close();
  }
}

async function batch() {
  const failed = new Set([4, 17, 29]);
  const jobs = [];
  let copyBytes = 0;
  let transforms = 0;
  const store = localStore({}, async (kind, body) => {
    const data = await copy(kind, body);
    copyBytes += data.length;
    transforms++;
    return data;
  });
  try {
    let uploaded = 0;
    for (let i = 1; i <= 30; i++) {
      const jpeg = await sample(i);
      const input = request(jpeg, 'item-' + i);
      const id = store.begin(input);
      const photo = store.photo(id);
      const interrupted = failed.has(i);
      const prefix = interrupted ? jpeg.subarray(0, 1024) : jpeg;
      photo.append(owner, 0, prefix);
      uploaded += prefix.length;
      if (interrupted) {
        assert.equal(await photo.prepare(), false);
        assert(!photo.publish(owner));
      } else {
        assert(await photo.prepare());
      }
      assert.equal(await photo.read(other, 'view'), undefined);
      jobs.push({ id, input, jpeg });
    }
    assert.equal(new Set(jobs.map(job => job.input.digest)).size, 30);
    const ready = jobs.filter(job => store.photo(job.id).status(owner).hasThumb);
    assert.equal(ready.length, 27);
    assert.equal(transforms, 54);
    assert.equal(store.usage().used, uploaded + copyBytes);
    const remaining = jobs.filter(job => store.photo(job.id).status(owner).state === 'receiving');
    assert.equal(remaining.length, 3);
    assert.equal(store.usage().reserved, remaining.reduce((n, job) => n + job.input.size - 1024 + 510_000, 0));
    const before = store.usage();
    for (const { id } of ready.slice(1)) {
      assert(store.photo(id).publish(owner));
      assert(!store.photo(id).publish(owner));
    }
    assert.deepEqual(store.usage(), before);
    console.log('통과 · 합성 30장 중 3장 전송 중단, 완료 27장 중 선택한 26장만 한 번씩 공유');

    let resumed = 0;
    for (const { id, input, jpeg } of remaining) {
      assert.equal(store.begin(input), id);
      const photo = store.photo(id);
      const offset = photo.status(owner).received;
      assert.equal(offset, 1024);
      photo.append(owner, offset, jpeg.subarray(offset));
      uploaded += jpeg.length - offset;
      assert(await photo.prepare());
      assert.equal(await photo.read(other, 'view'), undefined);
      resumed++;
    }
    assert.equal(resumed, 3);
    assert.equal(transforms, 60);
    assert.equal(store.usage().reserved, 0);
    assert.equal(store.usage().used, uploaded + copyBytes);
    assert.equal(jobs.filter(job => store.photo(job.id).status(owner).state === 'shared').length, 26);
    for (const { id, jpeg } of jobs) assert((await store.photo(id).read(owner, 'original')).equals(jpeg));
    assert.equal(uploaded, jobs.reduce((n, job) => n + job.jpeg.length, 0));
    assert(uploaded + copyBytes < 5_000_000);
    console.log('통과 · 중단된 3장만 이어받기, 원본 30장 일치, 공유 26장·초안 4장, 잔여 예약 0바이트');
    console.log('실제 합성 원본', uploaded, '바이트, 사본', copyBytes, '바이트, 총', store.usage().used, '바이트');
  } finally {
    store.close();
  }
}

async function verify() {
  const jpeg = await sample(0);
  const input = request(jpeg);
  const cost = input.size + 500_000 + 10_000;
  boundaries(input, cost);
  await race(input, cost);
  await settle(jpeg, cost);
  await batch();
  console.log('저장 공간 검사 통과 · 로컬 SQLite 및 합성 사진만 사용');
}

if (isMainThread) await verify();
else compete(workerData);
