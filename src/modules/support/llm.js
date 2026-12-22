// Talks to Gemini through its OpenAI-compatible chat API. Plain fetch, no SDK.
export function createLlm({ apiKey, baseUrl, model, timeoutMs = 10_000 }) {
  if (!apiKey) return null;

  return async function chat({ messages, tools }) {
    const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model, messages, tools, tool_choice: 'auto', reasoning_effort: 'low' }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`LLM answered ${res.status}`);
    const body = await res.json();
    const message = body.choices?.[0]?.message;
    if (!message) throw new Error('LLM sent no message');
    return message;
  };
}
