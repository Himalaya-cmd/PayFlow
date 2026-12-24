/**
 * PayFlow Health Check Tests
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';

describe('Health Check', () => {
  let app: ReturnType<typeof createApp>;

  beforeAll(() => {
    app = createApp();
  });

  it('GET /health returns 200 with healthy status', async () => {
    const res = await request(app).get('/health').expect(200);

    expect(res.body).toMatchObject({
      status: 'healthy',
      service: 'payflow',
    });
    expect(res.body.timestamp).toBeDefined();
    expect(res.body.version).toBeDefined();
  });
});