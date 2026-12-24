import Anthropic from '@anthropic-ai/sdk';
import { budgetedProvider, estimateTokens, recordUsage } from './aiBudget.mjs';

// One writing call (a system prompt and one user message) to whichever provider chatProvider()
// picked. Returns { text, cutOff } or null when the call failed. `json` asks for a JSON object; `schema` (Claude only)
// holds the answer to that JSON schema (structured output), so it can't be prose.
// `retries` 0 keeps a call inside its timeout (a retry after a timeout would double it).
// `onText` (Claude only) streams the answer: it gets each piece of text as it is written.
// Inside an AI budget (aiBudget.mjs run()) the call uses that budget's model and its tokens are written down.
export async function aiChat(asked, { system, user, maxTokens, json = false, schema = null, timeoutMs = 30000, retries = 1, fetchImpl = globalThis.fetch, onText = null, signal = null, effort = 'low' }) {
  if (signal?.aborted) return null; // the caller already gave up (the student left): nothing is started or paid for
  const provider = budgetedProvider(asked);
  if (!provider?.key) return null;
  if (provider.name === 'anthropic') return claude(provider, { system, user, maxTokens, json, schema, timeoutMs, retries, fetchImpl, onText, signal, effort });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const stop = () => controller.abort();
  signal?.addEventListener?.('abort', stop, { once: true }); // the caller gave up (the student left)
  try {
    const response = await fetchImpl(`${provider.base}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${provider.key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: provider.chatModel, temperature: 0.2, max_tokens: maxTokens,
        ...(json ? { response_format: { type: 'json_object' } } : {}),
        // Groq's gpt-oss reasons before answering and that counts against max_tokens.
        ...(provider.name === 'groq' ? { reasoning_effort: 'low' } : {}),
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      console.error('AI call failed', response.status, (await response.text().catch(() => '')).slice(0, 300));
      return null;
    }
    const data = await response.json();
    const choice = data?.choices?.[0];
    await recordUsage({ model: provider.chatModel, prompt: data?.usage?.prompt_tokens || 0, completion: data?.usage?.completion_tokens || 0, cached: data?.usage?.prompt_tokens_details?.cached_tokens || 0 });
    return { text: choice?.message?.content || '', cutOff: choice?.finish_reason === 'length' };
  } catch (error) {
    console.error('AI call failed', error?.name || error);
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', stop);
  }
}

// Claude thinks before it answers and the thinking counts against max_tokens, so the budget
// gets headroom. Most are short writing jobs: low effort (a visual's plan asks for medium). No server-side `fallbacks`: its
// targets are Opus models only, which Classroom never uses.
const THINKING_HEADROOM = 4000;

async function claude(provider, { system, user, maxTokens, json, schema = null, timeoutMs, retries, fetchImpl, onText, signal, effort = 'low' }) {
  const client = new Anthropic({ apiKey: provider.key, fetch: fetchImpl, timeout: timeoutMs, maxRetries: retries });
  const body = {
    model: provider.chatModel,
    max_tokens: maxTokens + THINKING_HEADROOM,
    output_config: { effort: ['low', 'medium', 'high'].includes(effort) ? effort : 'low', ...(schema ? { format: { type: 'json_schema', schema } } : {}) },
    // As a text block: the API can refuse a plain-string system prompt ("Input should be a valid array").
    system: [{ type: 'text', text: json ? `${system}\n\nRespond with only the JSON object: no code fences and no other text.` : system }],
    messages: [{ role: 'user', content: user }],
  };
  // The whole answer, streamed or not, ends by the timeout (the client's own timeout only covers the wait for it to start).
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const stop = () => controller.abort();
  signal?.addEventListener?.('abort', stop, { once: true }); // the caller gave up (the student left)
  const started = Date.now();
  let stream = null;
  try {
    let message;
    if (onText) {
      stream = client.beta.messages.stream(body, { signal: controller.signal });
      stream.on('text', delta => { try { onText(delta); } catch { /* a listener's error never stops the answer */ } });
      message = await stream.finalMessage();
    } else {
      message = await client.beta.messages.create(body, { signal: controller.signal });
    }
    await recordUsage({ model: body.model, prompt: (message.usage?.input_tokens || 0) + (message.usage?.cache_read_input_tokens || 0), cached: message.usage?.cache_read_input_tokens || 0, completion: message.usage?.output_tokens || 0 });
    if (message.stop_reason === 'refusal') return null;
    const text = message.content.filter(block => block.type === 'text').map(block => block.text).join('').trim();
    return { text: json ? text.replace(/^```(?:json)?\s*|\s*```$/g, '') : text, cutOff: message.stop_reason === 'max_tokens', usage: message.usage ? { output: message.usage.output_tokens, input: message.usage.input_tokens } : null };
  } catch (error) {
    // Stopped, timed out or cut off part way: what was written until then is still paid for. Claude says what it read when
    // it starts to answer; the rest is an estimate.
    const read = stream?.currentMessage?.usage;
    if (controller.signal.aborted || read) {
      const { prompt, completion } = estimateTokens({ chars: system.length + user.length, ms: Date.now() - started, maxTokens: body.max_tokens });
      const cached = read?.cache_read_input_tokens || 0;
      await recordUsage({ model: body.model, prompt: read ? (read.input_tokens || 0) + cached : prompt, cached, completion });
    }
    if (error instanceof Anthropic.APIError) console.error('Claude call failed', error.status, String(error.message).slice(0, 300));
    else console.error('Claude call failed', error?.name || error);
    // A schema the API refuses (too complex to compile, or a keyword it doesn't take) never means no answer: the same
    // call once more without it, in the time left. The caller reads the JSON out of the reply itself.
    const left = timeoutMs - (Date.now() - started);
    if (schema && error instanceof Anthropic.APIError && error.status === 400 && /schema/i.test(String(error.message)) && left > 3000 && !signal?.aborted) {
      return claude(provider, { system, user, maxTokens, json, schema: null, timeoutMs: left, retries, fetchImpl, onText, signal, effort });
    }
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', stop);
  }
}
