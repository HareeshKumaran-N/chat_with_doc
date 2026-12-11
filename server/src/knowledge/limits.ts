import type { Redis } from 'ioredis';
import { CapacityDelay } from './errors.ts';

// Single atomic check for requests, estimated tokens, and provider cooldown across processes.
const reserve = `
  local until_ms = tonumber(redis.call('GET', KEYS[1]) or '0')
  local time = redis.call('TIME')
  local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
  if until_ms > now then return until_ms end
  local values = redis.call('HMGET', KEYS[2], 'requests', 'tokens')
  local requests = tonumber(values[1] or '0')
  local tokens = tonumber(values[2] or '0')
  if requests + 1 > tonumber(ARGV[1]) or tokens + tonumber(ARGV[3]) > tonumber(ARGV[2]) then
    return now + math.max(100, redis.call('PTTL', KEYS[2]))
  end
  redis.call('HINCRBY', KEYS[2], 'requests', 1)
  redis.call('HINCRBY', KEYS[2], 'tokens', ARGV[3])
  if requests == 0 then redis.call('PEXPIRE', KEYS[2], 60000) end
  return 0
`;

const cooldown = `
  local current = tonumber(redis.call('GET', KEYS[1]) or '0')
  if tonumber(ARGV[1]) > current then redis.call('PSETEX', KEYS[1], ARGV[2], ARGV[1]) end
`;

export function retryAt(header: string | null, now = Date.now())
{
  const hint = header?.trim();

  const seconds = hint ? Number(hint) : NaN;

  const date = hint ? Date.parse(hint) : NaN;

  if (Number.isFinite(seconds) && seconds >= 0) return now + Math.max(1000, seconds * 1000);

  return Number.isFinite(date) && date > now ? date : now + 15_000;
}

export function providerBudget(redis: Pick<Redis, 'eval'>, scope: string, provider: 'openai' | 'pinecone', requests: number, tokens: number)
{
  const key = `virallens:kb:{${scope}-${provider}}`;

  return {
    maxTokens: tokens,
    async reserve(weight: number)
    {
      if (!Number.isSafeInteger(weight) || weight < 0 || weight > tokens) throw new RangeError('Call exceeds provider token budget.');

      const next = Number(await redis.eval(reserve, 2, `${key}:cooldown`, `${key}:minute`, requests, tokens, weight));

      if (!Number.isFinite(next)) throw new Error('Provider budget returned an invalid value.');

      if (next > 0) throw new CapacityDelay(next + 100);
    },
    async defer(until: number)
    {
      const delay = Math.max(1000, Math.ceil(until - Date.now()));

      await redis.eval(cooldown, 1, `${key}:cooldown`, Math.ceil(until), delay);

      throw new CapacityDelay(until + 100);
    },
  };
}

export type ProviderBudget = ReturnType<typeof providerBudget>;
