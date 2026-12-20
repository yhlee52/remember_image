import assert from 'node:assert/strict';
import { execFile, fork } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { promisify, stripVTControlCharacters } from 'node:util';

const cli = createRequire(import.meta.url).resolve('wrangler');
const host = '127.0.0.1';
const port = 18733;
const inspector = 19733;
export const origin = 'http://' + host + ':' + port;

export async function localCopy(token, kind, body) {
  assert(['view', 'thumb', 'download'].includes(kind));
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

const env = {
  ...process.env,
  WRANGLER_SEND_METRICS: 'false',
  WRANGLER_SEND_ERROR_REPORTS: 'false',
  WRANGLER_WRITE_LOGS: 'false',
  WRANGLER_HIDE_BANNER: 'true',
  CLOUDFLARE_CF_FETCH_ENABLED: 'false',
  CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'true',
  X_LOCAL_EXPLORER: 'false',
  X_LOCAL_OBSERVABILITY: 'false',
  NO_COLOR: '1',
};

export async function bundle() {
  await promisify(execFile)(process.execPath,
    [cli, 'deploy', '--config', 'wrangler.jsonc', '--dry-run'],
    { env, timeout: 60_000, windowsHide: true });
}

export async function checkPorts() {
  for (const number of [port, inspector]) {
    const server = createServer();
    try {
      server.listen({ port: number, host, exclusive: true });
      await once(server, 'listening');
    } finally {
      server.close();
    }
  }
}

// Only static descriptions and numeric error codes may leave this function.
// Wrangler can print account IDs, credential links and local paths on failure.
export function startupFailure(output, exitCode) {
  const log = stripVTControlCharacters(output);
  const code = log.match(/\[code:\s*(\d{4,6})\]/i)?.[1];
  const reasons = [
    [/EADDRINUSE|address already in use|port .* in use/i, 'Wrangler 포트 사용 중'],
    [/workers\.dev subdomain|\[code:\s*10063\]/i, 'workers.dev 하위 도메인 확인 필요'],
    [/specify an account ID|no account id found|multiple accounts/i, 'Cloudflare 대상 계정 선택 필요'],
    [/could not be authenticated|authentication error|not logged in|wrangler login|CLOUDFLARE_API_TOKEN|\[code:\s*(9106|10000|10405)\]/i, 'Wrangler 인증 또는 권한 확인 필요'],
    [/certificate|CERT_|TLS handshake/i, 'TLS 인증서 확인 실패'],
    [/ENOTFOUND|EAI_AGAIN|ECONN|ETIMEDOUT|fetch failed|network error/i, '네트워크 또는 DNS 연결 실패'],
    [/permission denied|access is denied|EPERM|EACCES/i, '로컬 접근 권한 오류'],
    [/build failed|could not resolve/i, 'Worker 번들 생성 실패'],
    [/remote proxy session|remote preview session|edge-preview/i, 'Cloudflare 원격 세션 시작 실패'],
    [/miniflare|workerd runtime/i, '로컬 Worker 실행 환경 오류'],
    [/Establishing remote connection/i, '원격 연결 중 Wrangler 종료'],
  ];
  const reason = reasons.find(([pattern]) => pattern.test(log))?.[1] ?? '시작 완료 전 Wrangler 종료';
  return { reason, wranglerExit: exitCode, cloudflareCode: code };
}

export async function withWorker(remote, token, hashes, run, { localObject = false } = {}) {
  if (localObject && remote) throw new Error('local comparison only');
  if (existsSync('.dev.vars') || existsSync('.env')) throw new Error('unexpected env file');
  await checkPorts();
  const config = remote ? 'wrangler.images-remote.jsonc'
    : localObject ? 'wrangler.object-local.jsonc' : 'wrangler.jsonc';
  const child = fork(cli, ['dev', '--config', config, ...(remote ? [] : ['--local']),
    '--ip', host, '--port', String(port), '--inspector-ip', host, '--inspector-port', String(inspector)], {
    env: { ...env, PROBE_TOKEN: token, PROBE_HASHES: hashes },
    silent: true, execArgv: ['--no-warnings'],
  });

  // Never forward Wrangler output, which may include login or account details.
  let startup = '';
  const capture = chunk => { startup = (startup + chunk).slice(-16_384); };
  child.stdout.on('data', capture);
  child.stderr.on('data', capture);
  const stop = () => child.kill();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  let timer;
  try {
    // Readiness comes from this specific child, never from an HTTP port poll.
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('startup timeout')), 60_000);
      child.once('error', reject);
      // 'close' waits for the last stderr bytes, unlike 'exit'.
      child.once('close', code => {
        const error = new Error('startup failed');
        error.diagnostic = startupFailure(startup, code);
        reject(error);
      });
      child.on('message', message => {
        let info = message;
        if (typeof message === 'string') {
          try { info = JSON.parse(message); } catch { return; }
        }
        if (info?.event !== 'DEV_SERVER_READY') return;
        if (info.ip !== host || info.port !== port) return reject(new Error('wrong port'));
        resolve();
      });
    });
    clearTimeout(timer);
    const mode = stripVTControlCharacters(startup)
      .match(/^\s*env\.IMAGES[ \t]+Images[ \t]+(local|remote)[ \t]*$/m)?.[1];
    if (mode !== (remote ? 'remote' : 'local')) throw new Error('binding unconfirmed');
    child.stdout.off('data', capture);
    child.stderr.off('data', capture);
    startup = '';
    await run(mode);
  } finally {
    clearTimeout(timer);
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      stop();
      const force = setTimeout(() => child.kill('SIGKILL'), 5000);
      await exited;
      clearTimeout(force);
    }
  }
}
