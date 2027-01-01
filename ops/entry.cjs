const { readFileSync } = require('node:fs');
const [command, ...args] = process.argv.slice(2);
if (!['index', 'cli/migrate', 'cli/events', 'cli/merchant', 'cli/reconcile'].includes(command)) throw Error('Unsupported command');
if (command === 'cli/events' && args[0] === 'setup') {
  const { setupTopic, kafkaConfig } = require('./dist/shared/events/kafka.js');
  const { setTimeout: delay } = require('node:timers/promises');
  async function setup() {
    const config = kafkaConfig();
    for (let attempt = 1; attempt <= 5; attempt++) {
      try {
        await setupTopic(config);
        return;
      } catch {
        if (attempt < 5) await delay(2000);
      }
    }
    throw Error('Broker unavailable');
  }
  setup().catch(() => {
    console.error('Topic setup failed');
    process.exitCode = 1;
  });
  return;
}
const keys = ['DB_PASSWORD'];
if (command === 'index') keys.push('JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET');
for (const key of keys) {
  const value = readFileSync('/run/secrets/' + key, 'utf8').trimEnd();
  if (value.length < 32) throw Error('Invalid secret file for ' + key);
  process.env[key] = value;
}
process.argv = [process.execPath, command, ...args];
require('./dist/' + command + '.js');
