import { assert, assertEquals, captureConsole } from '../test_helpers.ts';
import { UpstreamUnavailableError } from '../lib/cache.ts';
import type { Env } from '../lib/env.ts';
import { OpenWeatherMapService } from './openweathermap.ts';

const KEY = 'SECRET_KEY';
const TTL_MS = 15 * 60_000;

const env: Env = {
  OPENWEATHERMAP_API_KEY: KEY,
  WEATHER_LAT: 59.3,
  WEATHER_LON: 18.0,
  CACHE_TTL_MINUTES: 15,
  PORT: 3001,
  CORS_ORIGINS: '*',
};

const currentBody = {
  coord: { lon: 18.0, lat: 59.3 },
  weather: [{ id: 800, main: 'Clear', description: 'clear sky', icon: '01d' }],
  main: {
    temp: 12.4,
    feels_like: 11.6,
    temp_min: 10,
    temp_max: 14,
    pressure: 1012,
    humidity: 70,
  },
  wind: { speed: 3.14 },
  clouds: { all: 5 },
  dt: 1_700_000_000,
  sys: { sunrise: 1_699_950_000, sunset: 1_699_980_000 },
  timezone: 3600,
  name: 'Stockholm',
};

const forecastBody = {
  list: [
    {
      dt: 1_700_000_000,
      main: {
        temp: 5.5,
        feels_like: 3.2,
        temp_min: 5,
        temp_max: 6,
        pressure: 1000,
        humidity: 80,
      },
      weather: [
        { id: 500, main: 'Rain', description: 'light rain', icon: '10d' },
      ],
      clouds: { all: 90 },
      wind: { speed: 4.44 },
      pop: 0.35,
      dt_txt: '2023-11-14 22:00:00',
    },
  ],
  city: {
    name: 'Stockholm',
    country: 'SE',
    timezone: 3600,
    sunrise: 1_699_950_000,
    sunset: 1_699_980_000,
  },
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeClock(start = 1_000_000) {
  let t = start;
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

async function captureRejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected promise to reject');
}

function assertNoKey(text: string, what: string): void {
  assert(!text.includes(KEY), `${what} must not contain the API key`);
}

function countOccurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

Deno.test('success: returns transformed current weather, stale false, then serves from cache', async () => {
  const urls: string[] = [];
  const fetchFn = ((input: string | URL | Request) => {
    urls.push(String(input));
    return Promise.resolve(jsonResponse(currentBody));
  }) as typeof fetch;
  const clock = makeClock();
  const service = new OpenWeatherMapService(env, {
    fetch: fetchFn,
    now: clock.now,
  });

  const cap = captureConsole();
  try {
    const first = await service.getCurrentWeather();
    assertEquals(first.stale, false);
    assertEquals(first.temperature, 12);
    assertEquals(first.description, 'Clear sky');
    assertEquals(first.location, 'Stockholm');
    assertEquals(first.windSpeed, 3.1);

    const second = await service.getCurrentWeather();
    assertEquals(second.stale, false);
    assertEquals(urls.length, 1);
    assert(urls[0].includes(`appid=${KEY}`), 'request must carry the key');
    assert(urls[0].includes('/weather?'), 'request must hit /weather');
    assertNoKey(cap.output(), 'success logs');
  } finally {
    cap.restore();
  }
});

Deno.test('success: returns transformed forecast with stale false', async () => {
  const urls: string[] = [];
  const fetchFn = ((input: string | URL | Request) => {
    urls.push(String(input));
    return Promise.resolve(jsonResponse(forecastBody));
  }) as typeof fetch;
  const service = new OpenWeatherMapService(env, { fetch: fetchFn });

  const cap = captureConsole();
  try {
    const forecast = await service.getHourlyForecast();
    assertEquals(forecast.stale, false);
    assertEquals(forecast.location, 'Stockholm');
    assertEquals(forecast.hours.length, 1);
    assertEquals(forecast.hours[0].precipitation, 35);
    assert(urls[0].includes('/forecast?'), 'request must hit /forecast');
    assertNoKey(cap.output(), 'success logs');
  } finally {
    cap.restore();
  }
});

Deno.test('network error: thrown error and logs contain no key', async () => {
  const fetchFn = (() =>
    Promise.reject(
      new TypeError(
        `error sending request for url (https://api.openweathermap.org/data/2.5/weather?lat=1&lon=2&appid=${KEY}&units=metric)`,
      ),
    )) as typeof fetch;
  const service = new OpenWeatherMapService(env, { fetch: fetchFn });

  const cap = captureConsole();
  try {
    const thrown = await captureRejection(service.getCurrentWeather());
    assert(
      thrown instanceof UpstreamUnavailableError,
      'expected UpstreamUnavailableError',
    );
    assertNoKey(Deno.inspect(thrown), 'thrown error');

    const out = cap.output();
    assertNoKey(out, 'logs');
    assert(out.includes('[OpenWeatherMap]'), 'failure must be logged');
    assert(out.includes('appid=***'), 'log must show redacted key');
    assertEquals(countOccurrences(out, '[OpenWeatherMap]'), 1);
  } finally {
    cap.restore();
  }
});

Deno.test('401 with key echoed in body: no key in error or logs', async () => {
  const fetchFn = (() =>
    Promise.resolve(
      new Response(
        `{"cod":401,"message":"Invalid API key. appid=${KEY} ${KEY}"}`,
        { status: 401 },
      ),
    )) as typeof fetch;
  const service = new OpenWeatherMapService(env, { fetch: fetchFn });

  const cap = captureConsole();
  try {
    const thrown = await captureRejection(service.getCurrentWeather());
    assert(thrown instanceof UpstreamUnavailableError);
    assertNoKey(Deno.inspect(thrown), 'thrown error');

    const out = cap.output();
    assertNoKey(out, 'logs');
    assert(out.includes('[OpenWeatherMap]'), 'failure must be logged');
    assert(out.includes('401'), 'log must carry the status code');
    assert(!out.includes('Invalid API key'), 'log must not carry the body');
    assertEquals(countOccurrences(out, '[OpenWeatherMap]'), 1);
  } finally {
    cap.restore();
  }
});

Deno.test('200 with malformed body counts as failure', async () => {
  const fetchFn =
    (() => Promise.resolve(jsonResponse({ unexpected: KEY }))) as typeof fetch;
  const service = new OpenWeatherMapService(env, { fetch: fetchFn });

  const cap = captureConsole();
  try {
    const thrown = await captureRejection(service.getCurrentWeather());
    assert(thrown instanceof UpstreamUnavailableError);
    assertNoKey(Deno.inspect(thrown), 'thrown error');
    const out = cap.output();
    assertNoKey(out, 'logs');
    assertEquals(countOccurrences(out, '[OpenWeatherMap]'), 1);
  } finally {
    cap.restore();
  }
});

Deno.test('200 with non-JSON body counts as failure and does not log the body', async () => {
  const fetchFn = (() =>
    Promise.resolve(
      new Response(`${KEY} not json`, { status: 200 }),
    )) as typeof fetch;
  const service = new OpenWeatherMapService(env, { fetch: fetchFn });

  const cap = captureConsole();
  try {
    const thrown = await captureRejection(service.getHourlyForecast());
    assert(thrown instanceof UpstreamUnavailableError);
    const out = cap.output();
    assertNoKey(out, 'logs');
    assertEquals(countOccurrences(out, '[OpenWeatherMap]'), 1);
  } finally {
    cap.restore();
  }
});

Deno.test('stale: true after a failure following a success', async () => {
  let fail = false;
  const fetchFn =
    (() =>
      fail
        ? Promise.reject(new TypeError(`boom appid=${KEY}`))
        : Promise.resolve(jsonResponse(currentBody))) as typeof fetch;
  const clock = makeClock();
  const service = new OpenWeatherMapService(env, {
    fetch: fetchFn,
    now: clock.now,
  });

  const cap = captureConsole();
  try {
    const fresh = await service.getCurrentWeather();
    assertEquals(fresh.stale, false);

    fail = true;
    clock.advance(TTL_MS + 1);
    const stale = await service.getCurrentWeather();
    assertEquals(stale.stale, true);
    assertEquals(stale.location, fresh.location);
    assertEquals(stale.temperature, fresh.temperature);
    assertNoKey(cap.output(), 'logs');
    assertEquals(countOccurrences(cap.output(), '[OpenWeatherMap]'), 1);
  } finally {
    cap.restore();
  }
});

Deno.test('current weather and forecast use independent caches', async () => {
  const urls: string[] = [];
  const fetchFn = ((input: string | URL | Request) => {
    const url = String(input);
    urls.push(url);
    return Promise.resolve(
      jsonResponse(url.includes('/forecast?') ? forecastBody : currentBody),
    );
  }) as typeof fetch;
  const service = new OpenWeatherMapService(env, { fetch: fetchFn });

  const cap = captureConsole();
  try {
    await service.getCurrentWeather();
    await service.getHourlyForecast();
    await service.getCurrentWeather();
    await service.getHourlyForecast();
    assertEquals(urls.length, 2);
  } finally {
    cap.restore();
  }
});

function hangingFetch(): typeof fetch {
  return ((_input: string | URL | Request, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (!signal) return; // would hang forever: the test would fail by timeout
      const fail = () => reject(signal.reason);
      if (signal.aborted) fail();
      else signal.addEventListener('abort', fail, { once: true });
    })) as typeof fetch;
}

Deno.test('timeout: a hung upstream rejects, is logged once, and leaks no key', async () => {
  const service = new OpenWeatherMapService(env, {
    fetch: hangingFetch(),
    fetchTimeoutMs: 20,
  });

  const cap = captureConsole();
  try {
    const thrown = await captureRejection(service.getCurrentWeather());
    assert(thrown instanceof UpstreamUnavailableError);
    assertNoKey(Deno.inspect(thrown), 'thrown error');
    const out = cap.output();
    assertNoKey(out, 'logs');
    assertEquals(countOccurrences(out, '[OpenWeatherMap]'), 1);
  } finally {
    cap.restore();
  }
});

Deno.test('timeout: serves stale data when the upstream hangs after a success', async () => {
  let hang = false;
  const hanging = hangingFetch();
  const fetchFn =
    ((input: string | URL | Request, init?: RequestInit) =>
      hang
        ? hanging(input, init)
        : Promise.resolve(jsonResponse(currentBody))) as typeof fetch;
  const clock = makeClock();
  const service = new OpenWeatherMapService(env, {
    fetch: fetchFn,
    now: clock.now,
    fetchTimeoutMs: 20,
  });

  const cap = captureConsole();
  try {
    const fresh = await service.getCurrentWeather();
    assertEquals(fresh.stale, false);

    hang = true;
    clock.advance(TTL_MS + 1);
    const stale = await service.getCurrentWeather();
    assertEquals(stale.stale, true);
    assertEquals(stale.location, fresh.location);
    const out = cap.output();
    assertNoKey(out, 'logs');
    assertEquals(countOccurrences(out, '[OpenWeatherMap]'), 1);
  } finally {
    cap.restore();
  }
});

/** Headers arrive at once, then the body stalls until the signal aborts. */
function stallingBodyFetch(): typeof fetch {
  return ((_input: string | URL | Request, init?: RequestInit) => {
    const signal = init?.signal;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        if (!signal) return;
        const fail = () => controller.error(signal.reason);
        if (signal.aborted) fail();
        else signal.addEventListener('abort', fail, { once: true });
      },
    });
    return Promise.resolve(new Response(body, { status: 200 }));
  }) as typeof fetch;
}

Deno.test('body timeout: logged as a timeout, not invalid JSON, and leaks no key', async () => {
  const service = new OpenWeatherMapService(env, {
    fetch: stallingBodyFetch(),
    fetchTimeoutMs: 20,
  });

  const cap = captureConsole();
  try {
    const thrown = await captureRejection(service.getCurrentWeather());
    assert(thrown instanceof UpstreamUnavailableError);
    assertNoKey(Deno.inspect(thrown), 'thrown error');
    const out = cap.output();
    assertNoKey(out, 'logs');
    assertEquals(countOccurrences(out, '[OpenWeatherMap]'), 1);
    assert(out.includes('TimeoutError'), 'log must name the timeout');
    assert(!out.includes('invalid JSON'), 'timeout must not be "invalid JSON"');
  } finally {
    cap.restore();
  }
});

Deno.test('body timeout: serves stale data after a success', async () => {
  let stall = false;
  const stalling = stallingBodyFetch();
  const fetchFn =
    ((input: string | URL | Request, init?: RequestInit) =>
      stall
        ? stalling(input, init)
        : Promise.resolve(jsonResponse(currentBody))) as typeof fetch;
  const clock = makeClock();
  const service = new OpenWeatherMapService(env, {
    fetch: fetchFn,
    now: clock.now,
    fetchTimeoutMs: 20,
  });

  const cap = captureConsole();
  try {
    const fresh = await service.getCurrentWeather();
    assertEquals(fresh.stale, false);

    stall = true;
    clock.advance(TTL_MS + 1);
    const stale = await service.getCurrentWeather();
    assertEquals(stale.stale, true);
    assertEquals(stale.location, fresh.location);
    const out = cap.output();
    assertNoKey(out, 'logs');
    assert(out.includes('TimeoutError'), 'log must name the timeout');
    assert(!out.includes('invalid JSON'), 'timeout must not be "invalid JSON"');
    assertEquals(countOccurrences(out, '[OpenWeatherMap]'), 1);
  } finally {
    cap.restore();
  }
});

Deno.test('stale data is not served once it is 6 hours old', async () => {
  let fail = false;
  const fetchFn =
    (() =>
      fail
        ? Promise.reject(new TypeError(`boom appid=${KEY}`))
        : Promise.resolve(jsonResponse(currentBody))) as typeof fetch;
  const clock = makeClock();
  const service = new OpenWeatherMapService(env, {
    fetch: fetchFn,
    now: clock.now,
  });

  const cap = captureConsole();
  try {
    await service.getCurrentWeather();
    fail = true;

    clock.advance(6 * 60 * 60_000 - 1);
    assertEquals((await service.getCurrentWeather()).stale, true);

    clock.advance(60_000 + 1); // past 6 h and past the error backoff
    const err = await captureRejection(service.getCurrentWeather());
    assert(
      err instanceof UpstreamUnavailableError,
      'expected UpstreamUnavailableError',
    );
    assertNoKey(cap.output(), 'logs');
  } finally {
    cap.restore();
  }
});
