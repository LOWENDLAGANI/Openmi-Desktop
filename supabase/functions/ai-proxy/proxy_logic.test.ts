import test from "node:test";
import assert from "node:assert/strict";
import {
  handleProxyRequest,
  type AiModelRecord,
  type ProxyDependencies,
} from "./proxy_logic.ts";

const DEEPSEEK_MODEL: AiModelRecord = {
  id: "deepseek-chat",
  display_name: "DeepSeek V3",
  provider: "deepseek",
  upstream_model: "deepseek-chat",
  credit_cost: 3,
  supports_tools: true,
  is_active: true,
};

const OPENROUTER_MODEL: AiModelRecord = {
  id: "claude-sonnet-4",
  display_name: "Claude Sonnet 4",
  provider: "openrouter",
  upstream_model: "anthropic/claude-sonnet-4",
  credit_cost: 3,
  supports_tools: true,
  is_active: true,
};

function makeRequest(
  body: unknown,
  token: string | null = "valid-jwt",
  method = "POST",
): Request {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  return new Request("https://example.supabase.co/functions/v1/ai-proxy", {
    method,
    headers,
    body: method === "POST" ? JSON.stringify(body) : undefined,
  });
}

function makeDeps(overrides: Partial<ProxyDependencies> = {}) {
  const calls = {
    deducted: 0,
    refunded: 0,
    refundReasons: [] as string[],
    upstreamRequests: [] as { url: string; init: RequestInit | undefined }[],
  };

  let balance = 6;

  const deps: ProxyDependencies = {
    async verifyUser(jwt) {
      return jwt === "valid-jwt" ? { id: "user-123", email: "dev@openmi.app" } : null;
    },
    async lookupActiveModel(modelId) {
      if (modelId === "deepseek-chat") return DEEPSEEK_MODEL;
      if (modelId === "claude-sonnet-4") return OPENROUTER_MODEL;
      return null;
    },
    async deductTurnCredits(_userId, _requestId, _modelId) {
      calls.deducted++;
      if (balance < 3) {
        return {
          ok: false,
          error_code: "insufficient_credits",
          balance_after: balance,
          tier: "free",
          daily_allowance: 6,
          daily_granted: 6,
          next_grant_at: "2026-11-26T00:00:00Z",
        };
      }
      balance -= 3;
      return {
        ok: true,
        error_code: null,
        balance_after: balance,
        tier: "free",
        daily_allowance: 6,
        daily_granted: 6,
        next_grant_at: "2026-11-26T00:00:00Z",
      };
    },
    async refundTurnCredits(_userId, _requestId, reason) {
      calls.refunded++;
      calls.refundReasons.push(reason);
      balance += 3;
      return { refunded: true, balance_after: balance };
    },
    getEnv(key) {
      if (key === "DEEPSEEK_API_KEY") return "sk-deepseek-server-secret";
      if (key === "OPENROUTER_API_KEY") return "sk-openrouter-server-secret";
      return undefined;
    },
    async fetchUpstream(input, init) {
      const url = typeof input === "string" ? input : input.toString();
      calls.upstreamRequests.push({ url, init });
      const enc = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            enc.encode('data: {"choices":[{"delta":{"content":"hello "}}]}\n\n'),
          );
          controller.enqueue(
            enc.encode('data: {"choices":[{"delta":{"content":"openmi"}}]}\n\n'),
          );
          controller.enqueue(enc.encode("data: [DONE]\n\n"));
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    },
    generateRequestId: () => "11111111-1111-4111-8111-111111111111",
    ...overrides,
  };

  return { deps, calls, getBalance: () => balance, setBalance: (b: number) => (balance = b) };
}

test("rejects missing or invalid JWT with 401 and zero deduction", async () => {
  const { deps, calls } = makeDeps();

  const missingResp = await handleProxyRequest(
    makeRequest({ model: "deepseek-chat", messages: [{ role: "user", content: "hi" }] }, null),
    deps,
  );
  assert.equal(missingResp.status, 401);
  assert.equal(calls.deducted, 0);

  const badResp = await handleProxyRequest(
    makeRequest(
      { model: "deepseek-chat", messages: [{ role: "user", content: "hi" }] },
      "expired-jwt",
    ),
    deps,
  );
  assert.equal(badResp.status, 401);
  assert.equal(calls.deducted, 0);
});

test("rejects unknown/inactive model with 400 before touching credits", async () => {
  const { deps, calls } = makeDeps();
  const resp = await handleProxyRequest(
    makeRequest({ model: "nonexistent-model", messages: [{ role: "user", content: "hi" }] }),
    deps,
  );
  assert.equal(resp.status, 400);
  assert.equal(calls.deducted, 0);
});

test("returns 402 with next_grant_at when balance < 3 Credits", async () => {
  const { deps, setBalance, calls } = makeDeps();
  setBalance(2);

  const resp = await handleProxyRequest(
    makeRequest({ model: "deepseek-chat", messages: [{ role: "user", content: "hi" }] }),
    deps,
  );
  assert.equal(resp.status, 402);
  const payload = (await resp.json()) as Record<string, unknown>;
  assert.equal(payload.error, "insufficient_credits");
  assert.equal(payload.required, 3);
  assert.equal(payload.balance, 2);
  assert.equal(calls.upstreamRequests.length, 0);
  assert.equal(calls.refunded, 0);
});

test("routes DeepSeek model with server DEEPSEEK_API_KEY, deducts 3 Credits, and streams SSE", async () => {
  const { deps, calls, getBalance } = makeDeps();
  const resp = await handleProxyRequest(
    makeRequest({ model: "deepseek-chat", messages: [{ role: "user", content: "hi" }] }),
    deps,
  );

  assert.equal(resp.status, 200);
  assert.equal(resp.headers.get("X-Openmi-Credits-Remaining"), "3");
  assert.equal(getBalance(), 3);
  assert.equal(calls.deducted, 1);
  assert.equal(calls.refunded, 0);
  assert.equal(calls.upstreamRequests.length, 1);
  assert.equal(
    calls.upstreamRequests[0].url,
    "https://api.deepseek.com/chat/completions",
  );
  const authHeader = (calls.upstreamRequests[0].init?.headers as Record<string, string>)
    .Authorization;
  assert.equal(authHeader, "Bearer sk-deepseek-server-secret");

  const sseBody = await resp.text();
  assert.match(sseBody, /hello /);
  assert.match(sseBody, /\[DONE\]/);
});

test("routes OpenRouter model with server OPENROUTER_API_KEY and upstream_model slug", async () => {
  const { deps, calls, getBalance } = makeDeps();
  const resp = await handleProxyRequest(
    makeRequest({ model: "claude-sonnet-4", messages: [{ role: "user", content: "hi" }] }),
    deps,
  );

  assert.equal(resp.status, 200);
  assert.equal(getBalance(), 3);
  assert.equal(
    calls.upstreamRequests[0].url,
    "https://openrouter.ai/api/v1/chat/completions",
  );
  const sentBody = JSON.parse(calls.upstreamRequests[0].init?.body as string);
  assert.equal(sentBody.model, "anthropic/claude-sonnet-4");
  assert.equal(sentBody.stream, true);
});

test("auto-refunds 3 Credits when upstream returns HTTP 500 before streaming starts", async () => {
  const { deps, calls, getBalance } = makeDeps({
    async fetchUpstream() {
      return new Response("upstream overloaded", { status: 500 });
    },
  });

  const resp = await handleProxyRequest(
    makeRequest({ model: "deepseek-chat", messages: [{ role: "user", content: "hi" }] }),
    deps,
  );

  assert.equal(resp.status, 502);
  const payload = (await resp.json()) as Record<string, unknown>;
  assert.equal(payload.refunded, true);
  assert.equal(payload.balance, 6);
  assert.equal(getBalance(), 6);
  assert.equal(calls.deducted, 1);
  assert.equal(calls.refunded, 1);
});

test("auto-refunds 3 Credits when upstream fetch throws network error", async () => {
  const { deps, calls, getBalance } = makeDeps({
    async fetchUpstream() {
      throw new Error("ECONNREFUSED");
    },
  });

  const resp = await handleProxyRequest(
    makeRequest({ model: "deepseek-chat", messages: [{ role: "user", content: "hi" }] }),
    deps,
  );

  assert.equal(resp.status, 502);
  const payload = (await resp.json()) as Record<string, unknown>;
  assert.equal(payload.refunded, true);
  assert.equal(getBalance(), 6);
  assert.equal(calls.refunded, 1);
});

test("auto-refunds 3 Credits when upstream stream errors before first chunk", async () => {
  const { deps, calls, getBalance } = makeDeps({
    async fetchUpstream() {
      const broken = new ReadableStream<Uint8Array>({
        pull() {
          throw new Error("socket reset before first byte");
        },
      });
      return new Response(broken, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    },
  });

  const resp = await handleProxyRequest(
    makeRequest({ model: "deepseek-chat", messages: [{ role: "user", content: "hi" }] }),
    deps,
  );

  assert.equal(resp.status, 502);
  const payload = (await resp.json()) as Record<string, unknown>;
  assert.equal(payload.refunded, true);
  assert.equal(getBalance(), 6);
  assert.equal(calls.refunded, 1);
});
