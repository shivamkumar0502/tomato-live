// Finds a Gemini model that answers fast enough for support, using your key.
//
//   node --env-file=.env scripts/ai-check.js
//
// Lists the models your key can use, then times one tool call on each "flash"
// model (up to 6) at two thinking levels. Uses about 12 requests of your free quota.
import { createLlm } from '../src/modules/support/llm.js';

const apiKey = process.env.GEMINI_API_KEY;
if (!apiKey) throw new Error('Put GEMINI_API_KEY in .env first');
const baseUrl = (process.env.GEMINI_BASE_URL ?? 'https://generativelanguage.googleapis.com/v1beta/openai/').replace(/\/+$/, '');

const res = await fetch(`${baseUrl}/models`, { headers: { Authorization: `Bearer ${apiKey}` } });
if (!res.ok) throw new Error(`could not list models: ${res.status} ${(await res.text()).slice(0, 200)}`);
const all = (await res.json()).data.map((m) => m.id.replace(/^models\//, ''));
const candidates = all
  .filter((id) => /flash/i.test(id) && !/(image|audio|tts|live|embed|preview-\d)/i.test(id))
  .slice(0, 6);
console.log(`your key can use ${all.length} models. Testing: ${candidates.join(', ')}\n`);

const tools = [{
  type: 'function',
  function: { name: 'get_order_status', description: 'Current status of the order.', parameters: { type: 'object', properties: {} } },
}];
const messages = [{ role: 'user', content: 'Where is my order? Use the tool.' }];
const good = [];

for (const model of candidates) {
  for (const effort of ['minimal', 'low']) {
    const chat = createLlm({ apiKey, baseUrl, model, reasoningEffort: effort, timeoutMs: 15_000 });
    const started = Date.now();
    let result;
    try {
      const message = await chat({ messages, tools });
      const ms = Date.now() - started;
      const called = message.tool_calls?.length > 0;
      result = called ? `OK, called the tool` : 'answered without the tool';
      if (called) good.push({ model, effort, ms });
    } catch (err) {
      result = `FAILED: ${err.message.split('\n')[0].slice(0, 70)}`;
      const reason = /"message": "([^"]+)/.exec(err.message)?.[1];
      if (reason) result += ` (${reason.slice(0, 60)})`;
    }
    console.log(`${model.padEnd(32)} ${effort.padEnd(8)} ${String(Date.now() - started).padStart(6)} ms  ${result}`);
  }
}

good.sort((a, b) => a.ms - b.ms);
console.log(good.length
  ? `\nFastest: GEMINI_MODEL=${good[0].model} GEMINI_REASONING=${good[0].effort} (${good[0].ms} ms per call; support makes two)`
  : '\nNo model answered with a tool call. Try again in a few minutes.');
