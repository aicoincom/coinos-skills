#!/usr/bin/env node
// node scripts/buzz.mjs <coin|history|market> '<JSON params>'
import { loadEnv } from '../lib/env-loader.mjs';
import { ACTION_NAMES, run } from '../lib/buzz.mjs';

loadEnv();

const [action, json = '{}'] = process.argv.slice(2);
let params = null;
try {
  params = JSON.parse(json);
} catch { /* reported below */ }

let result;
if (!action) {
  result = { ok: false, data: null, error: { code: 'usage', message: `buzz.mjs <${ACTION_NAMES.join('|')}> '<JSON params>'` } };
} else if (!params || typeof params !== 'object') {
  result = { ok: false, data: null, error: { code: 'bad_params', message: 'params must be a JSON object, for example \'{"symbol":"BTC"}\'' } };
} else {
  result = await run(action, params);
}

console.log(JSON.stringify(result, null, 2));
process.exitCode = result.ok ? 0 : 1;
