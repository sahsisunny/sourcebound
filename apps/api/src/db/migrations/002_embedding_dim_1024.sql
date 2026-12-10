-- Switch chunk embedding dimension to 1024 (Voyage AI voyage-4 default; also supported by FakeEmbeddingProvider)
DROP INDEX IF EXISTS idx_chunks_embedding;
TRUNCATE TABLE chunks;
ALTER TABLE chunks ALTER COLUMN embedding TYPE vector(1024);
CREATE INDEX IF NOT EXISTS idx_chunks_embedding ON chunks USING hnsw (embedding vector_cosine_ops);

