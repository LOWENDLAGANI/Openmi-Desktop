// Openmi Desktop — Supabase Edge Function: `ai-proxy`
//
// Required server-side secrets (configured via `supabase secrets set`):
//   - DEEPSEEK_API_KEY
//   - OPENROUTER_API_KEY
//   - (automatically injected by Supabase): SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import {
  type AiModelRecord,
  type DeductResult,
  type ProxyDependencies,
  type RefundResult,
  handleProxyRequest,
} from "./proxy_logic.ts";

function buildDependencies(): ProxyDependencies {
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  return {
    async verifyUser(jwt: string) {
      const userClient = createClient(supabaseUrl, supabaseAnonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { headers: { Authorization: `Bearer ${jwt}` } },
      });
      const { data, error } = await userClient.auth.getUser(jwt);
      if (error || !data.user) {
        return null;
      }
      return { id: data.user.id, email: data.user.email };
    },

    async lookupActiveModel(modelId: string): Promise<AiModelRecord | null> {
      const { data, error } = await adminClient
        .from("ai_models")
        .select(
          "id, display_name, provider, upstream_model, credit_cost, supports_tools, is_active",
        )
        .eq("id", modelId)
        .eq("is_active", true)
        .maybeSingle();

      if (error || !data) {
        return null;
      }
      return data as AiModelRecord;
    },

    async deductTurnCredits(
      userId: string,
      requestId: string,
      modelId: string,
    ): Promise<DeductResult> {
      const { data, error } = await adminClient.rpc("deduct_turn_credits", {
        p_user_id: userId,
        p_request_id: requestId,
        p_model_id: modelId,
      });
      if (error) {
        throw new Error(`deduct_turn_credits RPC failed: ${error.message}`);
      }
      const row = Array.isArray(data) ? data[0] : data;
      if (!row) {
        throw new Error("deduct_turn_credits returned empty result");
      }
      return row as DeductResult;
    },

    async refundTurnCredits(
      userId: string,
      requestId: string,
      reason: string,
    ): Promise<RefundResult> {
      const { data, error } = await adminClient.rpc("refund_turn_credits", {
        p_user_id: userId,
        p_request_id: requestId,
        p_reason: reason,
      });
      if (error) {
        throw new Error(`refund_turn_credits RPC failed: ${error.message}`);
      }
      const row = Array.isArray(data) ? data[0] : data;
      return (row ?? { refunded: false, balance_after: 0 }) as RefundResult;
    },

    getEnv(key: string) {
      return Deno.env.get(key);
    },

    fetchUpstream: fetch,
  };
}

Deno.serve((req: Request) => {
  return handleProxyRequest(req, buildDependencies());
});
