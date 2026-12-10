import type pg from 'pg';

export interface CreateUserInput {
  email: string;
  passwordHash: string;
}

export interface CreatedUser {
  id: string;
  email: string;
  createdAt: Date;
}

export interface UserWithPassword {
  id: string;
  email: string;
  passwordHash: string;
}

export interface CreateSessionInput {
  userId: string;
  tokenHash: string;
  expiresAt: Date;
}

export interface ActiveSession {
  sessionId: string;
  userId: string;
  email: string;
  expiresAt: Date;
}

/**
 * Inserts a new user record and returns its public fields.
 */
export async function createUser(
  pool: pg.Pool,
  input: CreateUserInput,
): Promise<CreatedUser> {
  const result = await pool.query<{
    id: string;
    email: string;
    created_at: Date;
  }>(
    `INSERT INTO users (email, password_hash)
     VALUES ($1, $2)
     RETURNING id, email, created_at`,
    [input.email, input.passwordHash],
  );

  const row = result.rows[0];
  if (!row) {
    throw new Error('Failed to insert user record');
  }
  return {
    id: row.id,
    email: row.email,
    createdAt: row.created_at,
  };
}

/**
 * Looks up a user by normalized email for authentication.
 */
export async function findUserByEmail(
  pool: pg.Pool,
  email: string,
): Promise<UserWithPassword | null> {
  const result = await pool.query<{
    id: string;
    email: string;
    password_hash: string;
  }>(
    `SELECT id, email, password_hash
     FROM users
     WHERE email = $1
     LIMIT 1`,
    [email],
  );

  const row = result.rows[0];
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
  };
}

/**
 * Persists a new hashed session token for the given user.
 */
export async function createSession(
  pool: pg.Pool,
  input: CreateSessionInput,
): Promise<{ id: string }> {
  const result = await pool.query<{ id: string }>(
    `INSERT INTO sessions (user_id, token_hash, expires_at)
     VALUES ($1, $2, $3)
     RETURNING id`,
    [input.userId, input.tokenHash, input.expiresAt],
  );

  const row = result.rows[0];
  if (!row) {
    throw new Error('Failed to insert session record');
  }
  return { id: row.id };
}

/**
 * Finds an active (unexpired) session and its owning user by token hash.
 */
export async function findSessionByTokenHash(
  pool: pg.Pool,
  tokenHash: string,
): Promise<ActiveSession | null> {
  const result = await pool.query<{
    session_id: string;
    user_id: string;
    email: string;
    expires_at: Date;
  }>(
    `SELECT s.id AS session_id, s.user_id, u.email, s.expires_at
     FROM sessions s
     INNER JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1
       AND s.expires_at > NOW()
     LIMIT 1`,
    [tokenHash],
  );

  const row = result.rows[0];
  if (!row) {
    return null;
  }

  return {
    sessionId: row.session_id,
    userId: row.user_id,
    email: row.email,
    expiresAt: row.expires_at,
  };
}

/**
 * Deletes a session scoped to both user_id and token_hash.
 */
export async function deleteSessionByTokenHash(
  pool: pg.Pool,
  userId: string,
  tokenHash: string,
): Promise<void> {
  await pool.query(
    `DELETE FROM sessions
     WHERE user_id = $1
       AND token_hash = $2`,
    [userId, tokenHash],
  );
}

export interface DeleteAccountResult {
  fileReferences: string[];
}

/**
 * Hard-deletes a user account and all associated data (messages, conversations,
 * chunks, ingestion jobs, document versions, documents, sessions, and user row)
 * in a single transaction, returning all stored file references to remove from disk.
 */
export async function deleteAccountCompletely(
  pool: pg.Pool,
  userId: string,
): Promise<DeleteAccountResult> {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const versionResult = await client.query<{ file_reference: string }>(
      `SELECT file_reference
       FROM document_versions
       WHERE user_id = $1`,
      [userId],
    );
    const fileReferences = versionResult.rows.map((row) => row.file_reference);

    await client.query(`DELETE FROM messages WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM conversations WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM chunks WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM ingestion_jobs WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM document_versions WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM documents WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM sessions WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM users WHERE id = $1`, [userId]);

    await client.query('COMMIT');
    return { fileReferences };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
