const { readFileSync } = require('node:fs');
const [command, ...args] = process.argv.slice(2);
if (!['index', 'cli/migrate', 'cli/events', 'cli/merchant', 'cli/reconcile'].includes(command)) throw Error('Unsupported command');
const keys = ['DB_PASSWORD'];
if (command === 'index') keys.push('JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET');
for (const key of keys) {
  const value = readFileSync('/run/secrets/' + key, 'utf8').trimEnd();
  if (value.length < 32) throw Error('Invalid secret file for ' + key);
  process.env[key] = value;
}
process.argv = [process.execPath, command, ...args];
require('./dist/' + command + '.js');
