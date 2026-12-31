create table if not exists tip_logs (
  owner text primary key,
  payload jsonb not null,
  updated_at timestamptz not null default now()
);
