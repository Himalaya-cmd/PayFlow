import { it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { app, funded, send, type Actor } from './transfer-fixtures.js';
import { query } from '../src/shared/database/index.js';

it('restricts investigations, rejects privilege escalation, audits one valid replay and reports drift', async () => {
  const role = 'payflow_review_' + randomUUID().replaceAll('-', '');
  process.env['REVIEW_ROLE'] = role;
  const a = await funded(100),
    b = await funded(0);
  await send(a, b, 50).expect(201);
  const path = '/api/v1/operator';
  const report = (actor: Actor) => request(app).get(path).auth(actor.token, { type: 'bearer' });
  await request(app).get(path).expect(401);
  await report(a).expect(403);
  await query('CREATE ROLE ' + role + ' NOLOGIN');
  try {
    await query('GRANT USAGE ON SCHEMA public TO ' + role);
    await query(
      'GRANT SELECT ON operators,review_payments,review_health,review_dead,operator_audit,reconciliation_runs TO ' +
        role
    );
    await query('GRANT EXECUTE ON FUNCTION replay_dead(uuid,uuid,text) TO ' + role);
    await query('INSERT INTO operators(user_id) SELECT user_id FROM wallets WHERE id=$1', [a.id]);
    const event = (
      await query(`INSERT INTO notification_dead_letters(topic,partition_id,record_offset,event_id,aggregate_id,reason,value_sha256)
 SELECT 'fixture',1,1,event_id,aggregate_id,'retries_exhausted',repeat('0',64) FROM payment_outbox RETURNING event_id`)
    ).rows[0]!;
    const replay = () =>
      request(app)
        .post(path + '/replay')
        .auth(a.token, { type: 'bearer' })
        .send({ action: 'notification_retry', target: event['event_id'] });
    await replay().expect(403);
    await report(b).expect(403);
    await query('UPDATE operators SET can_replay=true');
    const concurrent = await Promise.all([replay(), replay()]);
    expect(concurrent.map(r => r.status).sort()).toEqual([204, 409]);
    expect((await query('SELECT reconcile_now() issues')).rows[0]?.['issues']).toBe('0');
    await query('UPDATE wallets SET balance=balance+1 WHERE id=$1', [b.id]);
    expect((await query('SELECT reconcile_now() issues')).rows[0]?.['issues']).toBe('1');
    const { body } = await report(a).expect(200);
    expect(body).not.toHaveProperty('lab');
    expect(body.payments[0].rule).toBe('allow');
    expect(body.runs[0].details[0].issue).toBe('wallet_mismatch');
    expect(body.audit).toHaveLength(1);
    expect(body.dead).toHaveLength(0);
    expect(JSON.stringify(body)).not.toMatch(/password|email|idempotency_key|signing_key/);
    expect((await query('SELECT * FROM reconciliation_issues')).rowCount).toBe(1);
    await query('DELETE FROM operators');
    await report(a).expect(403);
  } finally {
    await query('DROP OWNED BY ' + role);
    await query('DROP ROLE ' + role);
    delete process.env['REVIEW_ROLE'];
  }
});
