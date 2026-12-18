import { assert, assertEquals } from '../test_helpers.ts';
import { CachedResource, UpstreamUnavailableError } from './cache.ts';

const TTL_MS = 10 * 60_000;
const BACKOFF_MS = 60_000;
const MAX_STALE_MS = 6 * 60 * 60_000;

function makeClock(start = 1_000_000) {
  let t = start;
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

async function assertUnavailable(p: Promise<unknown>): Promise<void> {
  let thrown: unknown;
  try {
    await p;
  } catch (e) {
    thrown = e;
  }
  assert(
    thrown instanceof UpstreamUnavailableError,
    'expected UpstreamUnavailableError',
  );
  assertEquals(thrown.message, 'Upstream unavailable');
  assert(thrown.cause === undefined, 'no cause should be attached');
}

Deno.test('fresh value is served without reloading', async () => {
  const clock = makeClock();
  let calls = 0;
  const res = new CachedResource({
    load: () => {
      calls++;
      return Promise.resolve({ n: calls });
    },
    ttlMs: TTL_MS,
    backoffMs: BACKOFF_MS,
    maxStaleMs: MAX_STALE_MS,
    now: clock.now,
  });

  const first = await res.get();
  clock.advance(TTL_MS - 1);
  const second = await res.get();

  assertEquals(calls, 1);
  assertEquals(first, { data: { n: 1 }, stale: false });
  assertEquals(second, { data: { n: 1 }, stale: false });
});

Deno.test('concurrent misses share one load', async () => {
  const clock = makeClock();
  let calls = 0;
  let resolveLoad!: (v: string) => void;
  const res = new CachedResource({
    load: () => {
      calls++;
      return new Promise<string>((resolve) => {
        resolveLoad = resolve;
      });
    },
    ttlMs: TTL_MS,
    backoffMs: BACKOFF_MS,
    maxStaleMs: MAX_STALE_MS,
    now: clock.now,
  });

  const pending = [res.get(), res.get(), res.get(), res.get(), res.get()];
  resolveLoad('sunny');
  const results = await Promise.all(pending);

  assertEquals(calls, 1);
  for (const r of results) {
    assertEquals(r, { data: 'sunny', stale: false });
  }
});

Deno.test('stale value served when reload fails', async () => {
  const clock = makeClock();
  let fail = false;
  const res = new CachedResource({
    load: () =>
      fail ? Promise.reject(new Error('boom')) : Promise.resolve('v1'),
    ttlMs: TTL_MS,
    backoffMs: BACKOFF_MS,
    maxStaleMs: MAX_STALE_MS,
    now: clock.now,
  });

  const first = await res.get();
  assertEquals(first, { data: 'v1', stale: false });

  clock.advance(TTL_MS);
  fail = true;
  const second = await res.get();
  assertEquals(second, { data: 'v1', stale: true });
});

Deno.test('backoff: no reload within 60s after a failure', async () => {
  const clock = makeClock();
  let calls = 0;
  let fail = false;
  const res = new CachedResource({
    load: () => {
      calls++;
      return fail ? Promise.reject(new Error('boom')) : Promise.resolve('v1');
    },
    ttlMs: TTL_MS,
    backoffMs: BACKOFF_MS,
    maxStaleMs: MAX_STALE_MS,
    now: clock.now,
  });

  await res.get();
  clock.advance(TTL_MS);
  fail = true;
  await res.get(); // failing reload
  assertEquals(calls, 2);

  clock.advance(30_000);
  const within = await res.get();
  assertEquals(within, { data: 'v1', stale: true });
  assertEquals(calls, 2, 'no reload during backoff');

  clock.advance(31_000); // 61s since failure
  fail = false;
  const after = await res.get();
  assertEquals(calls, 3, 'reload after backoff elapsed');
  assertEquals(after, { data: 'v1', stale: false });
});

Deno.test('no data and failure throws UpstreamUnavailableError', async () => {
  const clock = makeClock();
  let calls = 0;
  const res = new CachedResource<string>({
    load: () => {
      calls++;
      return Promise.reject(new Error('secret appid=abc'));
    },
    ttlMs: TTL_MS,
    backoffMs: BACKOFF_MS,
    maxStaleMs: MAX_STALE_MS,
    now: clock.now,
  });

  await assertUnavailable(res.get());
  assertEquals(calls, 1);

  clock.advance(30_000);
  await assertUnavailable(res.get());
  assertEquals(calls, 1, 'no reload during backoff');

  clock.advance(31_000);
  await assertUnavailable(res.get());
  assertEquals(calls, 2, 'reload after backoff elapsed');
});

Deno.test('synchronous throw in load is treated as a failure', async () => {
  const clock = makeClock();
  let calls = 0;
  let mode: 'throw' | 'ok' = 'throw';
  const res = new CachedResource<string>({
    load: () => {
      calls++;
      if (mode === 'throw') {
        throw new Error('sync boom');
      }
      return Promise.resolve('v1');
    },
    ttlMs: TTL_MS,
    backoffMs: BACKOFF_MS,
    maxStaleMs: MAX_STALE_MS,
    now: clock.now,
  });

  await assertUnavailable(res.get());
  assertEquals(calls, 1);

  // In-flight slot must be cleared: after backoff a new load is attempted.
  clock.advance(BACKOFF_MS + 1);
  mode = 'ok';
  const result = await res.get();
  assertEquals(calls, 2);
  assertEquals(result, { data: 'v1', stale: false });
});

Deno.test('successful load clears the failure record', async () => {
  const clock = makeClock();
  let calls = 0;
  let fail = true;
  const res = new CachedResource<string>({
    load: () => {
      calls++;
      return fail ? Promise.reject(new Error('boom')) : Promise.resolve('ok');
    },
    ttlMs: TTL_MS,
    backoffMs: BACKOFF_MS,
    maxStaleMs: MAX_STALE_MS,
    now: clock.now,
  });

  await assertUnavailable(res.get());
  clock.advance(BACKOFF_MS + 1);
  fail = false;
  await res.get(); // success, clears failure
  clock.advance(TTL_MS);
  fail = true;
  const stale = await res.get(); // fails right away, not blocked by old failure
  assertEquals(calls, 3);
  assertEquals(stale, { data: 'ok', stale: true });
});

Deno.test('concurrent callers share one failing load: no data rejects all', async () => {
  const clock = makeClock();
  let calls = 0;
  let rejectLoad!: (e: Error) => void;
  const res = new CachedResource<string>({
    load: () => {
      calls++;
      return new Promise<string>((_resolve, reject) => {
        rejectLoad = reject;
      });
    },
    ttlMs: TTL_MS,
    backoffMs: BACKOFF_MS,
    maxStaleMs: MAX_STALE_MS,
    now: clock.now,
  });

  const pending = [res.get(), res.get(), res.get(), res.get()];
  rejectLoad(new Error('boom'));
  await Promise.all(pending.map(assertUnavailable));
  assertEquals(calls, 1);
});

Deno.test('concurrent callers share one failing load: prior data is served stale', async () => {
  const clock = makeClock();
  let calls = 0;
  let fail = false;
  let rejectLoad!: (e: Error) => void;
  const res = new CachedResource<string>({
    load: () => {
      calls++;
      if (!fail) return Promise.resolve('v1');
      return new Promise<string>((_resolve, reject) => {
        rejectLoad = reject;
      });
    },
    ttlMs: TTL_MS,
    backoffMs: BACKOFF_MS,
    maxStaleMs: MAX_STALE_MS,
    now: clock.now,
  });

  await res.get();
  clock.advance(TTL_MS);
  fail = true;

  const pending = [res.get(), res.get(), res.get(), res.get()];
  rejectLoad(new Error('boom'));
  const results = await Promise.all(pending);
  assertEquals(calls, 2);
  for (const r of results) {
    assertEquals(r, { data: 'v1', stale: true });
  }
});

Deno.test('data older than maxStaleMs is not served when a reload fails', async () => {
  const clock = makeClock();
  let calls = 0;
  let fail = false;
  const res = new CachedResource<string>({
    load: () => {
      calls++;
      return fail ? Promise.reject(new Error('boom')) : Promise.resolve('v1');
    },
    ttlMs: TTL_MS,
    backoffMs: BACKOFF_MS,
    maxStaleMs: MAX_STALE_MS,
    now: clock.now,
  });

  await res.get();
  fail = true;

  clock.advance(MAX_STALE_MS - 1);
  assertEquals(await res.get(), { data: 'v1', stale: true });

  clock.advance(BACKOFF_MS + 1); // past the cap, backoff elapsed
  await assertUnavailable(res.get());
  assertEquals(calls, 3);
});

Deno.test('data that ages past maxStaleMs during backoff is not served', async () => {
  const clock = makeClock();
  let calls = 0;
  let fail = false;
  const res = new CachedResource<string>({
    load: () => {
      calls++;
      return fail ? Promise.reject(new Error('boom')) : Promise.resolve('v1');
    },
    ttlMs: TTL_MS,
    backoffMs: BACKOFF_MS,
    maxStaleMs: MAX_STALE_MS,
    now: clock.now,
  });

  await res.get();
  fail = true;

  clock.advance(MAX_STALE_MS - 30_000);
  assertEquals(await res.get(), { data: 'v1', stale: true }); // failure starts backoff

  clock.advance(30_000); // age == cap, still in backoff
  await assertUnavailable(res.get());
  assertEquals(calls, 2, 'no reload during backoff');
});
