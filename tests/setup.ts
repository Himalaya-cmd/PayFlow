/**
 * Test setup file
 * Sets up environment variables and global test configuration
 */

// Set test environment variables before any modules are loaded
process.env['NODE_ENV'] = 'test';
process.env['JWT_ACCESS_SECRET'] = 'test-access-secret-key-min-32-chars-long';
process.env['JWT_REFRESH_SECRET'] = 'test-refresh-secret-key-min-32-chars-long';
process.env['JWT_ACCESS_EXPIRY'] = '15m';
process.env['JWT_REFRESH_EXPIRY'] = '7d';
process.env['DB_HOST'] = 'localhost';
process.env['DB_PORT'] = '5434';
process.env['DB_NAME'] = 'payflow_test';
process.env['DB_USER'] = 'payflow';
process.env['DB_PASSWORD'] = 'payflow_dev_password';
process.env['LOG_LEVEL'] = 'error';

// Reset database pool to pick up test config
import { resetPool } from '../src/shared/database/pool.js';
await resetPool();