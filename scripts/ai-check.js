// Times real Gemini calls with your key, to pick a model and thinking level.
//
//   node --env-file=.env scripts/ai-check.js
//   GEMINI_MODEL=some-other-model node --env-file=.env scripts/ai-check.js
//
// Uses a few requests of your free quota. Prints no key.
import { createLlm } from '../src/modules/support/llm.js';

const apiKey = process.env.GEMINI_API_KEY;
if (!apiKey) throw new Error('Put GEMINI_API_KEY in .env first');
const model = process.env.GEMINI_MODEL ?? 'gemini-3.8-flash';
const baseUrl = process.env.GEMINI_BASE_URL ?? 'https://generativelanguage.googleapis.com/v1beta/openai/';

const tools = [{
  type: 'function',
  function: { name: 'get_order_status', description: 'Current status of the order.', parameters: { type: 'object', properties: {} } },
}];
const question = [{ role: 'user', content: 'Where is my order? Use the tool.' }];

console.log(`model ${model}\n`);
for (const effort of ['minimal', 'low']) {
  const chat = createLlm({ apiKey, baseUrl, model, reasoningEffort: effort, timeoutMs: 30_000 });
  for (const [label, run] of [
    ['plain answer', () => chat({ messages: [{ role: 'user', content: 'Reply with one word: hi' }] })],
    ['tool call', () => chat({ messages: question, tools })],
  ]) {
    const started = Date.now();
    try {
      const message = await run();
      const got = message.tool_calls?.length ? `called ${message.tool_calls[0].function.name}` : JSON.stringify(message.content).slice(0, 40);
      console.log(`reasoning ${effort.padEnd(7)} ${label.padEnd(12)} ${String(Date.now() - started).padStart(6)} ms  ${got}`);
    } catch (err) {
      console.log(`reasoning ${effort.padEnd(7)} ${label.padEnd(12)} ${String(Date.now() - started).padStart(6)} ms  FAILED: ${err.message}`);
    }
  }
}
console.log('\nFor support, both calls together must stay well under 8000 ms.');
