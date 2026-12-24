import { it, expect, vi } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getPool, getMigrationStatus, query, runMigrations, withSavepoint, withTransaction } from '../src/shared/database/index.js';

it('rolls back both failed DDL and migration tracking, then permits retry', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'payflow-'));
  try {
    const file = join(dir, 'V999__probe.sql');
    await writeFile(file, 'CREATE TABLE probe(id INT); SELECT 1/0;');
    await expect(runMigrations(dir)).rejects.toMatchObject({ code: '22012' });
    expect((await query("SELECT to_regclass('probe') AS id")).rows[0].id).toBeNull();
    expect((await getMigrationStatus(dir)).pending).toHaveLength(1);
    await writeFile(file, 'CREATE TABLE probe(id INT);');
    await runMigrations(dir);
    await runMigrations(dir);
    expect((await getMigrationStatus(dir)).pending).toEqual([]);
  } finally {
    await rm(dir, { recursive: true });
  }
});

it('rejects a silently aborted transaction', async () => {
  await expect(withTransaction(async client => {
    await client.query('SELECT 1/0').catch(() => undefined);
  })).rejects.toThrow('did not commit');
});

it('enforces wallet ownership, balance, transaction updates and immutable history', async () => {
  await withTransaction(async client => {
    const user = await client.query("INSERT INTO users(email,full_name,password_hash) VALUES ('probe@example.org','Probe','unused') RETURNING id");
    const id = user.rows[0].id;
    const wallet = await client.query('INSERT INTO wallets(user_id) VALUES ($1) RETURNING id,balance', [id]);
    expect(wallet.rows[0].balance).toBe('0');
    const walletId = wallet.rows[0].id;
    const failure = (sql: string, value: string) =>
      withSavepoint(client, 'probe', tx => tx.query(sql, [value]));
    await expect(failure('INSERT INTO wallets(user_id) VALUES ($1)', id)).rejects.toMatchObject({code:'23505'});
    await expect(failure('INSERT INTO wallets(user_id) VALUES ($1)', walletId)).rejects.toMatchObject({code:'23503'});
    await expect(failure('UPDATE wallets SET balance=-1 WHERE id=$1', walletId)).rejects.toMatchObject({code:'23514'});
    const tx = await client.query("INSERT INTO transactions(idempotency_key,amount,type) VALUES ('probe',1,'deposit') RETURNING id");
    await client.query("UPDATE transactions SET status='completed' WHERE id=$1", [tx.rows[0].id]);
    const entry = await client.query("INSERT INTO ledger_entries(transaction_id,wallet_id,entry_type,amount,balance_after) VALUES ($1,$2,'credit',1,1) RETURNING id", [tx.rows[0].id, walletId]);
    await expect(failure('UPDATE ledger_entries SET amount=2 WHERE id=$1',entry.rows[0].id)).rejects.toThrow(/immutable/);
    await expect(failure('DELETE FROM ledger_entries WHERE id=$1',entry.rows[0].id)).rejects.toThrow(/immutable/);
  });
});

it('discards the connection and preserves the cause if rollback fails', async () => {
  const pool = getPool();
  const failure = new Error('callback failed');
  await expect(withTransaction(async client => {
    // Only the next query (ROLLBACK) fails. The client must be removed.
    vi.spyOn(client, 'query').mockRejectedValueOnce(new Error('rollback failed'));
    throw failure;
  })).rejects.toBe(failure);
  expect(pool.totalCount).toBe(0);
  expect((await query('SELECT 1')).rowCount).toBe(1);
});
