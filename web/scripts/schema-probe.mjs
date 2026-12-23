// Run: ANTHROPIC_API_KEY=... node web/scripts/schema-probe.mjs
// One tiny real call per structured-output schema the visuals send, on each model that may send it, before a paid eval:
// a schema the API won't compile fails here for well under a cent, not in the eval. Exits 1 if any call is refused.
import Anthropic from '@anthropic-ai/sdk';
import { ADD_SCHEMA, REPAIR_SCHEMA } from '../lib/server/claudeVisual.mjs';
import { chatProvider } from '../lib/server/aiProvider.mjs';
import { LIGHT_MODEL } from '../lib/server/aiBudget.mjs';

const provider = chatProvider(process.env);
if (provider.name !== 'anthropic') { console.error('No ANTHROPIC_API_KEY: nothing checked.'); process.exit(1); }
const client = new Anthropic({ apiKey: provider.key, maxRetries: 1 });
let failed = 0;
for (const model of [...new Set([provider.chatModel, LIGHT_MODEL])]) {
  for (const [name, schema] of Object.entries({ ADD_SCHEMA, REPAIR_SCHEMA })) {
    try {
      const made = await client.beta.messages.create({
        model, max_tokens: 400, output_config: { effort: 'low', format: { type: 'json_schema', schema } },
        messages: [{ role: 'user', content: 'Reply with an empty list.' }],
      });
      const text = made.content.filter(block => block.type === 'text').map(block => block.text).join('');
      JSON.parse(text);
      console.log(`ok   ${name} on ${model} (${made.usage.input_tokens} in, ${made.usage.output_tokens} out)`);
    } catch (error) {
      failed += 1;
      console.log(`FAIL ${name} on ${model}: ${error?.status || ''} ${String(error?.message || error).slice(0, 200)}`);
    }
  }
}
if (failed) { console.log(`${failed} schema check(s) failed: stop here, nothing else was run.`); process.exit(1); }
console.log('Every schema compiles.');
