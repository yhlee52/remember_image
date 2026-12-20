import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { Miniflare } from 'miniflare';

const root = fileURLToPath(new URL('.', import.meta.url));
const python = resolve(root, '../.probe-heic', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');

// Local Images lacks HEVC on Windows. Reuse the optional test decoder, with
// no temporary files, shell or filenames from the browser.
async function heicPreview(request) {
  if (!existsSync(python)) return new Response(null, { status: 415 });
  const input = Buffer.from(await request.arrayBuffer());
  return new Promise(resolveResult => {
    const child = execFile(python, ['-I', resolve(root, 'decode-heic.py')],
      { encoding: 'buffer', windowsHide: true, timeout: 30000, maxBuffer: 16_000_000 },
      (error, data) => resolveResult(error ? new Response(null, { status: 422 }) : new Response(data)));
    child.stdin.on('error', () => child.kill());
    child.stdin.end(input);
  });
}
const schema = `CREATE TABLE IF NOT EXISTS photos (
  id TEXT PRIMARY KEY, request TEXT NOT NULL UNIQUE, digest TEXT NOT NULL,
  created INTEGER NOT NULL, bytes INTEGER NOT NULL, format TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('saving','visible','trash'))
)`;

// The address changes on every launch. Nothing is sent to a cloud account.
export async function start(directory, port = 0, cloudTestKey = null) {
  const token = cloudTestKey ?? randomBytes(32).toString('base64url');
  const mainModule = cloudTestKey ? 'cloud.mjs' : 'worker.mjs';
  const className = cloudTestKey ? 'Album' : 'Converter';
  const modules = {};
  for (const file of [mainModule, 'album.mjs', 'image.mjs', ...(cloudTestKey ? ['library.mjs','metadata.mjs','security.mjs','files.mjs','access.mjs','guests.mjs'] : [])]) {
    const code = await readFile(resolve(root, file), 'utf8');
    modules[file] = { type: 'esm', contents: code.replace("from 'exifr'", "from './exifr.mjs'").replace("from 'otpauth'","from './otp.mjs'") };
  }
  if (cloudTestKey) {
    await import('./prepare.mjs');
    modules['otp.mjs'] = { type: 'esm', contents: await readFile(resolve(root,'../node_modules/otpauth/dist/otpauth.esm.min.js'),'utf8') };
    modules['exifr.mjs'] = { type: 'esm', contents: await readFile(resolve(root, '../node_modules/exifr/dist/full.esm.mjs'),'utf8') };
  }
  const mf = new Miniflare({
    host: '127.0.0.1', port, resourcePersistencePath: directory, unsafeLocalExplorer: false,
    cf: false, telemetry: { enabled: false }, enableDevRegistry: false, logRequests: false,
    workers: [{
      config: {
        name: 'solo', compatibilityDate: '2026-12-16',
        manifest: { mainModule, modulesRoot: root, modules },
        env: {
          ASSETS: { type: 'assets' },
          IMAGES: { type: 'images', dev: { remote: false } },
          ...(cloudTestKey ? {
            OPERATOR_HASH: { type: 'text', value: createHash('sha256').update(token).digest('hex') },
            ALBUM_HOST: { type: 'text', value: 'album.test' },
            ALBUM: { type: 'durable-object', worker: 'solo', exportName: className },
          } : {
            PILOT_TOKEN: { type: 'text', value: token },
            DB: { type: 'd1', id: 'DB' }, PHOTOS: { type: 'r2', name: 'PHOTOS' },
            HEIC: { type: 'fetcher', handler: heicPreview },
            CONVERTER: { type: 'durable-object', worker: 'solo', exportName: className },
          }),
        },
        exports: { [className]: { type: 'durable-object', storage: 'sqlite' } },
        assets: { directory: resolve(root, cloudTestKey ? 'site' : 'web'), hasUserWorker: true, runWorkerFirst: true },
      },
      dev: { rootPath: root, outboundService: { type: 'fetcher', handler: () => new Response(null, { status: 403 }) } },
    }],
  });
  try {
    const url = await mf.ready;
    if (cloudTestKey) return { mf, url, token };
    const db = await mf.getD1Database('DB');
    await db.prepare(schema).run();
    // A crash between writes can leave a reservation. Keep complete uploads,
    // discard incomplete private staging objects and release their reservation.
    const pending = await db.prepare("SELECT id FROM photos WHERE state='saving'").all();
    const bucket = await mf.getR2Bucket('PHOTOS');
    for (const { id } of pending.results) {
      const keys = ['original', 'thumb', 'view'].map(k => id + '/' + k);
      const objects = await Promise.all(keys.map(k => bucket.head(k)));
      if (objects.every(Boolean)) {
        await db.prepare("UPDATE photos SET state='visible' WHERE id=?").bind(id).run();
      } else {
        await bucket.delete(keys);
        await db.prepare('DELETE FROM photos WHERE id=?').bind(id).run();
      }
    }
    return { mf, url, token };
  } catch (error) {
    await mf.dispose();
    throw error;
  }
}

if (import.meta.main) {
  const directory = resolve(root, '../.pilot-data');
  const { mf, url, token } = await start(directory, 18734);
  console.log('\nMemory Map · 운영자 한 명을 위한 로컬 앨범');
  console.log('아래 주소 전체를 이 PC의 브라우저에서 여세요. 주소는 공유하지 마세요.\n');
  console.log(url.href + '#' + token);
  console.log('\n저장 폴더', directory);
  console.log('별도 백업은 없습니다. 원본을 보관하세요.');
  console.log('저장이 끝나면 이 창에서 Enter를 눌러 종료하세요.');
  const stop = async () => {
    process.stdin.off('data', stop);
    process.stdin.pause();
    process.off('SIGINT', stop);
    await mf.dispose();
    console.log('앨범을 종료했습니다.');
  };
  process.once('SIGINT', stop);
  process.stdin.once('data', stop);
}
