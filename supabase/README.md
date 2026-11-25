# Openmi Desktop — Supabase Backend (Phase 2)

Supabase hosts **only** authentication, user profiles, the Credit ledger, server-side hourly pass grants, the dynamic `ai_models` catalog, and the streaming `ai-proxy` Edge Function.
User project files, diffs, terminal sessions, and Undo checkpoints remain 100% local on the user's PC (`%LOCALAPPDATA%\Openmi\`).

## Credit & Proxy Rules
- **Cost:** Every active model (DeepSeek & OpenRouter) costs **3 Credits** per turn.
- **Daily Allowance (server-enforced hourly pass grant via PostgreSQL `now()`):**
  - **Free tier:** 6 Credits/day (3 Credits starter grant on first check of UTC day + 1 Credit/hour up to 6/day).
  - **Paid tier:** 16 Credits/day (6 Credits starter grant on first check of UTC day + 1 Credit/hour up to 16/day).
- **Zero BYOK:** Provider keys (`DEEPSEEK_API_KEY`, `OPENROUTER_API_KEY`) live **only** as Supabase Edge Function secrets.
- **Auto-Refund:** If the upstream provider fails or closes before the first SSE chunk arrives, `refund_turn_credits` idempotently restores 3 Credits.

## Deploying to Supabase

```bash
# 1. Link your Supabase project
supabase link --project-ref <your-project-ref>

# 2. Push SQL migrations (profiles, credit_transactions, ai_models, RPCs)
supabase db push

# 3. Set server-only provider secrets (NEVER put these in the Windows app)
supabase secrets set \
  DEEPSEEK_API_KEY="sk-..." \
  OPENROUTER_API_KEY="sk-or-..." \
  OPENROUTER_SITE_URL="https://openmi.app"

# 4. Deploy the streaming AI proxy
supabase functions deploy ai-proxy
```

## Updating Available Models Without an App Release
Edit rows in `public.ai_models` in the Supabase Table Editor (toggle `is_active`, change `sort_order`, or add new DeepSeek/OpenRouter models with `credit_cost = 3`). Openmi Desktop refreshes the catalog on startup and caches it locally in `%LOCALAPPDATA%\Openmi\models_cache.json`.

## Running Proxy Unit Tests Locally

```bash
node --test supabase/functions/ai-proxy/proxy_logic.test.ts
```
