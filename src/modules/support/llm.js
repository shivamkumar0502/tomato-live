// Talks to Gemini through its OpenAI-compatible chat API. Plain fetch, no SDK.
//
// reasoningEffort: how long the model "thinks" before answering. Our questions are
// simple, so "minimal" keeps answers fast; more thinking made calls take over 10 s.
export function createLlm({ apiKey, baseUrl, model, reasoningEffort = 'minimal', timeoutMs = 6000 }) {
  if (!apiKey) return null;

  return async function chat({ messages, tools, deadline = Date.now() + timeoutMs }) {
    const started = Date.now();
    const wait = Math.min(timeoutMs, deadline - started);
    if (wait <= 0) throw new Error('no time left for another AI call');
    const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model, messages, tools, tool_choice: 'auto', reasoning_effort: reasoningEffort }),
      signal: AbortSignal.timeout(wait),
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 300);
      throw new Error(`LLM answered ${res.status} after ${Date.now() - started} ms: ${detail}`);
    }
    const body = await res.json();
    const message = body.choices?.[0]?.message;
    if (!message) throw new Error('LLM sent no message');
    return message;
  };
}
