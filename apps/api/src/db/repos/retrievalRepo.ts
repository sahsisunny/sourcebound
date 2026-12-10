import type pg from 'pg';

export interface RetrievedChunk {
  chunkId: string;
  documentId: string;
  documentName: string;
  versionNumber: number;
  versionId: string;
  pageStart: number;
  pageEnd: number;
  kind: 'text' | 'table';
  text: string;
  vecScore: number;
  ftsScore: number;
  rrfScore: number;
}

export interface HybridRetrieveInput {
  queryText: string;
  queryEmbedding: number[];
  topK: number;
  documentId?: string;
}

interface RetrievedChunkRow {
  chunk_id: string;
  document_id: string;
  document_name: string;
  version_number: number;
  version_id: string;
  page_start: number;
  page_end: number;
  kind: 'text' | 'table';
  text: string;
  vec_score: number | string;
  fts_score: number | string;
  rrf_score: number | string;
}

function formatPgVector(embedding: number[]): string {
  return `[${embedding.join(',')}]`;
}

/**
 * Performs hybrid vector + full-text retrieval using Reciprocal Rank Fusion (RRF),
 * strictly scoped inside SQL to userId, active document versions, and ready status.
 */
export async function hybridRetrieve(
  pool: pg.Pool,
  userId: string,
  input: HybridRetrieveInput,
): Promise<RetrievedChunk[]> {
  const topK = Math.max(1, Math.min(100, Math.floor(input.topK)));
  const candidateLimit = Math.max(topK * 4, 40);
  const vectorLiteral = formatPgVector(input.queryEmbedding);
  const documentFilter = input.documentId ?? null;

  const result = await pool.query<RetrievedChunkRow>(
    `WITH vec AS (
       SELECT c.id AS chunk_id,
              (1 - (c.embedding <=> $2::vector))::double precision AS vec_score,
              ROW_NUMBER() OVER (ORDER BY c.embedding <=> $2::vector ASC) AS vec_rank
       FROM chunks c
       JOIN documents d
         ON d.id = c.document_id
        AND d.user_id = $1
        AND d.active_version_id = c.version_id
       JOIN document_versions dv
         ON dv.id = c.version_id
        AND dv.user_id = $1
        AND dv.status = 'ready'
       WHERE c.user_id = $1
         AND ($5::uuid IS NULL OR d.id = $5::uuid)
       ORDER BY c.embedding <=> $2::vector ASC
       LIMIT $6
     ),
     fts AS (
       SELECT c.id AS chunk_id,
              ts_rank_cd(c.tsv, websearch_to_tsquery('english', $4))::double precision AS fts_score,
              ROW_NUMBER() OVER (
                ORDER BY ts_rank_cd(c.tsv, websearch_to_tsquery('english', $4)) DESC
              ) AS fts_rank
       FROM chunks c
       JOIN documents d
         ON d.id = c.document_id
        AND d.user_id = $1
        AND d.active_version_id = c.version_id
       JOIN document_versions dv
         ON dv.id = c.version_id
        AND dv.user_id = $1
        AND dv.status = 'ready'
       WHERE c.user_id = $1
         AND ($5::uuid IS NULL OR d.id = $5::uuid)
         AND c.tsv @@ websearch_to_tsquery('english', $4)
       ORDER BY fts_score DESC
       LIMIT $6
     ),
     merged AS (
       SELECT COALESCE(vec.chunk_id, fts.chunk_id) AS chunk_id,
              COALESCE(vec.vec_score, 0.0)::double precision AS vec_score,
              COALESCE(fts.fts_score, 0.0)::double precision AS fts_score,
              (
                COALESCE(1.0 / (60.0 + vec.vec_rank), 0.0) +
                COALESCE(1.0 / (60.0 + fts.fts_rank), 0.0)
              )::double precision AS rrf_score
       FROM vec
       FULL OUTER JOIN fts ON fts.chunk_id = vec.chunk_id
     )
     SELECT c.id AS chunk_id,
            d.id AS document_id,
            d.display_name AS document_name,
            dv.version_number,
            dv.id AS version_id,
            c.page_start,
            c.page_end,
            c.kind,
            c.text,
            m.vec_score,
            m.fts_score,
            m.rrf_score
     FROM merged m
     JOIN chunks c
       ON c.id = m.chunk_id
      AND c.user_id = $1
     JOIN documents d
       ON d.id = c.document_id
      AND d.user_id = $1
      AND d.active_version_id = c.version_id
     JOIN document_versions dv
       ON dv.id = c.version_id
      AND dv.user_id = $1
      AND dv.status = 'ready'
     ORDER BY m.rrf_score DESC, m.vec_score DESC
     LIMIT $3`,
    [userId, vectorLiteral, candidateLimit, input.queryText, documentFilter, candidateLimit],
  );

  const seenTexts = new Set<string>();
  const deduped: RetrievedChunk[] = [];
  for (const row of result.rows) {
    const normalized = row.text.trim().replace(/\s+/g, ' ');
    if (seenTexts.has(normalized)) {
      continue;
    }
    seenTexts.add(normalized);
    deduped.push({
      chunkId: row.chunk_id,
      documentId: row.document_id,
      documentName: row.document_name,
      versionNumber: row.version_number,
      versionId: row.version_id,
      pageStart: row.page_start,
      pageEnd: row.page_end,
      kind: row.kind,
      text: row.text,
      vecScore: Number(row.vec_score),
      ftsScore: Number(row.fts_score),
      rrfScore: Number(row.rrf_score),
    });
    if (deduped.length >= topK) {
      break;
    }
  }

  return deduped;
}
