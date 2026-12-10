import crypto from 'node:crypto';
import type { Express } from 'express';
import pg from 'pg';
import request from 'supertest';
import { runMigrations } from '../../src/db/migrate.js';

export type TestAgent = ReturnType<typeof request.agent>;

export interface TestUserContext {
  id: string;
  email: string;
  agent: TestAgent;
}

/**
 * Connects to the test Postgres database and ensures all migrations are applied.
 */
export async function getTestPool(): Promise<pg.Pool> {
  const connectionString =
    process.env.DATABASE_URL ??
    'postgres://app:change-me@localhost:15432/app';
  const pool = new pg.Pool({ connectionString });
  await runMigrations(pool);
  return pool;
}

/**
 * Signs up two isolated test users with separate supertest cookie agents.
 */
export async function createTwoUsers(app: Express): Promise<{
  userA: TestUserContext;
  userB: TestUserContext;
}> {
  const suffix = crypto.randomUUID();
  const password = 'StrongPassword123!';

  const emailA = `user-a-${suffix}@example.com`;
  const agentA = request.agent(app);
  const resA = await agentA
    .post('/auth/signup')
    .send({ email: emailA, password });
  if (resA.status !== 201) {
    throw new Error(`Failed to create userA: status ${resA.status}`);
  }

  const emailB = `user-b-${suffix}@example.com`;
  const agentB = request.agent(app);
  const resB = await agentB
    .post('/auth/signup')
    .send({ email: emailB, password });
  if (resB.status !== 201) {
    throw new Error(`Failed to create userB: status ${resB.status}`);
  }

  const bodyA = resA.body as { user: { id: string; email: string } };
  const bodyB = resB.body as { user: { id: string; email: string } };

  return {
    userA: { id: bodyA.user.id, email: bodyA.user.email, agent: agentA },
    userB: { id: bodyB.user.id, email: bodyB.user.email, agent: agentB },
  };
}
