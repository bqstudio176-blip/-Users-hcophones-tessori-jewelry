-- =============================================================================
-- Content OS — Phase 5 — Migration 1400: new agent for caption suggestions.
-- Kept in its own migration: a new enum value cannot be used in the same
-- transaction that adds it (see 1500).
-- =============================================================================
alter type public.creative_agent add value if not exists 'caption';
