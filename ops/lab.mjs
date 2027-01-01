// Create local-only credentials once. Refuse to overwrite an existing installation.
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { chdir } from 'node:process';
import { fileURLToPath } from 'node:url';
chdir(fileURLToPath(new URL('.', import.meta.url)));
if (process.argv[2] === '--demo') {
  mkdirSync('local', { mode: 0o700, recursive: true });
  chdir('local');
}
if (existsSync('private.env') || existsSync('secrets'))
  throw Error('Provision an empty rehearsal directory only');
mkdirSync('secrets', { mode: 0o700 });
const keys = [
  'admin',
  'migration',
  'outbox',
  'notify',
  'merchant',
  'reconcile',
  'api',
  'access',
  'refresh',
  'grafana',
];
for (const key of keys) {
  writeFileSync('secrets/' + key, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 });
}
const ssl = process.platform === 'win32' ? 'C:/Program Files/Git/usr/bin/openssl.exe' : 'openssl';
execFileSync(
  ssl,
  [
    'req',
    '-x509',
    '-newkey',
    'rsa:3072',
    '-nodes',
    '-days',
    '3',
    '-subj',
    '/CN=localhost',
    '-addext',
    'subjectAltName=DNS:localhost,IP:127.0.0.1',
    '-keyout',
    'secrets/key',
    '-out',
    'secrets/cert',
  ],
  { stdio: 'ignore' }
);
writeFileSync(
  'private.env',
  'BROWSER_ORIGIN=https://localhost:8443\nRELEASE=rc1\nDATA_PREFIX=172.30.74\nCLUSTER_ID=' +
    randomBytes(16).toString('base64url') +
    '\n',
  { flag: 'wx', mode: 0o600 }
);
// Compose bind-mounts files across UIDs. Keep the host parent owner-only.
for (const key of [...keys, 'cert', 'key']) {
  chmodSync('secrets/' + key, 0o444);
}
