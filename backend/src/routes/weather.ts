import { Hono } from 'hono';
import type { OpenWeatherMapService } from '../services/openweathermap.ts';
import { logError } from '../lib/redact.ts';
import { UpstreamUnavailableError } from '../lib/cache.ts';

export type WeatherSource = Pick<
  OpenWeatherMapService,
  'getCurrentWeather' | 'getHourlyForecast'
>;

const WEATHER_UNAVAILABLE_BODY = {
  error: 'Weather temporarily unavailable',
} as const;

/**
 * The service already logged the real failure once; an expected "no data"
 * outcome needs one line, not a stack trace. Anything else is logged in full.
 */
function logRouteError(err: unknown): void {
  if (err instanceof UpstreamUnavailableError) {
    console.warn('[Weather Route] upstream unavailable, no cached data');
    return;
  }
  logError('[Weather Route]', err);
}

/**
 * Create weather routes
 */
export function createWeatherRoutes(source: WeatherSource): Hono {
  const app = new Hono();

  /**
   * GET /api/weather/current
   * Returns current weather for the configured location
   */
  app.get('/current', async (c) => {
    try {
      const weather = await source.getCurrentWeather();
      return c.json(weather);
    } catch (err) {
      logRouteError(err);
      return c.json(WEATHER_UNAVAILABLE_BODY, 503);
    }
  });

  /**
   * GET /api/weather/forecast
   * Returns hourly forecast for the configured location
   */
  app.get('/forecast', async (c) => {
    try {
      const forecast = await source.getHourlyForecast();
      return c.json(forecast);
    } catch (err) {
      logRouteError(err);
      return c.json(WEATHER_UNAVAILABLE_BODY, 503);
    }
  });

  return app;
}
