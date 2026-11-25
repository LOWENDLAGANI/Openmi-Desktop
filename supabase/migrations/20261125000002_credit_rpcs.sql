-- Openmi Desktop — Phase 2 Server-Side Credit RPCs & Hourly Pass Grant
--
-- Locked rules enforced strictly on the server (using PostgreSQL now(), NEVER client clock):
--   - Currency: Credit
--   - Turn cost: 3 Credits across DeepSeek and every available model
--   - Daily allowance via hourly pass grant:
--       * Free users: 6 Credits/day  (3 Credits starter on first check of UTC day + 1 Credit/hour up to 6/day)
--       * Paid users: 16 Credits/day (6 Credits starter on first check of UTC day + 1 Credit/hour up to 16/day)
--   - Atomic deduction under row lock (`SELECT ... FOR UPDATE`)
--   - Idempotent 3-Credit auto-refund if upstream fails before streaming starts

-- ============================================================================
-- Helper: Daily Allowance & Starter Pass Size by Tier
-- ============================================================================
create or replace function public.openmi_daily_allowance(p_tier text)
returns integer
language sql
immutable
as $$
    select case when p_tier = 'paid' then 16 else 6 end;
$$;

create or replace function public.openmi_daily_starter_grant(p_tier text)
returns integer
language sql
immutable
as $$
    -- Grants enough Credits on the first check of a UTC day for immediate use
    -- (Free: 3 Credits = 1 turn immediately + 1/hr for 3h = 6/day;
    --  Paid: 6 Credits = 2 turns immediately + 1/hr for 10h = 16/day).
    select case when p_tier = 'paid' then 6 else 3 end;
$$;

-- ============================================================================
-- 1. Core Server-Side Hourly Pass Grant (row-locked, server clock only)
-- ============================================================================
create or replace function public.apply_hourly_pass_grant(p_user_id uuid)
returns table (
    user_id uuid,
    tier text,
    credit_balance integer,
    daily_allowance integer,
    daily_granted integer,
    granted_now integer,
    next_grant_at timestamptz,
    server_time timestamptz,
    turn_cost integer
)
language plpgsql
security definer
set search_path = public
as $$
declare
    v_now           timestamptz := now();
    v_today_utc     date        := (v_now at time zone 'utc')::date;
    v_next_utc_day  timestamptz := (date_trunc('day', v_now at time zone 'utc') + interval '1 day') at time zone 'utc';
    v_prof          public.profiles%rowtype;
    v_daily_cap     integer;
    v_starter       integer;
    v_daily_granted integer;
    v_last_grant    timestamptz;
    v_grant         integer := 0;
    v_elapsed_hours integer := 0;
    v_remaining_cap integer := 0;
    v_next_grant    timestamptz;
    v_new_balance   integer;
begin
    -- Ensure profile row exists even if user predated trigger
    insert into public.profiles (id, tier, credit_balance, daily_grant_date, daily_granted_credits, last_hourly_grant_at)
    values (p_user_id, 'free', 0, v_today_utc, 0, null)
    on conflict (id) do nothing;

    -- Lock the profile row to eliminate race conditions between concurrent turns/tabs
    select *
      into v_prof
      from public.profiles
     where id = p_user_id
       for update;

    v_daily_cap := public.openmi_daily_allowance(v_prof.tier);
    v_starter   := public.openmi_daily_starter_grant(v_prof.tier);

    -- Reset daily counter when the UTC calendar day rolls over
    if v_prof.daily_grant_date < v_today_utc then
        v_daily_granted := 0;
        v_last_grant    := null;
    else
        v_daily_granted := v_prof.daily_granted_credits;
        v_last_grant    := v_prof.last_hourly_grant_at;
    end if;

    v_remaining_cap := greatest(v_daily_cap - v_daily_granted, 0);

    if v_remaining_cap > 0 then
        if v_last_grant is null then
            -- First pass check of the UTC day (or fresh signup): issue starter pass grant
            v_grant      := least(v_starter, v_remaining_cap);
            v_last_grant := v_now;
        else
            -- Grant 1 Credit per elapsed full hour since last_hourly_grant_at, up to daily cap
            v_elapsed_hours := floor(extract(epoch from (v_now - v_last_grant)) / 3600.0)::integer;
            if v_elapsed_hours >= 1 then
                v_grant := least(v_elapsed_hours, v_remaining_cap);
                if v_daily_granted + v_grant >= v_daily_cap then
                    v_last_grant := v_now;
                else
                    -- Advance by exact granted hours so fractional minute progress is preserved
                    v_last_grant := v_last_grant + make_interval(hours => v_grant);
                end if;
            end if;
        end if;
    end if;

    v_daily_granted := v_daily_granted + v_grant;
    v_new_balance   := v_prof.credit_balance + v_grant;

    if v_grant > 0 or v_prof.daily_grant_date < v_today_utc then
        update public.profiles
           set credit_balance        = v_new_balance,
               daily_grant_date      = v_today_utc,
               daily_granted_credits = v_daily_granted,
               last_hourly_grant_at  = v_last_grant
         where id = p_user_id;
    end if;

    if v_grant > 0 then
        insert into public.credit_transactions (
            user_id, tx_type, amount, balance_after, reason, metadata
        ) values (
            p_user_id,
            'hourly_grant',
            v_grant,
            v_new_balance,
            'Hourly pass grant',
            jsonb_build_object(
                'tier', v_prof.tier,
                'daily_allowance', v_daily_cap,
                'daily_granted', v_daily_granted,
                'utc_date', v_today_utc
            )
        );
    end if;

    -- Compute exact next_grant_at for UI countdown timer
    if v_daily_granted >= v_daily_cap then
        v_next_grant := v_next_utc_day;
    elsif v_last_grant is null then
        v_next_grant := v_now;
    else
        v_next_grant := least(v_last_grant + interval '1 hour', v_next_utc_day);
    end if;

    return query
    select
        p_user_id,
        v_prof.tier,
        v_new_balance,
        v_daily_cap,
        v_daily_granted,
        v_grant,
        v_next_grant,
        v_now,
        3;
end;
$$;

-- ============================================================================
-- 2. Authenticated Client RPC: Fetch Live Credit Balance & Next Grant Countdown
-- ============================================================================
create or replace function public.get_credit_status()
returns table (
    user_id uuid,
    tier text,
    credit_balance integer,
    daily_allowance integer,
    daily_granted integer,
    granted_now integer,
    next_grant_at timestamptz,
    server_time timestamptz,
    turn_cost integer
)
language plpgsql
security definer
set search_path = public
as $$
declare
    v_uid uuid := auth.uid();
begin
    if v_uid is null then
        raise exception 'Not authenticated' using errcode = '28000';
    end if;

    return query
    select * from public.apply_hourly_pass_grant(v_uid);
end;
$$;

-- ============================================================================
-- 3. Service-Role RPC: Atomic 3-Credit Turn Deduction (called by ai-proxy)
-- ============================================================================
create or replace function public.deduct_turn_credits(
    p_user_id uuid,
    p_request_id uuid,
    p_model_id text
)
returns table (
    ok boolean,
    error_code text,
    balance_after integer,
    tier text,
    daily_allowance integer,
    daily_granted integer,
    next_grant_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
declare
    v_turn_cost constant integer := 3;
    v_status    record;
    v_new_bal   integer;
begin
    -- Step 1: Run hourly pass grant check under FOR UPDATE lock
    select * into v_status
      from public.apply_hourly_pass_grant(p_user_id);

    -- Step 2: Verify balance >= 3 Credits
    if v_status.credit_balance < v_turn_cost then
        return query
        select
            false,
            'insufficient_credits'::text,
            v_status.credit_balance,
            v_status.tier,
            v_status.daily_allowance,
            v_status.daily_granted,
            v_status.next_grant_at;
        return;
    end if;

    -- Step 3: Atomically deduct 3 Credits
    v_new_bal := v_status.credit_balance - v_turn_cost;

    update public.profiles
       set credit_balance = v_new_bal
     where id = p_user_id;

    insert into public.credit_transactions (
        user_id, tx_type, amount, balance_after, model_id, request_id, reason
    ) values (
        p_user_id,
        'turn_deduction',
        -v_turn_cost,
        v_new_bal,
        p_model_id,
        p_request_id,
        'AI turn credit deduction'
    );

    return query
    select
        true,
        null::text,
        v_new_bal,
        v_status.tier,
        v_status.daily_allowance,
        v_status.daily_granted,
        v_status.next_grant_at;
end;
$$;

-- ============================================================================
-- 4. Service-Role RPC: Idempotent 3-Credit Auto-Refund on Pre-Stream Failure
-- ============================================================================
create or replace function public.refund_turn_credits(
    p_user_id uuid,
    p_request_id uuid,
    p_reason text default 'Upstream provider failed before streaming started'
)
returns table (
    refunded boolean,
    balance_after integer
)
language plpgsql
security definer
set search_path = public
as $$
declare
    v_deduction public.credit_transactions%rowtype;
    v_exists    boolean;
    v_new_bal   integer;
begin
    -- Lock profile row first to keep balance updates strictly serialized
    select credit_balance
      into v_new_bal
      from public.profiles
     where id = p_user_id
       for update;

    if not found then
        return query select false, 0;
        return;
    end if;

    -- Verify a deduction exists for this (user_id, request_id)
    select *
      into v_deduction
      from public.credit_transactions
     where user_id = p_user_id
       and request_id = p_request_id
       and tx_type = 'turn_deduction'
     limit 1;

    if not found then
        return query select false, v_new_bal;
        return;
    end if;

    -- Idempotency check: never double-refund the same request_id
    select exists(
        select 1
          from public.credit_transactions
         where request_id = p_request_id
           and tx_type = 'error_refund'
    ) into v_exists;

    if v_exists then
        return query select false, v_new_bal;
        return;
    end if;

    v_new_bal := v_new_bal + abs(v_deduction.amount);

    update public.profiles
       set credit_balance = v_new_bal
     where id = p_user_id;

    insert into public.credit_transactions (
        user_id, tx_type, amount, balance_after, model_id, request_id, reason
    ) values (
        p_user_id,
        'error_refund',
        abs(v_deduction.amount),
        v_new_bal,
        v_deduction.model_id,
        p_request_id,
        coalesce(p_reason, 'Upstream failure refund')
    );

    return query select true, v_new_bal;
end;
$$;

-- ============================================================================
-- Execution Permissions (Principle of Least Privilege)
-- ============================================================================
revoke all on function public.apply_hourly_pass_grant(uuid) from public, anon, authenticated;
grant execute on function public.apply_hourly_pass_grant(uuid) to service_role;

revoke all on function public.get_credit_status() from public, anon;
grant execute on function public.get_credit_status() to authenticated;

revoke all on function public.deduct_turn_credits(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.deduct_turn_credits(uuid, uuid, text) to service_role;

revoke all on function public.refund_turn_credits(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.refund_turn_credits(uuid, uuid, text) to service_role;
