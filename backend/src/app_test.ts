import { Hono } from 'hono';
import { createApp } from './app.ts';
import type { WeatherSource } from './routes/weather.ts';
import { UpstreamUnavailableError } from './lib/cache.ts';
import { OpenWeatherMapService } from './services/openweathermap.ts';
import type { Env } from './lib/env.ts';
import { assert, assertEquals, captureConsole } from './test_helpers.ts';

const env: Env = {
  OPENWEATHERMAP_API_KEY: 'SECRET_KEY',
  WEATHER_LAT: 59.3,
  WEATHER_LON: 18.0,
  CACHE_TTL_MINUTES: 15,
  PORT: 3001,
  CORS_ORIGINS: '*',
};

const LEAKY_MESSAGE =
  'Failed to fetch: https://api.openweathermap.org/data/2.5/weather?appid=SECRET_KEY&lat=59.3';

const failingSource: WeatherSource = {
  getCurrentWeather: () => Promise.reject(new Error(LEAKY_MESSAGE)),
  getHourlyForecast: () => Promise.reject(new Error(LEAKY_MESSAGE)),
};

for (const path of ['/api/weather/current', '/api/weather/forecast']) {
  Deno.test(`${path} returns generic 503 and logs without the key`, async () => {
    const cap = captureConsole();
    try {
      const app = createApp(env, { weatherService: failingSource });
      const res = await app.request(path);
      assertEquals(res.status, 503);
      const text = await res.text();
      assertEquals(JSON.parse(text), {
        error: 'Weather temporarily unavailable',
      });
      assert(!text.includes('SECRET_KEY'), 'response leaked key');
      assert(cap.output().includes('[Weather Route]'), 'error was not logged');
      assert(!cap.output().includes('SECRET_KEY'), 'logs leaked key');
    } finally {
      cap.restore();
    }
  });
}

for (const path of ['/api/weather/current', '/api/weather/forecast']) {
  Deno.test(`${path} logs an expected upstream outage as one line, no stack`, async () => {
    const cap = captureConsole();
    try {
      const unavailable: WeatherSource = {
        getCurrentWeather: () => Promise.reject(new UpstreamUnavailableError()),
        getHourlyForecast: () => Promise.reject(new UpstreamUnavailableError()),
      };
      const app = createApp(env, { weatherService: unavailable });
      const res = await app.request(path);
      assertEquals(res.status, 503);
      assertEquals(await res.json(), {
        error: 'Weather temporarily unavailable',
      });
      const routeLines = cap.output().split('\n').filter((l) =>
        l.includes('[Weather Route]')
      );
      assertEquals(routeLines, [
        '[Weather Route] upstream unavailable, no cached data',
      ]);
      assert(!cap.output().includes('    at '), 'stack trace was logged');
    } finally {
      cap.restore();
    }
  });
}

for (const path of ['/api/weather/current', '/api/weather/forecast']) {
  Deno.test(`${path} real stack: fetch failure yields generic 503 and redacted logs`, async () => {
    const cap = captureConsole();
    try {
      const f = (() =>
        Promise.reject(
          new TypeError('fetch failed', {
            cause: new Error(
              'error sending request for url (https://api.openweathermap.org/data/2.5/weather?lat=1&lon=2&appid=SECRET_KEY&units=metric)',
            ),
          }),
        )) as typeof fetch;
      const app = createApp(env, {
        weatherService: new OpenWeatherMapService(env, { fetch: f }),
      });
      const res = await app.request(path);
      assertEquals(res.status, 503);
      const text = await res.text();
      assertEquals(JSON.parse(text), {
        error: 'Weather temporarily unavailable',
      });
      assert(!text.includes('SECRET_KEY'), 'response leaked key');
      assert(!cap.output().includes('SECRET_KEY'), 'logs leaked key');
      assert(cap.output().includes('appid=***'), 'log must show redacted key');
    } finally {
      cap.restore();
    }
  });
}

Deno.test('onError returns generic 500 and logs without the key', async () => {
  const cap = captureConsole();
  try {
    const app = createApp(env, { weatherService: failingSource });
    app.get('/boom', () => {
      throw new Error(LEAKY_MESSAGE);
    });
    const res = await app.request('/boom');
    assertEquals(res.status, 500);
    const text = await res.text();
    assertEquals(JSON.parse(text), { error: 'Internal Server Error' });
    assert(!text.includes('SECRET_KEY'), 'response leaked key');
    assert(cap.output().includes('[Global Error]'), 'error was not logged');
    assert(!cap.output().includes('SECRET_KEY'), 'logs leaked key');
  } finally {
    cap.restore();
  }
});

Deno.test('/api/weather/cache-stats is gone (404)', async () => {
  const cap = captureConsole();
  try {
    const app = createApp(env, { weatherService: failingSource });
    const res = await app.request('/api/weather/cache-stats');
    assertEquals(res.status, 404);
  } finally {
    cap.restore();
  }
});

Deno.test('root endpoint no longer lists cacheStats', async () => {
  const cap = captureConsole();
  try {
    const app = createApp(env, { weatherService: failingSource });
    const res = await app.request('/');
    assertEquals(res.status, 200);
    const body = await res.json();
    assert(!('cacheStats' in body.endpoints), 'cacheStats still listed');
  } finally {
    cap.restore();
  }
});

for (const stale of [true, false]) {
  Deno.test(`weather routes pass stale=${stale} through`, async () => {
    const cap = captureConsole();
    try {
      const source = {
        getCurrentWeather: () => Promise.resolve({ marker: 'current', stale }),
        getHourlyForecast: () => Promise.resolve({ marker: 'forecast', stale }),
      } as unknown as WeatherSource;
      const app: Hono = createApp(env, { weatherService: source });

      const current = await app.request('/api/weather/current');
      assertEquals(current.status, 200);
      assertEquals(await current.json(), { marker: 'current', stale });

      const forecast = await app.request('/api/weather/forecast');
      assertEquals(forecast.status, 200);
      assertEquals(await forecast.json(), { marker: 'forecast', stale });
    } finally {
      cap.restore();
    }
  });
}
