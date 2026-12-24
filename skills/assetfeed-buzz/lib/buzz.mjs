// What people say about a coin: mention counts and mood from the AssetFeed market data API.
// Reference: https://assetfeed.com/docs/market-data?utm_source=github&utm_medium=pr&utm_campaign=integrations&utm_content=coinos-skills

const BASE_URL = 'https://api.assetfeed.com/api/v2/';
const TIMEOUT_MS = 20000;
const INDEX_DAYS = [3, 7, 14, 30, 90];
const CHART_DAYS = [3, 7, 14, 30, 90, 180, 365];
// A week works with any key; a longer range is only asked for when the caller says so.
const DEFAULT_DAYS = 7;

class BuzzError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.details = { code, message, ...extra };
  }
}

async function get(path, params, { apiKey, fetchImpl }) {
  const url = new URL(path, BASE_URL);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined) url.searchParams.set(k, String(v));
  }

  let res;
  try {
    res = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    throw new BuzzError('network', `${path}: request failed (${e.cause?.message || e.message})`);
  }

  let body = null;
  try {
    body = await res.json();
  } catch { /* not JSON: reported below with the HTTP status */ }

  if (!res.ok || body?.success !== true) {
    const error = body?.error;
    const message = error?.message || body?.message || (typeof error === 'string' ? error : '');
    throw new BuzzError(error?.code || `http_${res.status}`, `${path}: HTTP ${res.status}${message ? ` ${message}` : ''}`, {
      status: res.status,
      ...(error?.resets_at ? { resets_at: error.resets_at } : {}),
    });
  }
  return body.data;
}

function checkDays(days, allowed) {
  if (days === undefined) return undefined;
  if (!allowed.includes(Number(days))) {
    throw new BuzzError('bad_params', `days must be one of ${allowed.join(', ')}`);
  }
  return Number(days);
}

// A count is never negative and the index runs from 0 to 100. Anything else in the JSON (1e400 parses
// to Infinity) is not a reading and becomes null.
const within = (value, max) => (Number.isFinite(value) && value >= 0 && value <= max ? value : null);
const count = (value) => within(value, Number.MAX_SAFE_INTEGER);
const score = (value) => within(value, 100);

// An index point: a value that is not a reading loses its label too.
function point(p) {
  if (!p) return p;
  const value = score(p.value);
  return value === p.value ? p : { ...p, value, label: null };
}

// The index arrives a day or two late, so every value keeps its own date.
function mood(index) {
  const { as_of, current, previous_day, insufficient_data, series } = index;
  return {
    as_of,
    current: current && { ...point(current), posts: count(current.posts) },
    previous_day: point(previous_day),
    insufficient_data,
    series: series?.map(point),
  };
}

// Turns a symbol (BTC), a pair (BTC/USDT) or a name (bitcoin) into the coin the API knows.
async function resolveCoin(input, ctx) {
  const query = String(input ?? '').split(/[/:]/)[0].trim();
  if (!query) throw new BuzzError('bad_params', 'symbol is required, for example {"symbol":"BTC"}');

  const found = (await get('search_cryptos', { query }, ctx)) || [];
  const wanted = query.toLowerCase();
  // Results come sorted by rank, so the first exact symbol match is the biggest coin using it.
  const bySymbol = found.find((c) => c.symbol?.toLowerCase() === wanted);
  const byName = found.find((c) => c.name?.toLowerCase() === wanted);
  // A small token can use a big coin's name as its ticker (BITCOIN), so the more talked about one wins.
  const coin = byName && !(bySymbol?.opinions_count >= byName.opinions_count) ? byName : bySymbol;
  if (!coin) {
    throw new BuzzError('not_found', `no coin with symbol or name "${query}"`, {
      candidates: found.map(({ symbol, name }) => ({ symbol, name })),
    });
  }
  return { symbol: coin.symbol, name: coin.name };
}

const actions = {
  // Mood and mentions for one coin.
  async coin(params, ctx) {
    const days = checkDays(params.days ?? DEFAULT_DAYS, INDEX_DAYS);
    const coin = await resolveCoin(params.symbol, ctx);
    const asset = { class: 'crypto', identifier: coin.symbol, days };
    const index = await get('get_market_index', asset, ctx);
    const mentions = await get('get_chart_data', { ...asset, kind: 'mentions' }, ctx);
    return { coin, mood: mood(index), mentions: mentions.series?.map((row) => ({ ...row, value: count(row.value) })) };
  },

  // One row per UTC day, to join onto candles as a backtest filter.
  async history(params, ctx) {
    const days = checkDays(params.days ?? DEFAULT_DAYS, CHART_DAYS);
    const coin = await resolveCoin(params.symbol, ctx);
    const asset = { class: 'crypto', identifier: coin.symbol, days };
    const mentions = await get('get_chart_data', { ...asset, kind: 'mentions' }, ctx);
    const index = await get('get_chart_data', { ...asset, kind: 'index' }, ctx);

    const rows = new Map();
    const add = (series, field, check) => {
      for (const { date, value } of series || []) {
        if (!rows.has(date)) rows.set(date, { date, mentions: null, mood: null });
        rows.get(date)[field] = check(value);
      }
    };
    add(mentions.series, 'mentions', count);
    add(index.series, 'mood', score);
    const sorted = [...rows.values()].sort((a, b) => a.date.localeCompare(b.date));
    // from/to say which days really arrived: the newest one is usually not today.
    return { coin, from: sorted[0]?.date ?? null, to: sorted.at(-1)?.date ?? null, rows: sorted };
  },

  // Mood of the whole market.
  async market(params, ctx) {
    const days = checkDays(params.days ?? DEFAULT_DAYS, INDEX_DAYS);
    return mood(await get('get_market_index', { days }, ctx));
  },
};

export const ACTION_NAMES = Object.keys(actions);

// Same envelope as the other skills here: { ok, data, error }.
export async function run(action, params = {}, { env = process.env, fetchImpl = fetch } = {}) {
  try {
    if (!Object.hasOwn(actions, action)) {
      throw new BuzzError('unknown_action', `use one of: ${ACTION_NAMES.join(', ')}`);
    }
    const apiKey = env.ASSETFEED_API_KEY;
    if (!apiKey) {
      throw new BuzzError('no_key', 'set ASSETFEED_API_KEY in ~/.coinos/.env (key: https://assetfeed.com/market-data/api?utm_source=github&utm_medium=pr&utm_campaign=integrations&utm_content=coinos-skills)');
    }
    return { ok: true, data: await actions[action](params, { apiKey, fetchImpl }), error: null };
  } catch (e) {
    return { ok: false, data: null, error: e.details || { code: 'unexpected', message: e.message } };
  }
}
