import { describe, expect, it, vi } from "vitest";
import { parseProtocolResponse } from "../smfta/server/engine/adapters";
import { streamGeminiChat } from "../smfta/server/services/geminiService";

describe("provider answer boundary", () => {
  it("never turns Gemini thought-only output into an answer", () => {
    const response = parseProtocolResponse("gemini_native", {
      candidates: [
        { finishReason: "MAX_TOKENS", content: { parts: [{ text: "Internal", thought: true }] } },
      ],
    });
    expect(response).toMatchObject({ text: "", thinking: "Internal", stopReason: "length" });
  });

  it("handles Gemini blocking a prompt before generating a candidate", () => {
    expect(
      parseProtocolResponse("gemini_native", {
        candidates: [],
        promptFeedback: { blockReason: "SAFETY" },
      }),
    ).toMatchObject({ text: "", stopReason: "content_filter" });
  });

  it("keeps compatible provider reasoning separate from the final answer", () => {
    expect(
      parseProtocolResponse("openai_compatible", {
        choices: [{ message: { reasoning_content: "Internal" } }],
      }),
    ).toMatchObject({ text: "", thinking: "Internal" });
  });

  it("sends image-only turns to direct server Gemini and streams the answer", async () => {
    // Keyless V1 image turns go to the server Gemini key via geminiService
    // (no gateway): the image rides as Gemini inlineData, and the smfta-flash
    // alias resolves to gemini-3.1-flash-lite. The Gemini SDK uses the
    // global fetch, so stub it and answer with a real Gemini SSE payload.
    vi.stubEnv("GEMINI_API_KEY", "test-key");
    try {
      const emitDelta = vi.fn();
      const fetchImpl = vi.fn<typeof fetch>(async (url, init) => {
        void url;
        return new Response(
          'data: {"candidates":[{"content":{"parts":[{"text":"An image"}]},"finishReason":"STOP"}]}\n\n',
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      });
      vi.stubGlobal("fetch", fetchImpl);
      try {
        await expect(
          streamGeminiChat({
            model: "smfta-flash",
            systemInstruction: "",
            history: [{ role: "user", content: "", imgs: [{ mime: "image/png", data: "YWJj" }] }],
            signal: new AbortController().signal,
            onDelta: emitDelta,
          }),
        ).resolves.toMatchObject({ ok: true, modelUsed: "gemini-3.1-flash-lite" });
      } finally {
        vi.unstubAllGlobals();
      }
      const requestUrl = String(fetchImpl.mock.calls[0][0]);
      expect(requestUrl).toContain("models/gemini-3.1-flash-lite:streamGenerateContent");
      const sentBody = JSON.parse(String(fetchImpl.mock.calls[0][1]?.body));
      expect(sentBody.contents[0].parts).toContainEqual({
        inlineData: { mimeType: "image/png", data: "YWJj" },
      });
      expect(emitDelta).toHaveBeenCalledWith("An image");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

it("streams an answer without thinking events for the minimal chat client", async () => {
  const { dispatchToLegacyApp } = await import("../smfta/server/runtime/dispatch");
  const response = await dispatchToLegacyApp(
    new Request("http://localhost:3000/api/chat/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: [{ role: "user", text: "তুমি কে এবং তোমাকে কে তৈরি করেছে?" }],
        provider: "smfta_cloud",
        externalModel: "smfta-v2-pro",
        thinkingMode: "high",
        includeThinkingDetails: false,
      }),
    }),
  );
  expect(response.status).toBe(200);
  const events = await response.text();
  expect(events).toContain('"type":"text"');
  expect(events).toContain('"type":"done"');
  expect(events).not.toContain('"type":"thinking"');
});
