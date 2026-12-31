import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync, renameSync } from 'node:fs';
import assert from 'node:assert/strict';
import { execFileSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { cpus, totalmem, platform } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';

// Called only after the command-line driver verifies the fixed local project and fixtures.
export async function lab({ api, fixture, invoke, sql, settled, poll, compose }) {
  assert.equal(invoke(['exec', '-T', 'api', 'printenv', 'PAYFLOW_DISPOSABLE']), 'payflow-m6-drill');
  const docker = args => execFileSync('docker', args, { encoding: 'utf8', timeout: 60000 }).trim();
  const report = {
    recordedAt: new Date().toISOString(),
    host: {
      platform: platform(),
      cpu: cpus()[0].model,
      threads: cpus().length,
      memory: totalmem(),
      docker: docker(['info', '--format', '{{.NCPU}} CPUs / {{.MemTotal}} bytes']),
    },
    scenarios: [],
    benchmarks: [],
  };
  mkdirSync('results', { recursive: true });
  const save = () => {
    writeFileSync('results/next.json', JSON.stringify(report, null, 2));
    renameSync('results/next.json', 'results/latest.json');
  };
  // An interrupted run must not leave a previous success displayed as current.
  save();
  const snapshot = () =>
    JSON.parse(
      sql(`SELECT json_build_object(
 'transactions',(SELECT count(*) FROM transactions),
 'entries',(SELECT count(*) FROM ledger_entries),
 'events',(SELECT count(*) FROM payment_outbox),
 'retries',(SELECT coalesce(sum(greatest(attempts-1,0)),0) FROM payment_outbox),
 'backlog',(SELECT count(*) FROM payment_outbox WHERE published_at IS NULL),
 'pending',(SELECT count(*) FROM payment_requests WHERE state='pending'),
 'receipts',(SELECT count(*) FROM notifications),
 'money',(SELECT sum(balance)::text FROM wallets),
 'issues',(SELECT count(*) FROM reconciliation_issues))`)
    );
  const verify = (before, after, n) => {
    assert.equal(after.money, before.money);
    assert.equal(after.issues, 0);
    assert.equal(after.pending, 0);
    assert.equal(after.transactions - before.transactions, n);
    assert.equal(after.entries - before.entries, 2 * n);
    assert.equal(after.events - before.events, n);
    assert.equal(after.receipts - before.receipts, n);
    assert.equal(after.backlog, 0);
  };
  const stop = service => invoke(['stop', '-t', '36', service]);
  const start = service => invoke(['up', '-d', '--no-deps', '--no-build', service]);
  async function scenario(name, n, run, expected) {
    await settled();
    const before = snapshot(),
      durations = [],
      outcomes = {};
    let backlog = 0;
    const at = performance.now();
    async function request(actor, path, body, lose = false) {
      const start = performance.now();
      const response = await api(path, body, actor.access, lose);
      durations.push(performance.now() - start);
      const status = response.status;
      outcomes[status] = (outcomes[status] ?? 0) + 1;
      return response.body;
    }
    const pay = (sender, to, key = randomUUID(), amountPaise = 5, lose = false) =>
      request(sender, 'transfers', { idempotencyKey: key, toWalletId: to.id, amountPaise }, lose);
    const observe = () => {
      backlog = Math.max(backlog, snapshot().backlog);
    };
    await run({ pay, request, observe });
    const elapsedMs = performance.now() - at;
    assert.deepEqual(outcomes, expected);
    observe();
    await settled();
    const after = snapshot();
    verify(before, after, n);
    durations.sort((a, b) => a - b);
    const percentile = p => Number(durations[Math.ceil(p * durations.length) - 1].toFixed(2));
    const row = {
      name,
      requests: durations.length,
      outcomes,
      elapsedMs,
      latencyMs: { p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99) },
      payments: after.transactions - before.transactions,
      entries: after.entries - before.entries,
      observedBacklog: backlog,
      finalBacklog: after.backlog,
      publishRetries: after.retries - before.retries,
      issues: after.issues,
    };
    report.scenarios.push(row);
    save();
    console.log(JSON.stringify(row));
  }
  const dest = await fixture(0);
  const a = await fixture(5000);
  const same = randomUUID();
  await scenario(
    '100 identical submissions',
    1,
    async ({ pay }) => {
      const responses = await Promise.all(Array.from({ length: 100 }, () => pay(a, dest, same)));
      assert.equal(new Set(responses.map(r => r.transactionId)).size, 1);
    },
    { 201: 100 }
  );
  const limited = await fixture(100);
  await scenario(
    '100 competing debits',
    1,
    ({ pay }) =>
      Promise.all(Array.from({ length: 100 }, () => pay(limited, dest, randomUUID(), 75))),
    { 201: 1, 422: 99 }
  );
  const pairs = [];
  for (let i = 0; i < 4; i++) pairs.push([await fixture(100000), await fixture(0)]);
  await scenario(
    'Independent wallet pairs',
    40,
    ({ pay }) => Promise.all(Array.from({ length: 40 }, (_, i) => pay(...pairs[i % 4]))),
    { 201: 40 }
  );
  await scenario(
    'Lost response after commit',
    1,
    async ({ pay }) => {
      const key = randomUUID();
      await pay(a, dest, key, 5, true);
      assert.equal(
        sql(
          "SELECT count(*) FROM payment_requests WHERE state='completed' AND source_wallet_id='" +
            a.id +
            "' AND idempotency_key='" +
            key +
            "'"
        ),
        '1'
      );
      await pay(a, dest, key);
    },
    { lost: 1, 201: 1 }
  );
  await scenario(
    'Kafka outage and recovery',
    1,
    async ({ pay, observe }) => {
      try {
        stop('kafka');
        await pay(a, dest);
        await poll(
          'publisher retry',
          () =>
            sql('SELECT count(*) FROM payment_outbox WHERE published_at IS NULL AND attempts>0') ===
            '1'
        );
        observe();
      } finally {
        start('kafka');
      }
      // A connected consumer can stall after a broker restart. Check the
      // receipt before intervening and preserve group offsets on restart.
      await poll('broker publication', () => snapshot().backlog === 0);
      const deadline = Date.now() + 45000;
      while (Date.now() < deadline) {
        const current = snapshot();
        if (current.receipts === current.events) return;
        await sleep(1500);
      }
      console.log('Published receipt missing after 45 seconds. Restarting notification consumer.');
      invoke(['restart', 'notifications']);
    },
    { 201: 1 }
  );
  await scenario(
    'Duplicate signed webhook',
    1,
    async ({ request }) => {
      const command = { amountPaise: 100, idempotencyKey: randomUUID(), scenario: 'duplicate' };
      const result = await request(a, 'operations/topups', command);
      assert.equal(result.status, 'completed');
      assert.equal(
        sql(
          "SELECT count(*) FROM funding_events WHERE transaction_id='" + result.transactionId + "'"
        ),
        '1'
      );
    },
    { 201: 1 }
  );
  await scenario(
    'Concurrent partial refunds',
    3,
    async ({ pay, request }) => {
      const original = await pay(a, dest, randomUUID(), 100);
      await Promise.all(
        Array.from({ length: 12 }, () =>
          request(dest, 'operations/payments/' + original.transactionId + '/returns', {
            kind: 'refund',
            idempotencyKey: randomUUID(),
            amountPaise: 50,
          })
        )
      );
    },
    { 201: 3, 422: 10 }
  );
  await scenario(
    'Redis loss between retries',
    1,
    async ({ pay }) => {
      const key = randomUUID();
      const original = await pay(a, dest, key);
      try {
        stop('redis');
        assert.equal((await pay(a, dest, key)).transactionId, original.transactionId);
      } finally {
        start('redis');
      }
    },
    { 201: 2 }
  );
  await scenario(
    'Terminated relay',
    1,
    async ({ pay, observe }) => {
      try {
        invoke(['kill', '-s', 'SIGKILL', 'outbox']);
        await pay(a, dest);
        observe();
      } finally {
        start('outbox');
      }
    },
    { 201: 1 }
  );
  // Compare the same independent-pair workload with PostgreSQL fallback
  // and the Redis fast path. All outcomes are independently reconciled.
  if (process.env.SOAK === '1') {
    // Keep both five-minute legs within the normal 15-minute access lifetime,
    // even after slow broker recovery. Fund only through recorded openings.
    pairs.length = 0;
    for (let i = 0; i < 4; i++) pairs.push([await fixture(100000), await fixture(0)]);
  }
  async function benchmark(mode) {
    await settled();
    const actors = pairs.map(([sender, to]) => ({ access: sender.access, destination: to.id }));
    const before = snapshot();
    const startTime = performance.now();
    let done = false;
    const task = promisify(execFile)(
      'docker',
      [...compose, 'run', '--rm', '--no-deps', '-T', 'traffic'],
      {
        env: { ...process.env, ACTORS: JSON.stringify(actors), RUN: randomUUID() },
        encoding: 'utf8',
        timeout: 420000,
      }
    ).finally(() => {
      done = true;
    });
    const resources = [];
    const sample = async () => {
      while (!done) {
        await sleep(4000);
        if (done) break;
        const { stdout } = await promisify(execFile)(
          'docker',
          [
            'stats',
            '--no-stream',
            '--format',
            '{{.Name}} {{.CPUPerc}} {{.MemUsage}}',
            'payflow-m6-drill-api-1',
            'payflow-m6-drill-postgres-1',
            ...(mode === 'Redis bucket' ? ['payflow-m6-drill-redis-1'] : []),
          ],
          { timeout: 30000 }
        );
        resources.push({ at: Math.round(performance.now() - startTime), stats: stdout.trim() });
      }
    };
    const [{ stdout }] = await Promise.all([task, sample()]);
    const data = JSON.parse(stdout.trim());
    const observed = snapshot();
    await settled();
    const after = snapshot();
    verify(before, after, data.outcomes.paid);
    assert.equal(data.outcomes.infrastructure, 0);
    const row = {
      mode,
      ...data,
      resources,
      backlog: observed.backlog,
      issues: after.issues,
      entries: after.entries - before.entries,
      retries: after.retries - before.retries,
    };
    report.benchmarks.push(row);
    save();
    console.log(JSON.stringify(row));
  }
  try {
    stop('redis');
    await benchmark('PostgreSQL fallback');
  } finally {
    start('redis');
  }
  await sleep(3500);
  await benchmark('Redis bucket');
  report.finishedAt = new Date().toISOString();
  save();
}
