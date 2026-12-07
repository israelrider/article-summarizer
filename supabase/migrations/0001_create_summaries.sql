create table if not exists public.summaries (
  id         bigint generated always as identity primary key,
  url        text not null,
  title      text,
  summary    text not null,
  model      text,
  created_at timestamptz not null default now()
);

create index if not exists summaries_created_at_idx
  on public.summaries (created_at desc);

-- RLS on with no policies: the anon/public key can't read or write.
-- Only the server (service-role key, which bypasses RLS) touches this table.
alter table public.summaries enable row level security;

-- Least privilege: the server reads and inserts only. Nothing for anon/authenticated.
-- (Needed on projects where new tables aren't auto-granted to the API roles.)
grant select, insert on table public.summaries to service_role;
