-- sessions.token_hash is already indexed by its UNIQUE constraint.
DROP INDEX IF EXISTS idx_sessions_token_hash;
