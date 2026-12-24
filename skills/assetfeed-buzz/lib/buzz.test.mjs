import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { run } from './buzz.mjs';

const env = { ASSETFEED_API_KEY: 'test-key' };

const BTC = { id: 1, symbol: 'BTC', name: 'Bitcoin', average_sentiment: 0.1, opinions_count: 900 };
// The mock is a week that ends the day before yesterday (today is 2026-12-23).
const WEEK = ['15', '16', '17', '18', '19', '20', '21'].map((d) => `2026-12-${d}`);
const MENTIONS = WEEK.map((date, i) => ({ date, value: 1100 + i * 20 }));
const MOOD = WEEK.map((date, i) => ({ date, value: 52 + i }));

const INDEX = {
  as_of: '2026-12-21',
  current: { value: 58, label: 'Neutral', posts: 41250 },
  previous_day: { day: '2026-12-20', value: 57, label: 'Neutral' },
  week_ago: null,
  month_ago: null,
  series: MOOD.map(({ date, value }) => ({ day: date, value, label: 'Neutral' })),
  insufficient_data: false,
};

// Mocked API: answers by endpoint and records every request.
function mockApi(routes) {
  const calls = [];
  const fetchImpl = async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    const endpoint = url.pathname.split('/').pop();
    const key = url.searchParams.has('kind') ? `${endpoint}:${url.searchParams.get('kind')}` : endpoint;
    assert.ok(key in routes, `unexpected request ${key}`);
    const { status = 200, body } = routes[key];
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  };
  return { calls, fetchImpl };
}

const ok = (data) => ({ body: { success: true, data } });

test('coin resolves a trading pair and returns a week of mood and mentions', async () => {
  const { calls, fetchImpl } = mockApi({
    search_cryptos: ok([BTC]),
    get_market_index: ok(INDEX),
    'get_chart_data:mentions': ok({ series: MENTIONS }),
  });

  const result = await run('coin', { symbol: 'BTC/USDT' }, { env, fetchImpl });

  assert.equal(result.ok, true);
  assert.deepEqual(result.data.coin, { symbol: 'BTC', name: 'Bitcoin' });
  assert.equal(result.data.mood.current.value, 58);
  assert.equal(result.data.mood.as_of, '2026-12-21');
  assert.equal(result.data.mood.series.length, 7);
  assert.ok(!('month_ago' in result.data.mood));
  assert.deepEqual(result.data.mentions, MENTIONS);
  assert.equal(calls[0].url.origin + calls[0].url.pathname, 'https://api.assetfeed.com/api/v2/search_cryptos');
  assert.equal(calls[0].url.searchParams.get('query'), 'BTC');
  assert.equal(calls[1].url.search, '?class=crypto&identifier=BTC&days=7');
  for (const { init, url } of calls) {
    assert.equal(init.headers.Authorization, 'Bearer test-key');
    assert.equal(init.redirect, 'error');
    assert.ok(!url.href.includes('test-key'));
  }
});

test('history asks for 7 days by default and ends on the latest day that arrived', async () => {
  const { calls, fetchImpl } = mockApi({
    search_cryptos: ok([BTC]),
    'get_chart_data:mentions': ok({ series: [...MENTIONS].reverse() }),
    'get_chart_data:index': ok({ series: MOOD }),
  });

  const { data } = await run('history', { symbol: 'bitcoin' }, { env, fetchImpl });

  assert.equal(data.from, '2026-12-15');
  assert.equal(data.to, '2026-12-21');
  assert.equal(data.rows.length, 7);
  assert.deepEqual(data.rows[0], { date: '2026-12-15', mentions: 1100, mood: 52 });
  assert.equal(calls[1].url.searchParams.get('days'), '7');
  assert.equal(calls[2].url.searchParams.get('days'), '7');
});

test('history keeps a missing day as null and copes with no rows', async () => {
  const gap = mockApi({
    search_cryptos: ok([BTC]),
    'get_chart_data:mentions': ok({ series: MENTIONS }),
    'get_chart_data:index': ok({ series: MOOD.slice(1) }),
  });
  const partial = await run('history', { symbol: 'BTC' }, { env, fetchImpl: gap.fetchImpl });
  assert.equal(partial.data.rows[0].mood, null);

  const none = mockApi({
    search_cryptos: ok([BTC]),
    'get_chart_data:mentions': ok({ series: [] }),
    'get_chart_data:index': ok({ series: [] }),
  });
  const empty = await run('history', { symbol: 'BTC' }, { env, fetchImpl: none.fetchImpl });
  assert.deepEqual([empty.data.from, empty.data.to, empty.data.rows], [null, null, []]);
});

test('market asks for the index without an asset', async () => {
  const { calls, fetchImpl } = mockApi({ get_market_index: ok(INDEX) });

  const result = await run('market', {}, { env, fetchImpl });

  assert.equal(result.data.current.label, 'Neutral');
  assert.equal(calls[0].url.search, '?days=7');
});

test('an exact symbol wins over a partial search hit', async () => {
  const { fetchImpl } = mockApi({
    search_cryptos: ok([{ symbol: 'WBTC', name: 'Wrapped Bitcoin', opinions_count: 40 }]),
  });

  const result = await run('coin', { symbol: 'BTC' }, { env, fetchImpl });

  assert.equal(result.error.code, 'not_found');
  assert.deepEqual(result.error.candidates, [{ symbol: 'WBTC', name: 'Wrapped Bitcoin' }]);
});

test('a coin name is not taken over by a small token using it as a ticker', async () => {
  const { calls, fetchImpl } = mockApi({
    search_cryptos: ok([{ symbol: 'BITCOIN', name: 'Some Token', opinions_count: 3 }, BTC]),
    get_market_index: ok(INDEX),
    'get_chart_data:mentions': ok({ series: MENTIONS }),
  });

  const result = await run('coin', { symbol: 'bitcoin' }, { env, fetchImpl });

  assert.deepEqual(result.data.coin, { symbol: 'BTC', name: 'Bitcoin' });
  assert.equal(calls[1].url.searchParams.get('identifier'), 'BTC');
});

test('an API error keeps its code and reset time', async () => {
  const { fetchImpl } = mockApi({
    search_cryptos: {
      status: 429,
      body: { success: false, error: { code: 'credits_exhausted', message: 'limit reached', resets_at: '2026-12-01T00:00:00Z' } },
    },
  });

  const result = await run('history', { symbol: 'BTC' }, { env, fetchImpl });

  assert.equal(result.ok, false);
  assert.equal(result.data, null);
  assert.equal(result.error.code, 'credits_exhausted');
  assert.equal(result.error.status, 429);
  assert.equal(result.error.resets_at, '2026-12-01T00:00:00Z');
});

test('a non-JSON error page and a network failure are reported', async () => {
  const html = mockApi({ get_market_index: { status: 502, body: '<html>bad gateway</html>' } });
  const bad = await run('market', {}, { env, fetchImpl: html.fetchImpl });
  assert.equal(bad.error.code, 'http_502');

  const down = await run('market', {}, { env, fetchImpl: async () => { throw new Error('offline'); } });
  assert.equal(down.error.code, 'network');
  assert.match(down.error.message, /offline/);
});

test('bad input and a missing key send no request', async () => {
  const fetchImpl = async () => assert.fail('no request expected');

  assert.equal((await run('coin', { symbol: 'BTC', days: 180 }, { env, fetchImpl })).error.code, 'bad_params');
  assert.equal((await run('coin', {}, { env, fetchImpl })).error.code, 'bad_params');
  assert.equal((await run('toString', {}, { env, fetchImpl })).error.code, 'unknown_action');
  assert.equal((await run('market', {}, { env: {}, fetchImpl })).error.code, 'no_key');
});

test('the CLI prints the envelope and exits 1 without a key', () => {
  const home = mkdtempSync(join(tmpdir(), 'buzz-'));
  try {
    const script = fileURLToPath(new URL('../scripts/buzz.mjs', import.meta.url));
    const clean = { PATH: process.env.PATH, HOME: home, USERPROFILE: home };
    const out = spawnSync(process.execPath, [script, 'market'], { cwd: home, env: clean, encoding: 'utf8' });

    assert.equal(out.status, 1);
    assert.equal(JSON.parse(out.stdout).error.code, 'no_key');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('a number outside its range is no reading, not Infinity or a negative count', async () => {
  // Written as raw JSON: JSON.parse turns 1e400 and a 400-digit integer into Infinity.
  for (const bad of ['1e400', `1${'0'.repeat(400)}`, '-5', '1e300', '"58"']) {
    const reply = (data) => ({ body: `{"success":true,"data":${data}}` });
    const series = reply(`{"series":[{"date":"2026-12-21","value":${bad}}]}`);
    const { fetchImpl } = mockApi({
      search_cryptos: ok([BTC]),
      get_market_index: reply(`{"as_of":"2026-12-21","current":{"value":${bad},"label":"Neutral","posts":${bad}},`
        + `"previous_day":{"day":"2026-12-20","value":${bad},"label":"Neutral"},"series":[{"day":"2026-12-21","value":${bad},"label":"Neutral"}]}`),
      'get_chart_data:mentions': series,
      'get_chart_data:index': series,
    });

    const coin = (await run('coin', { symbol: 'BTC' }, { env, fetchImpl })).data;
    assert.deepEqual(coin.mood.current, { value: null, label: null, posts: null }, bad);
    assert.deepEqual(coin.mood.previous_day, { day: '2026-12-20', value: null, label: null }, bad);
    assert.deepEqual(coin.mood.series, [{ day: '2026-12-21', value: null, label: null }], bad);
    assert.deepEqual(coin.mentions, [{ date: '2026-12-21', value: null }], bad);

    const history = (await run('history', { symbol: 'BTC' }, { env, fetchImpl })).data;
    assert.deepEqual(history.rows, [{ date: '2026-12-21', mentions: null, mood: null }], bad);
  }
});
