-- Highest sequence the nightly truncation has removed from sync_mutations.
-- A pull with an older cursor is answered from sync_states instead.
ALTER TABLE sync_states ADD COLUMN IF NOT EXISTS log_floor_sequence BIGINT NOT NULL DEFAULT 0;
