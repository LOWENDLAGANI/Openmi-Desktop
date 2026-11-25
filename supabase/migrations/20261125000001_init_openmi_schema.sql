-- Openmi Desktop — Phase 2 Initial Schema
-- Tables:
--   1. public.profiles            (user tier, live Credit balance, hourly pass grant counters)
--   2. public.credit_transactions (immutable Credit ledger: hourly_grant, turn_deduction, error_refund)
--   3. public.ai_models           (dynamic model catalog for DeepSeek & OpenRouter; 3 Credits/turn)
--
-- Strict Local Boundary: NO user project files, diffs, terminal output, or checkpoints
-- are ever stored in Supabase.

create extension if not exists pgcrypto;

-- ============================================================================
-- 1. User Profiles & Credit Pass State
-- ============================================================================
create table if not exists public.profiles (
    id uuid primary key references auth.users (id) on delete cascade,
    email text,
    tier text not null default 'free' check (tier in ('free', 'paid')),
    credit_balance integer not null default 0 check (credit_balance >= 0),
    -- Server-side hourly pass tracking (always evaluated against PostgreSQL now() in UTC)
    daily_grant_date date not null default ((now() at time zone 'utc')::date),
    daily_granted_credits integer not null default 0 check (daily_granted_credits >= 0),
    last_hourly_grant_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

comment on table public.profiles is
    'Openmi user tier, Credit balance, and server-enforced hourly pass grant state.';

-- ============================================================================
-- 2. Immutable Credit Ledger
-- ============================================================================
create table if not exists public.credit_transactions (
    id bigserial primary key,
    user_id uuid not null references public.profiles (id) on delete cascade,
    tx_type text not null check (
        tx_type in ('hourly_grant', 'turn_deduction', 'error_refund', 'admin_adjustment')
    ),
    amount integer not null check (amount <> 0),
    balance_after integer not null check (balance_after >= 0),
    model_id text,
    request_id uuid,
    reason text,
    metadata jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now()
);

create index if not exists idx_credit_transactions_user_created
    on public.credit_transactions (user_id, created_at desc);

-- Guarantee idempotency: a single proxy request_id can be deducted at most once
-- and auto-refunded at most once.
create unique index if not exists idx_credit_tx_unique_deduction
    on public.credit_transactions (request_id)
    where tx_type = 'turn_deduction' and request_id is not null;

create unique index if not exists idx_credit_tx_unique_refund
    on public.credit_transactions (request_id)
    where tx_type = 'error_refund' and request_id is not null;

comment on table public.credit_transactions is
    'Append-only Credit ledger tracking hourly pass grants, 3-Credit turn deductions, and upstream error refunds.';

-- ============================================================================
-- 3. Dynamic AI Models Catalog (Zero-Update Model Changes)
-- ============================================================================
create table if not exists public.ai_models (
    id text primary key,
    display_name text not null,
    provider text not null check (provider in ('deepseek', 'openrouter')),
    upstream_model text not null,
    -- Locked specification: DeepSeek and every available model cost 3 Credits per turn.
    credit_cost integer not null default 3 check (credit_cost = 3),
    supports_tools boolean not null default true,
    context_window integer not null default 128000 check (context_window > 0),
    is_active boolean not null default true,
    sort_order integer not null default 100,
    description text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists idx_ai_models_active_sort
    on public.ai_models (is_active, sort_order, display_name);

comment on table public.ai_models is
    'Dynamic model catalog fetched by Openmi Desktop on startup. Editing rows updates models for all users without an app release.';

-- ============================================================================
-- Triggers: updated_at & automatic profile creation on signup
-- ============================================================================
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
    new.updated_at := now();
    return new;
end;
$$;

drop trigger if exists trg_profiles_updated_at on public.profiles;
create trigger trg_profiles_updated_at
    before update on public.profiles
    for each row
    execute function public.set_updated_at();

drop trigger if exists trg_ai_models_updated_at on public.ai_models;
create trigger trg_ai_models_updated_at
    before update on public.ai_models
    for each row
    execute function public.set_updated_at();

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    insert into public.profiles (id, email, tier, credit_balance, daily_grant_date, daily_granted_credits, last_hourly_grant_at)
    values (new.id, new.email, 'free', 0, (now() at time zone 'utc')::date, 0, null)
    on conflict (id) do nothing;
    return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
    after insert on auth.users
    for each row
    execute function public.handle_new_user();

-- ============================================================================
-- Row-Level Security (RLS)
-- ============================================================================
alter table public.profiles enable row level security;
alter table public.credit_transactions enable row level security;
alter table public.ai_models enable row level security;

-- Users can only read their own profile. All balance/tier mutations happen via SECURITY DEFINER RPCs or service_role.
drop policy if exists "profiles_select_own" on public.profiles;
create policy "profiles_select_own"
    on public.profiles
    for select
    to authenticated
    using (auth.uid() = id);

-- Users can only read their own Credit ledger.
drop policy if exists "credit_transactions_select_own" on public.credit_transactions;
create policy "credit_transactions_select_own"
    on public.credit_transactions
    for select
    to authenticated
    using (auth.uid() = user_id);

-- Authenticated users can read active models from the dynamic catalog.
drop policy if exists "ai_models_select_active" on public.ai_models;
create policy "ai_models_select_active"
    on public.ai_models
    for select
    to authenticated
    using (is_active = true);

-- ============================================================================
-- Initial Seed Data: DeepSeek + OpenRouter Models (all 3 Credits per turn)
-- ============================================================================
insert into public.ai_models (id, display_name, provider, upstream_model, credit_cost, supports_tools, context_window, is_active, sort_order, description)
values
    ('deepseek-chat', 'DeepSeek V3', 'deepseek', 'deepseek-chat', 3, true, 128000, true, 10, 'Fast general coding model routed via DeepSeek API.'),
    ('deepseek-reasoner', 'DeepSeek R1', 'deepseek', 'deepseek-reasoner', 3, true, 128000, true, 20, 'Deep reasoning coding model routed via DeepSeek API.'),
    ('qwen-2.5-coder-32b', 'Qwen 2.5 Coder 32B', 'openrouter', 'qwen/qwen-2.5-coder-32b-instruct', 3, true, 128000, true, 30, 'Code-specialized model routed via OpenRouter.'),
    ('claude-sonnet-4', 'Claude Sonnet 4', 'openrouter', 'anthropic/claude-sonnet-4', 3, true, 200000, true, 40, 'High-precision coding model routed via OpenRouter.'),
    ('gpt-4.1', 'GPT-4.1', 'openrouter', 'openai/gpt-4.1', 3, true, 128000, true, 50, 'Frontier coding model routed via OpenRouter.')
on conflict (id) do update set
    display_name = excluded.display_name,
    provider = excluded.provider,
    upstream_model = excluded.upstream_model,
    credit_cost = excluded.credit_cost,
    supports_tools = excluded.supports_tools,
    context_window = excluded.context_window,
    sort_order = excluded.sort_order,
    description = excluded.description;
