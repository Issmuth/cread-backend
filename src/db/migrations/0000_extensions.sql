-- Trigram matching for catalogue and reader search (Requirement 9.4); must exist before the indexes that use it.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
