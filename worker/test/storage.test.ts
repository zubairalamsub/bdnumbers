import { beforeEach, describe, expect, it } from 'vitest';
import { writePoints } from '../src/db';
import { sameJson } from '../src/lib/json';
import { toDollarParams } from '../src/storage/pg';
import { env } from './env';
import { resetStorage, seedPoints } from './helpers';

beforeEach(resetStorage);

describe('toDollarParams', () => {
  it('numbers placeholders the Postgres way, leaving quoted text alone', () => {
    expect(toDollarParams(`SELECT ?1, '?2', "a?3" FROM t WHERE x = ?12 AND y = 'it''s ?4'`)).toBe(
      `SELECT $1, '?2', "a?3" FROM t WHERE x = $12 AND y = 'it''s ?4'`,
    );
  });
});

describe('PgDb', () => {
  it('returns bigint columns and counts as numbers, and json as text', async () => {
    await seedPoints([{ series_key: 'usd_bdt_avg', date: '2026-10-20', value: 122.5, meta: { b: 1, a: [2] } }]);
    const row = await env.DB.prepare('SELECT stale, meta, (SELECT COUNT(*) FROM points) AS n FROM points').first<{
      stale: unknown;
      meta: unknown;
      n: unknown;
    }>();
    expect(row).toEqual({ stale: 0, meta: expect.any(String), n: 1 });
    expect(JSON.parse(row!.meta as string)).toEqual({ a: [2], b: 1 });
  });

  it('rolls a batch back when one statement fails', async () => {
    const insert = env.DB.prepare('INSERT INTO manual_overrides (series_key, date, value) VALUES (?1, ?2, ?3)');
    await expect(
      env.DB.batch([insert.bind('usd_bdt_avg', '2026-10-20', 1), insert.bind('usd_bdt_avg', '2026-10-21', null)]),
    ).rejects.toThrow();
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM manual_overrides').first()).toEqual({ n: 0 });
  });
});

describe('writePoints on-change', () => {
  it('skips a point whose meta jsonb stored with its keys in another order', async () => {
    const point = { series_key: 'usd_bdt_avg', date: '2026-10-20', value: 122.5, meta: { zeta: 'z', a: 1, nested: { y: 2, x: 1 } } };
    expect(await writePoints(env.DB, [point], 'on-change', '2026-10-20T01:00:00.000Z')).toBe(1);
    expect(await writePoints(env.DB, [point], 'on-change', '2026-10-20T02:00:00.000Z')).toBe(0);
    expect(await writePoints(env.DB, [{ ...point, meta: { ...point.meta, a: 2 } }], 'on-change', '2026-10-20T03:00:00.000Z')).toBe(1);
  });
});

describe('sameJson', () => {
  it('compares values, not text', () => {
    expect(sameJson('{"a": 1, "b": [1, {"c": null}]}', '{"b":[1,{"c":null}],"a":1}')).toBe(true);
    expect(sameJson('{"a": 1}', '{"a": 1, "b": 2}')).toBe(false);
    expect(sameJson('[1, 2]', '[2, 1]')).toBe(false);
    expect(sameJson(null, null)).toBe(true);
    expect(sameJson(null, '{}')).toBe(false);
  });
});

describe('PgKv', () => {
  it('stores text and JSON, overwrites, deletes and lists', async () => {
    await env.CACHE.put('a', '{"x":1}');
    await env.CACHE.put('a', '{"x":2}');
    await env.CACHE.put('b', 'plain');
    expect(await env.CACHE.get('a', 'json')).toEqual({ x: 2 });
    expect(await env.CACHE.get('b')).toBe('plain');
    expect(await env.CACHE.list()).toEqual({ keys: [{ name: 'a' }, { name: 'b' }] });
    await env.CACHE.delete('a');
    expect(await env.CACHE.get('a')).toBeNull();
  });

  it('hides a value once it expires, and clears expired keys on a later expiring put', async () => {
    await env.CACHE.put('old', 'x', { expirationTtl: 60 });
    await env.DB.prepare(`UPDATE kv SET expires_at = '2000-01-01T00:00:00.000Z' WHERE key = 'old'`).run();
    expect(await env.CACHE.get('old')).toBeNull();
    await env.CACHE.put('new', 'y', { expirationTtl: 60 });
    expect(await env.CACHE.list()).toEqual({ keys: [{ name: 'new' }] });
    expect(await env.CACHE.get('new')).toBe('y');
  });
});
