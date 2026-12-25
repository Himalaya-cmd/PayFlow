import { z } from 'zod';
import { config } from '../shared/config/index.js';
import { closePool, withTransaction } from '../shared/database/index.js';
import { hashPassword } from '../shared/utils/crypto.js';
import { registerSchema } from '../modules/auth/validation/auth.schema.js';
import { createUser } from '../modules/auth/repositories/user.repository.js';

async function provision() {
  const [name, amount] = process.argv.slice(2);
  const db = config.database;
  if (
    process.env['NODE_ENV'] !== 'development' ||
    process.env['PAYFLOW_DEMO'] !== 'allow' ||
    !['localhost', '127.0.0.1', '::1'].includes(db.host) ||
    !/^(payflow|payflow_demo|payflow_test_[a-f0-9]{32})$/.test(db.name) ||
    process.argv.length !== 4
  )
    throw new Error('Demo disabled');
  const alias = z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,31}$/)
    .parse(name);
  const paise = z
    .string()
    .regex(/^(0|[1-9]\d{0,7})$/)
    .transform(Number)
    .parse(amount);
  const { body } = registerSchema.parse({
    body: {
      fullName: 'Demo ' + alias,
      email: alias + '@example.test',
      password: process.env['DEMO_PASSWORD'],
    },
  });
  const passwordHash = await hashPassword(body.password);
  const id = await withTransaction(async client => {
    const user = await createUser(client, {
      email: body.email,
      fullName: body.fullName,
      passwordHash,
    });
    // INSERT only. V010 records the opening. A duplicate email aborts the transaction.
    const wallet = await client.query<{ id: string }>(
      'INSERT INTO wallets(user_id,balance) VALUES ($1,$2) RETURNING id',
      [user.id, paise]
    );
    return wallet.rows[0]!.id;
  });
  console.log('Created demo account', body.email, 'wallet', id);
}

async function run() {
  try {
    await provision();
  } finally {
    await closePool();
  }
}
run().catch(() => {
  console.error(
    'Demo provisioning refused. Check local development settings, arguments and account uniqueness.'
  );
  process.exitCode = 1;
});
