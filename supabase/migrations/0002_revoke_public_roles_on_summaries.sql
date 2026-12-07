-- Applied via the Supabase MCP (apply_migration) from Claude Code.
-- The table is server-only: public API roles get no privileges at all.
-- (RLS does not apply to TRUNCATE, so revoke it explicitly.)
revoke all on table public.summaries from anon, authenticated;
