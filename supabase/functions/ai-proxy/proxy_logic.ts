/**
 * Openmi Desktop — Managed AI Streaming Proxy Core Logic (Zero BYOK)
 *
 * Flow (strictly enforced server-side):
 *   1. Verify Supabase JWT
 *   2. Look up active model in `public.ai_models`
 *   3. Atomically run hourly pass grant check + verify balance >= 3 + deduct 3 Credits
 *   4. Stream SSE from DeepSeek or OpenRouter using server-only API keys
 *   5. Auto-refund 3 Credits if upstream fails before streaming starts
 */

export type AiProvider = "deepseek" | "openrouter";

export interface AiModelRecord {
  id: string;
  display_name: string;
  provider: AiProvider;
  upstream_model: string;
  credit_cost: number;
  supports_tools: boolean;
  is_active: boolean;
}

export interface DeductResult {
  ok: boolean;
  error_code: string | null;
  balance_after: number;
  tier: string;
  daily_allowance: number;
  daily_granted: number;
  next_grant_at: string;
}

export interface RefundResult {
  refunded: boolean;
  balance_after: number;
}

export interface AuthenticatedUser {
  id: string;
  email?: string;
}

export interface ProxyDependencies {
  verifyUser(jwt: string): Promise<AuthenticatedUser | null>;
  lookupActiveModel(modelId: string): Promise<AiModelRecord | null>;
  deductTurnCredits(
    userId: string,
    requestId: string,
    modelId: string,
  ): Promise<DeductResult>;
  refundTurnCredits(
    userId: string,
    requestId: string,
    reason: string,
  ): Promise<RefundResult>;
  getEnv(key: string): string | undefined;
  fetchUpstream: typeof fetch;
  generateRequestId?: () => string;
}

export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, accept",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Expose-Headers":
    "x-openmi-request-id, x-openmi-credits-remaining, x-openmi-next-grant-at",
};

const DEEPSEEK_ENDPOINT = "https://api.deepseek.com/chat/completions";
const OPENROUTER_ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";

function jsonResponse(
  status: number,
  body: Record<string, unknown>,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
      ...extraHeaders,
    },
  });
}

function extractBearerToken(req: Request): string | null {
  const auth = req.headers.get("authorization") ?? req.headers.get("Authorization");
  if (!auth) return null;
  const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
  return match ? match[1].trim() : null;
}

interface IncomingProxyBody {
  model?: unknown;
  messages?: unknown;
  tools?: unknown;
  temperature?: unknown;
  max_tokens?: unknown;
}

function resolveUpstreamConfig(
  provider: AiProvider,
  getEnv: (key: string) => string | undefined,
): { url: string; headers: Record<string, string> } | null {
  if (provider === "deepseek") {
    const apiKey = getEnv("DEEPSEEK_API_KEY");
    if (!apiKey) return null;
    return {
      url: getEnv("DEEPSEEK_API_URL") || DEEPSEEK_ENDPOINT,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
    };
  }

  if (provider === "openrouter") {
    const apiKey = getEnv("OPENROUTER_API_KEY");
    if (!apiKey) return null;
    return {
      url: getEnv("OPENROUTER_API_URL") || OPENROUTER_ENDPOINT,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        "HTTP-Referer": getEnv("OPENROUTER_SITE_URL") || "https://openmi.app",
        "X-Title": "Openmi Desktop",
      },
    };
  }

  return null;
}

/**
 * Main proxy handler invoked by Supabase Edge Function `ai-proxy/index.ts`
 * and directly exercised in automated unit tests.
 */
export async function handleProxyRequest(
  req: Request,
  deps: ProxyDependencies,
): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (req.method !== "POST") {
    return jsonResponse(405, {
      error: "method_not_allowed",
      message: "Only POST requests are supported.",
    });
  }

  // 1. Verify Supabase JWT
  const jwt = extractBearerToken(req);
  if (!jwt) {
    return jsonResponse(401, {
      error: "unauthorized",
      message: "Missing Supabase Bearer token.",
    });
  }

  let user: AuthenticatedUser | null = null;
  try {
    user = await deps.verifyUser(jwt);
  } catch (err) {
    return jsonResponse(401, {
      error: "unauthorized",
      message: err instanceof Error ? err.message : "JWT verification failed.",
    });
  }
  if (!user) {
    return jsonResponse(401, {
      error: "unauthorized",
      message: "Invalid or expired Supabase session token.",
    });
  }

  // 2. Parse & validate incoming request body
  let body: IncomingProxyBody;
  try {
    body = (await req.json()) as IncomingProxyBody;
  } catch {
    return jsonResponse(400, {
      error: "invalid_json",
      message: "Request body must be valid JSON.",
    });
  }

  if (typeof body.model !== "string" || body.model.trim().length === 0) {
    return jsonResponse(400, {
      error: "invalid_model",
      message: "Field `model` must be a non-empty string.",
    });
  }

  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    return jsonResponse(400, {
      error: "invalid_messages",
      message: "Field `messages` must be a non-empty array.",
    });
  }

  // 3. Look up dynamic model in `ai_models`
  const model = await deps.lookupActiveModel(body.model.trim());
  if (!model || !model.is_active) {
    return jsonResponse(400, {
      error: "model_unavailable",
      message: `Model '${body.model}' is not available in the Openmi catalog.`,
    });
  }

  // 4. Server-side hourly pass grant check + balance >= 3 + atomic 3-Credit deduction
  const requestId = deps.generateRequestId
    ? deps.generateRequestId()
    : crypto.randomUUID();

  let deduction: DeductResult;
  try {
    deduction = await deps.deductTurnCredits(user.id, requestId, model.id);
  } catch (err) {
    return jsonResponse(500, {
      error: "credit_ledger_error",
      message: err instanceof Error ? err.message : "Credit deduction failed.",
    });
  }

  if (!deduction.ok) {
    return jsonResponse(402, {
      error: deduction.error_code ?? "insufficient_credits",
      message: "Insufficient Credits. Each turn costs 3 Credits.",
      required: 3,
      balance: deduction.balance_after,
      tier: deduction.tier,
      daily_allowance: deduction.daily_allowance,
      daily_granted: deduction.daily_granted,
      next_grant_at: deduction.next_grant_at,
    });
  }

  // Helper to auto-refund 3 Credits if anything fails before streaming starts
  const refundBeforeStream = async (reason: string): Promise<RefundResult> => {
    try {
      return await deps.refundTurnCredits(user.id, requestId, reason);
    } catch {
      return { refunded: false, balance_after: deduction.balance_after };
    }
  };

  // 5. Resolve server-only provider credentials (DeepSeek or OpenRouter)
  const upstream = resolveUpstreamConfig(model.provider, deps.getEnv);
  if (!upstream) {
    const refund = await refundBeforeStream(
      `Server API key missing for provider '${model.provider}'`,
    );
    return jsonResponse(503, {
      error: "provider_not_configured",
      message: `Upstream provider '${model.provider}' is not configured on the server.`,
      refunded: refund.refunded,
      balance: refund.balance_after,
    });
  }

  // Build upstream OpenAI-compatible payload (never forward arbitrary untrusted auth headers)
  const upstreamPayload: Record<string, unknown> = {
    model: model.upstream_model,
    messages: body.messages,
    stream: true,
  };
  if (model.supports_tools && Array.isArray(body.tools) && body.tools.length > 0) {
    upstreamPayload.tools = body.tools;
  }
  if (typeof body.temperature === "number") {
    upstreamPayload.temperature = body.temperature;
  }
  if (typeof body.max_tokens === "number") {
    upstreamPayload.max_tokens = body.max_tokens;
  }

  // 6. Send streaming request to upstream provider
  let upstreamResp: Response;
  try {
    upstreamResp = await deps.fetchUpstream(upstream.url, {
      method: "POST",
      headers: upstream.headers,
      body: JSON.stringify(upstreamPayload),
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Network error";
    const refund = await refundBeforeStream(`Upstream fetch error: ${detail}`);
    return jsonResponse(502, {
      error: "upstream_network_error",
      message: "Failed to reach upstream AI provider; 3 Credits were refunded.",
      detail,
      refunded: refund.refunded,
      balance: refund.balance_after,
    });
  }

  if (!upstreamResp.ok || !upstreamResp.body) {
    const errBody = await upstreamResp.text().catch(() => "");
    const status = upstreamResp.status;
    const refund = await refundBeforeStream(
      `Upstream HTTP ${status}: ${errBody.slice(0, 240)}`,
    );
    const clientStatus = status === 429 ? 429 : 502;
    return jsonResponse(clientStatus, {
      error: status === 429 ? "upstream_rate_limited" : "upstream_error",
      message: "Upstream AI provider failed before streaming; 3 Credits were refunded.",
      upstream_status: status,
      detail: errBody.slice(0, 500),
      refunded: refund.refunded,
      balance: refund.balance_after,
    });
  }

  // 7. Read the very first chunk BEFORE committing HTTP 200 so a broken upstream stream
  //    that fails immediately still triggers an automatic 3-Credit refund.
  const reader = upstreamResp.body.getReader();
  let firstChunk: Uint8Array | undefined;
  try {
    const first = await reader.read();
    if (first.done || !first.value || first.value.byteLength === 0) {
      const refund = await refundBeforeStream("Upstream closed stream with empty body");
      return jsonResponse(502, {
        error: "upstream_empty_stream",
        message: "Upstream AI provider returned an empty stream; 3 Credits were refunded.",
        refunded: refund.refunded,
        balance: refund.balance_after,
      });
    }
    firstChunk = first.value;
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Stream read failed";
    const refund = await refundBeforeStream(`Upstream pre-stream read error: ${detail}`);
    return jsonResponse(502, {
      error: "upstream_stream_error",
      message: "Upstream AI stream failed before first chunk; 3 Credits were refunded.",
      detail,
      refunded: refund.refunded,
      balance: refund.balance_after,
    });
  }

  // 8. Pipe firstChunk + remaining upstream SSE stream directly to Openmi Desktop
  const sseStream = new ReadableStream<Uint8Array>({
    start(controller) {
      if (firstChunk) {
        controller.enqueue(firstChunk);
      }
    },
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
        } else if (value) {
          controller.enqueue(value);
        }
      } catch (err) {
        controller.error(err);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });

  return new Response(sseStream, {
    status: 200,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Openmi-Request-Id": requestId,
      "X-Openmi-Credits-Remaining": String(deduction.balance_after),
      "X-Openmi-Next-Grant-At": deduction.next_grant_at,
    },
  });
}
