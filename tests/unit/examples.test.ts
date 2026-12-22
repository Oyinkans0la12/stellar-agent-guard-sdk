/**
 * Unit tests verifying runnable framework adapter examples in examples/ directory.
 *
 * Ensures no dead code in documentation/examples, matching evidence culture.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runLangChainExample } from "../../examples/langchain.ts";
import { runElizaOSExample } from "../../examples/elizaos.ts";
import { runMcpExample } from "../../examples/mcp.ts";
import { runVercelAiExample } from "../../examples/vercelai.ts";
import { GuardBlockedError } from "../../src/reasons.ts";
import { validateGuardPolicy } from "../../src/policy.ts";
import {
  HARNESS_GUARD,
  TEST_POLICY,
  createCaptureLogger,
  createFakeTransport,
} from "./example-harness.ts";

/** Fail the test if the example tries to make a real network call. */
async function withoutNetwork<T>(run: () => Promise<T>): Promise<T> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new Error("example test made a network call");
  }) as typeof fetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

describe("runnable framework adapter examples", () => {
  it("exposes a valid test policy and a capture logger from the shared harness", () => {
    assert.deepEqual(validateGuardPolicy(TEST_POLICY, HARNESS_GUARD), []);
    const logger = createCaptureLogger();
    logger.error("blocked hook failed", new Error("boom"));
    assert.equal(logger.entries.length, 1);
    assert.equal(logger.entries[0]!.level, "error");
    assert.equal(logger.entries[0]!.message, "blocked hook failed");
    logger.clear();
    assert.equal(logger.entries.length, 0);
  });

  it("executes LangChain middleware example with allowed and blocked runs", async () => {
    const transport = createFakeTransport();
    const res = await withoutNetwork(() => runLangChainExample(transport.server));
    assert.ok(transport.calls.length > 0, "the example must use the fake transport");

    // Run 1: Allowed
    assert.equal(res.allowedToolRan, true, "allowed tool body should execute");
    assert.deepEqual(res.allowedResult, { content: '{"success":true,"transferred":"50"}' });

    // Run 2: Blocked
    assert.equal(res.blockedToolRan, false, "blocked tool body must never execute");
    assert.ok("status" in res.blockedResult && res.blockedResult.status === "error");
    const content = (res.blockedResult as { content: string }).content;
    assert.match(content, /stellar-agent-guard blocked 'transfer_tokens': recipient_not_allowed/);
    assert.match(content, /No transaction was submitted, so nothing was spent and no fee was paid/);

    // Decisions observed
    assert.equal(res.decisionsObserved.length, 2);
    assert.equal(res.decisionsObserved[0]!.kind, "admissible");
    assert.equal(res.decisionsObserved[1]!.kind, "blocked");

    // Operator alerting: the onBlocked hook fires once with the shared payload
    assert.equal(res.blockedInfos.length, 1);
    assert.equal(res.blockedInfos[0]!.adapter, "langchain");
    assert.equal(res.blockedInfos[0]!.kind, "blocked");
    assert.equal(res.blockedInfos[0]!.reason, "recipient_not_allowed");
    assert.equal(res.blockedInfos[0]!.call?.fn, "transfer");
    assert.match(res.blockedInfos[0]!.explanation, /recipient/i);
  });

  it("executes ElizaOS validator example with allowed and blocked runs", async () => {
    const transport = createFakeTransport({ blockedRecipientReason: "per_tx_cap_exceeded" });
    const res = await withoutNetwork(() => runElizaOSExample(transport.server));
    assert.ok(transport.calls.length > 0, "the example must use the fake transport");

    // Base validate was consulted for both runs
    assert.equal(res.baseValidateRan, 2);

    // Run 1: Allowed
    assert.equal(
      res.allowedDirectVerdict,
      true,
      "direct validator must return true for allowed state",
    );
    assert.equal(res.allowedVerdict, true, "allowed action must validate to true");

    // Run 2: Blocked
    assert.equal(res.blockedVerdict, false, "blocked action must validate to false");
    assert.equal(res.blockedDecisions.length, 1);
    assert.equal(res.blockedDecisions[0]!.adapter, "elizaos");
    assert.equal(res.blockedDecisions[0]!.kind, "blocked");
    if (res.blockedDecisions[0]!.kind === "blocked") {
      assert.equal(res.blockedDecisions[0]!.reason, "per_tx_cap_exceeded");
      assert.match(
        res.blockedDecisions[0]!.explanation,
        /exceeds the policy's per-transaction cap/,
      );
    }
    assert.equal(res.blockedDecisions[0]!.call?.fn, "transfer");
  });

  it("executes the MCP adapter example at both boundaries", async () => {
    const transport = createFakeTransport();
    const res = await withoutNetwork(() => runMcpExample(transport.server));
    assert.ok(transport.calls.length > 0, "the example must use the fake transport");

    // Run 1: Allowed — the registered handler runs.
    assert.equal(res.allowedHandlerRan, true);
    assert.equal(res.allowedResult.content[0]?.text, "transferred");

    // Run 2: Blocked — the handler never runs, the client gets an error result.
    assert.equal(res.blockedHandlerRan, false);
    assert.ok("isError" in res.blockedResult && res.blockedResult.isError === true);
    assert.match(res.blockedResult.content[0]?.text ?? "", /recipient_not_allowed/);

    // Operator alerting through the shared hook.
    assert.equal(res.blockedInfos.length, 1);
    assert.equal(res.blockedInfos[0]!.adapter, "mcp");
    assert.equal(res.blockedInfos[0]!.reason, "recipient_not_allowed");

    // Client boundary: refused before the request was sent.
    assert.equal(res.requestSent, false);
    assert.ok("isError" in res.clientResult && res.clientResult.isError === true);
  });

  it("executes Vercel AI SDK adapter example with allowed and blocked runs", async () => {
    const transport = createFakeTransport();
    const res = await withoutNetwork(() => runVercelAiExample(transport.server));
    assert.ok(transport.calls.length > 0, "the example must use the fake transport");

    // Run 1: Allowed — wrapped tool execute runs.
    assert.equal(res.allowedToolRan, true, "allowed tool body should execute");
    assert.deepEqual(res.allowedResult, {
      success: true,
      recipient: "GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ",
      amount: "50",
    });

    // Run 2: Blocked — tool execute must never run; throws GuardBlockedError.
    assert.equal(res.blockedToolRan, false, "blocked tool body must never execute");
    assert.ok(
      res.blockedError instanceof GuardBlockedError,
      "must throw GuardBlockedError on refusal",
    );
    assert.equal(res.blockedError.reason, "recipient_not_allowed");
    assert.equal(res.blockedError.stage, "preflight");
    assert.match(res.blockedError.message, /recipient_not_allowed/);

    // Decisions observed through onDecision hook.
    assert.equal(res.decisionsObserved.length, 2);
    assert.equal(res.decisionsObserved[0]!.kind, "admissible");
    assert.equal(res.decisionsObserved[1]!.kind, "blocked");
  });
});
