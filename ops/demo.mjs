// Local interactive demo. No service controls exposed through HTTP.
import { execFileSync } from 'node:child_process';
import { randomUUID, X509Certificate } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { request } from 'node:https';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';

process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const action = process.argv[2] ?? 'up';
if (!['up', 'verify', 'stop'].includes(action)) throw Error('Expected up, verify or stop');
if (process.env.DOCKER_HOST) throw Error('Use the local Docker context');
const context = JSON.parse(execFileSync('docker', ['context', 'inspect'], { encoding: 'utf8' }))[0];
assert.match(
  context.Endpoints.docker.Host,
  /^(unix:\/\/\/|npipe:\/\/\/\/\.\/pipe\/)/,
  'Local Docker only'
);
const project = 'payflow-v1-demo';
const origin = 'https://localhost:8443';
const directory = 'local';
const file = directory + '/private.env';
const vars = {
  ...process.env,
  RELEASE: 'demo',
  BROWSER_ORIGIN: origin,
  DATA_PREFIX: '172.30.75',
  SECRET_DIR: './local/secrets',
  HTTPS_PORT: '8443',
  GRAFANA_PORT: '3301',
  COMPOSE_PROFILES: '',
};
delete vars.CLUSTER_ID;
const compose = (args, capture = false) =>
  execFileSync(
    'docker',
    ['compose', '-p', project, '--env-file', file, '-f', 'production.yml', ...args],
    { env: vars, stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit', encoding: 'utf8' }
  );
if (!existsSync(file)) {
  if (action !== 'up') throw Error('No local demo here. Start with node ops/demo.mjs');
  const volumes = execFileSync(
    'docker',
    ['volume', 'ls', '-q', '--filter', 'label=com.docker.compose.project=' + project],
    { encoding: 'utf8' }
  );
  if (volumes.trim())
    throw Error('Demo volumes exist. Use the original checkout with its matching keys.');
  execFileSync(process.execPath, ['lab.mjs', '--demo'], { stdio: 'inherit' });
}
const ca = readFileSync(directory + '/secrets/cert');
async function api(path, body, token) {
  return new Promise((resolve, reject) => {
    const req = request(
      origin + '/api/v1/' + path,
      {
        family: 4,
        agent: false,
        ca,
        method: body ? 'POST' : 'GET',
        headers: {
          Origin: origin,
          'X-PayFlow-CSRF': '1',
          'Content-Type': 'application/json',
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
        },
      },
      res => {
        let data = '';
        res.on('data', chunk => {
          data += chunk;
        });
        res.on('end', () => {
          if (![200, 201].includes(res.statusCode))
            return reject(Error('Demo HTTP ' + res.statusCode));
          try {
            resolve(JSON.parse(data));
          } catch {
            reject(Error('Unexpected demo response'));
          }
        });
      }
    );
    req.on('error', () =>
      reject(Error('Demo unavailable. Check the containers and local certificate.'))
    );
    req.setTimeout(20000, () => req.destroy());
    req.end(body ? JSON.stringify(body) : undefined);
  });
}
async function verify() {
  const account = await api('auth/register', {
    fullName: 'Demo Check',
    email: randomUUID() + '@example.test',
    password: randomUUID(),
  });
  const token = account.accessToken;
  const input = { amountPaise: 100, scenario: 'duplicate', idempotencyKey: randomUUID() };
  const first = await api('operations/topups', input, token);
  const retry = await api('operations/topups', input, token);
  assert.equal(first.status, 'completed');
  assert.ok(first.transactionId && retry.transactionId === first.transactionId);
  assert.equal((await api('wallet', null, token)).wallet.balance, 100);
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    const receipts = (await api('notifications', null, token)).notifications;
    if (receipts.length === 1 && receipts[0].transactionId === first.transactionId) {
      compose(
        [
          'exec',
          '-T',
          '-e',
          'METRICS_PORT=0',
          'reconcile',
          'node',
          'entry.cjs',
          'cli/reconcile',
          '--once',
        ],
        true
      );
      console.log(
        'Verified duplicate top-up, stable receipt, 100 paise, Kafka notification and clean reconciliation.'
      );
      return;
    }
    await sleep(1000);
  }
  throw Error('Timed out waiting for the committed notification');
}
if (action === 'stop') compose(['stop']);
else {
  if (Date.parse(new X509Certificate(ca).validTo) <= Date.now())
    throw Error('Demo certificate expired. Follow ops/RUNBOOK.md to renew it.');
  if (action === 'up') compose(['up', '--build', '-d', '--wait', '--wait-timeout', '360']);
  await verify();
  console.log('Private simulator ready at ' + origin + ' • Stop with node ops/demo.mjs stop');
}
