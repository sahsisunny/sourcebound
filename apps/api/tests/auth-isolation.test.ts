import crypto from 'node:crypto';
import type { Express } from 'express';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createTwoUsers, getTestPool } from './helpers/isolation.js';

describe('Auth & Tenant Isolation (Slice 1)', () => {
  let pool: pg.Pool;
  let app: Express;
  const webOrigin = 'http://localhost:3000';

  beforeAll(async () => {
    pool = await getTestPool();
    app = createApp({
      pool,
      webOrigin,
      isProd: false,
      enableRateLimit: false,
      checkDb: async () => {
        await pool.query('SELECT 1');
        return true;
      },
    });
  });

  afterAll(async () => {
    await pool.end();
  });

  describe('AUTH-1: Signup, password policy, and generic duplicate email error', () => {
    it('creates an account with valid credentials and normalizes email', async () => {
      const email = `Signup-${crypto.randomUUID()}@Example.COM`;
      const res = await request(app)
        .post('/auth/signup')
        .send({ email, password: 'ValidPassword123!' });

      expect(res.status).toBe(201);
      expect(res.body.user).toMatchObject({
        email: email.toLowerCase(),
      });
      expect(typeof res.body.user.id).toBe('string');
    });

    it('rejects weak passwords shorter than 8 characters', async () => {
      const res = await request(app)
        .post('/auth/signup')
        .send({
          email: `weak-${crypto.randomUUID()}@example.com`,
          password: 'short',
        });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_ERROR');
    });

    it('returns a generic 409 conflict on duplicate email', async () => {
      const email = `dup-${crypto.randomUUID()}@example.com`;
      const first = await request(app)
        .post('/auth/signup')
        .send({ email, password: 'ValidPassword123!' });
      expect(first.status).toBe(201);

      const second = await request(app)
        .post('/auth/signup')
        .send({ email, password: 'AnotherPassword123!' });
      expect(second.status).toBe(409);
      expect(second.body.error).toBe(
        'Unable to create account with those details',
      );
    });
  });

  describe('AUTH-2: Cookie flags and server-side logout invalidation', () => {
    it('sets HttpOnly and SameSite=Lax on sb_session cookie', async () => {
      const email = `cookie-${crypto.randomUUID()}@example.com`;
      const res = await request(app)
        .post('/auth/signup')
        .send({ email, password: 'ValidPassword123!' });

      expect(res.status).toBe(201);
      const setCookie = res.headers['set-cookie'];
      expect(Array.isArray(setCookie)).toBe(true);
      const sessionCookie = (setCookie as string[]).find((c) =>
        c.startsWith('sb_session='),
      );
      expect(sessionCookie).toBeDefined();
      expect(sessionCookie).toContain('HttpOnly');
      expect(sessionCookie).toContain('SameSite=Lax');
    });

    it('invalidates session server-side on logout so old cookie cannot be reused', async () => {
      const email = `logout-${crypto.randomUUID()}@example.com`;
      const signupRes = await request(app)
        .post('/auth/signup')
        .send({ email, password: 'ValidPassword123!' });
      expect(signupRes.status).toBe(201);

      const rawSetCookie = (signupRes.headers['set-cookie'] as string[])[0];
      const cookiePair = rawSetCookie.split(';')[0];

      const meBefore = await request(app)
        .get('/auth/me')
        .set('Cookie', cookiePair);
      expect(meBefore.status).toBe(200);
      expect(meBefore.body.user.email).toBe(email);

      const logoutRes = await request(app)
        .post('/auth/logout')
        .set('Cookie', cookiePair);
      expect(logoutRes.status).toBe(204);

      const meAfter = await request(app)
        .get('/auth/me')
        .set('Cookie', cookiePair);
      expect(meAfter.status).toBe(401);
    });
  });

  describe('AUTH-3: Password hashing and login verification', () => {
    it('stores a bcrypt hash in the database and never plaintext', async () => {
      const email = `hash-${crypto.randomUUID()}@example.com`;
      const plaintext = 'SuperSecretPass99!';

      const signupRes = await request(app)
        .post('/auth/signup')
        .send({ email, password: plaintext });
      expect(signupRes.status).toBe(201);

      const dbRes = await pool.query<{ password_hash: string }>(
        'SELECT password_hash FROM users WHERE email = $1',
        [email],
      );
      expect(dbRes.rows).toHaveLength(1);
      const storedHash = dbRes.rows[0].password_hash;
      expect(storedHash).not.toBe(plaintext);
      expect(storedHash).toMatch(/^\$2[aby]\$10\$/);

      const badLogin = await request(app)
        .post('/auth/login')
        .send({ email, password: 'WrongPassword!' });
      expect(badLogin.status).toBe(401);
      expect(badLogin.body.error).toBe('Invalid email or password');

      const goodLogin = await request(app)
        .post('/auth/login')
        .send({ email, password: plaintext });
      expect(goodLogin.status).toBe(200);
      expect(goodLogin.body.user.email).toBe(email);
    });
  });

  describe('AUTH-4: Rate limiting on auth endpoints', () => {
    it('returns 429 when login attempts exceed the configured limit', async () => {
      const prevMax = process.env.RATE_LIMIT_MAX;
      process.env.RATE_LIMIT_MAX = '3';
      try {
        const rateLimitedApp = createApp({
          pool,
          webOrigin,
          isProd: false,
          enableRateLimit: true,
          checkDb: async () => true,
        });

        const email = `ratelimit-${crypto.randomUUID()}@example.com`;
        for (let i = 0; i < 3; i += 1) {
          const res = await request(rateLimitedApp)
            .post('/auth/login')
            .send({ email, password: 'wrong-password' });
          expect(res.status).toBe(401);
        }

        const blocked = await request(rateLimitedApp)
          .post('/auth/login')
          .send({ email, password: 'wrong-password' });
        expect(blocked.status).toBe(429);
        expect(blocked.body).toEqual({
          error: 'Too many attempts, please try again later.',
        });
      } finally {
        if (prevMax === undefined) {
          delete process.env.RATE_LIMIT_MAX;
        } else {
          process.env.RATE_LIMIT_MAX = prevMax;
        }
      }
    });
  });

  describe('PRIV-2 & CSRF: Server-side session isolation', () => {
    it('ignores forged userId in body, query string, and x-user-id header', async () => {
      const { userA, userB } = await createTwoUsers(app);

      const meRes = await userA.agent
        .get(`/auth/me?userId=${encodeURIComponent(userB.id)}`)
        .set('x-user-id', userB.id)
        .send({ userId: userB.id });

      expect(meRes.status).toBe(200);
      expect(meRes.body.user.id).toBe(userA.id);
      expect(meRes.body.user.email).toBe(userA.email);

      // Forged userB id on logout must not affect userB's session
      const logoutRes = await userA.agent
        .post(`/auth/logout?userId=${encodeURIComponent(userB.id)}`)
        .set('x-user-id', userB.id)
        .send({ userId: userB.id });
      expect(logoutRes.status).toBe(204);

      const userBMe = await userB.agent.get('/auth/me');
      expect(userBMe.status).toBe(200);
      expect(userBMe.body.user.id).toBe(userB.id);
    });

    it('rejects state-changing requests with mismatched Origin or Referer', async () => {
      const badOrigin = await request(app)
        .post('/auth/login')
        .set('Origin', 'https://evil.example.com')
        .send({ email: 'a@example.com', password: 'password123' });
      expect(badOrigin.status).toBe(403);
      expect(badOrigin.body.error).toBe('Invalid request origin');

      const badReferer = await request(app)
        .post('/auth/login')
        .set('Referer', 'https://evil.example.com/attack')
        .send({ email: 'a@example.com', password: 'password123' });
      expect(badReferer.status).toBe(403);
      expect(badReferer.body.error).toBe('Invalid request origin');
    });
  });
});
