import type pg from 'pg';
import { NotFoundError } from '../../lib/errors.js';

export interface Citation {
  chunkId: string;
  documentId: string;
  documentName: string;
  versionNumber: number;
  pageStart: number;
  pageEnd: number;
  snippet: string;
  superseded: boolean;
}

export interface ConversationSummary {
  id: string;
  title: string;
  createdAt: Date;
}

export interface ConversationMessage {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant';
  content: string;
  citations: Citation[];
  createdAt: Date;
}

export interface ConversationWithMessages {
  id: string;
  title: string;
  createdAt: Date;
  messages: ConversationMessage[];
}

export interface InsertMessageInput {
  conversationId: string;
  role: 'user' | 'assistant';
  content: string;
  citations: Citation[];
}

interface ConversationRow {
  id: string;
  title: string;
  created_at: Date;
}

interface MessageRow {
  id: string;
  conversation_id: string;
  role: 'user' | 'assistant';
  content: string;
  citations: Citation[] | string;
  created_at: Date;
}

function parseCitations(raw: Citation[] | string): Citation[] {
  if (Array.isArray(raw)) {
    return raw;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Citation[]) : [];
  } catch {
    return [];
  }
}

function mapMessageRow(row: MessageRow): ConversationMessage {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    role: row.role,
    content: row.content,
    citations: parseCitations(row.citations),
    createdAt: row.created_at,
  };
}

/**
 * Creates a new conversation owned by userId.
 */
export async function createConversation(
  pool: pg.Pool,
  userId: string,
  title: string,
): Promise<ConversationSummary> {
  const result = await pool.query<ConversationRow>(
    `INSERT INTO conversations (user_id, title)
     VALUES ($1, $2)
     RETURNING id, title, created_at`,
    [userId, title],
  );

  const row = result.rows[0];
  if (!row) {
    throw new Error('Failed to create conversation');
  }

  return {
    id: row.id,
    title: row.title,
    createdAt: row.created_at,
  };
}

/**
 * Lists all conversations owned by userId, ordered newest first.
 */
export async function listConversations(
  pool: pg.Pool,
  userId: string,
): Promise<ConversationSummary[]> {
  const result = await pool.query<ConversationRow>(
    `SELECT id, title, created_at
     FROM conversations
     WHERE user_id = $1
     ORDER BY created_at DESC`,
    [userId],
  );

  return result.rows.map((row) => ({
    id: row.id,
    title: row.title,
    createdAt: row.created_at,
  }));
}

/**
 * Returns a conversation and its messages if owned by userId, or null otherwise.
 */
export async function getConversationWithMessages(
  pool: pg.Pool,
  userId: string,
  conversationId: string,
): Promise<ConversationWithMessages | null> {
  const convResult = await pool.query<ConversationRow>(
    `SELECT id, title, created_at
     FROM conversations
     WHERE id = $1 AND user_id = $2`,
    [conversationId, userId],
  );

  const conv = convResult.rows[0];
  if (!conv) {
    return null;
  }

  const msgResult = await pool.query<MessageRow>(
    `SELECT id, conversation_id, role, content, citations, created_at
     FROM messages
     WHERE conversation_id = $1 AND user_id = $2
     ORDER BY created_at ASC`,
    [conversationId, userId],
  );

  const messages = msgResult.rows.map(mapMessageRow);
  const citedDocumentIds = Array.from(
    new Set(
      messages.flatMap((m) => m.citations.map((c) => c.documentId)),
    ),
  );

  if (citedDocumentIds.length > 0) {
    const versionResult = await pool.query<{
      document_id: string;
      version_number: number;
      is_superseded: boolean;
    }>(
      `SELECT document_id,
              version_number,
              (superseded_at IS NOT NULL) AS is_superseded
       FROM document_versions
       WHERE user_id = $1
         AND document_id = ANY($2::uuid[])`,
      [userId, citedDocumentIds],
    );

    const supersededKeys = new Set<string>();
    for (const row of versionResult.rows) {
      if (row.is_superseded) {
        supersededKeys.add(`${row.document_id}:${row.version_number}`);
      }
    }

    if (supersededKeys.size > 0) {
      for (const msg of messages) {
        if (msg.citations.length > 0) {
          msg.citations = msg.citations.map((c) => ({
            ...c,
            superseded:
              c.superseded ||
              supersededKeys.has(`${c.documentId}:${c.versionNumber}`),
          }));
        }
      }
    }
  }

  return {
    id: conv.id,
    title: conv.title,
    createdAt: conv.created_at,
    messages,
  };
}

/**
 * Inserts a message into a conversation owned by userId.
 * Throws NotFoundError if the conversation does not exist or is not owned by userId.
 */
export async function insertMessage(
  pool: pg.Pool,
  userId: string,
  input: InsertMessageInput,
): Promise<ConversationMessage> {
  const result = await pool.query<MessageRow>(
    `INSERT INTO messages (conversation_id, user_id, role, content, citations)
     SELECT c.id, $2, $3, $4, $5::jsonb
     FROM conversations c
     WHERE c.id = $1 AND c.user_id = $2
     RETURNING id, conversation_id, role, content, citations, created_at`,
    [
      input.conversationId,
      userId,
      input.role,
      input.content,
      JSON.stringify(input.citations),
    ],
  );

  const row = result.rows[0];
  if (!row) {
    throw new NotFoundError('Conversation not found');
  }

  return mapMessageRow(row);
}

/**
 * Deletes a conversation (and its cascaded messages) owned by userId.
 * Returns true if deleted, false if not found / not owned.
 */
export async function deleteConversation(
  pool: pg.Pool,
  userId: string,
  conversationId: string,
): Promise<boolean> {
  const result = await pool.query(
    `DELETE FROM conversations
     WHERE id = $1 AND user_id = $2`,
    [conversationId, userId],
  );

  return (result.rowCount ?? 0) > 0;
}
