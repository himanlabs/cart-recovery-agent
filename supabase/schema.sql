-- Run this whole file once in the Supabase SQL editor.

create table if not exists merchants (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  discount_cap_pct int not null default 10,
  created_at timestamptz default now()
);

create table if not exists customers (
  id uuid primary key default gen_random_uuid(),
  merchant_id uuid references merchants(id),
  name text,
  phone text,
  opted_out boolean not null default false,
  past_orders int not null default 0,
  created_at timestamptz default now()
);

create table if not exists checkouts (
  id uuid primary key default gen_random_uuid(),
  merchant_id uuid references merchants(id),
  customer_id uuid references customers(id),
  cart jsonb not null,
  total_cents int not null,
  meta jsonb not null default '{}'::jsonb,
  external_id text unique,
  created_at timestamptz default now()
);

create table if not exists conversations (
  id uuid primary key default gen_random_uuid(),
  checkout_id uuid references checkouts(id),
  status text not null default 'active',
  lead_score int,
  risk_flag boolean not null default false,
  handoff_reason text,
  created_at timestamptz default now()
);

create table if not exists messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid references conversations(id),
  role text not null check (role in ('agent', 'customer', 'system')),
  body text not null,
  created_at timestamptz default now()
);

create table if not exists agent_events (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid references conversations(id),
  kind text not null,
  payload jsonb,
  created_at timestamptz default now()
);

create index if not exists messages_conv_idx on messages (conversation_id, created_at);
create index if not exists events_conv_idx on agent_events (conversation_id, created_at);

-- Row level security: with no policies, the public anon key can read nothing.
-- The server uses the service role key, which bypasses RLS.
alter table merchants enable row level security;
alter table customers enable row level security;
alter table checkouts enable row level security;
alter table conversations enable row level security;
alter table messages enable row level security;
alter table agent_events enable row level security;
