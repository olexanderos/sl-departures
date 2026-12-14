import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';
import { prettyJSON } from 'hono/pretty-json';

import type { Env } from './lib/env.ts';
import { logError } from './lib/redact.ts';
import { OpenWeatherMapService } from './services/openweathermap.ts';
import { createHealthRoutes } from './routes/health.ts';
import { createWeatherRoutes, type WeatherSource } from './routes/weather.ts';

export interface AppDeps {
  weatherService?: WeatherSource;
}

const INTERNAL_ERROR_BODY = { error: 'Internal Server Error' } as const;

/**
 * Build the Hono app. Has no side effects (no env loading, no server start)
 * so tests can drive it with `app.request(...)`.
 */
export function createApp(env: Env, deps: AppDeps = {}): Hono {
  const weatherService = deps.weatherService ??
    new OpenWeatherMapService(env);

  const app = new Hono();

  // Global middleware
  app.use('*', logger());
  app.use('*', prettyJSON());

  // CORS configuration - origins controlled by CORS_ORIGINS env var
  app.use(
    '*',
    cors({
      origin: env.CORS_ORIGINS,
      allowMethods: ['GET', 'OPTIONS'],
      allowHeaders: ['Content-Type'],
      exposeHeaders: ['Content-Length'],
      maxAge: 86400,
    }),
  );

  // Mount routes
  app.route('/health', createHealthRoutes());
  app.route('/api/weather', createWeatherRoutes(weatherService));

  // Root endpoint
  app.get('/', (c) => {
    return c.json({
      name: 'Weather API',
      version: '0.1.0',
      endpoints: {
        health: '/health',
        currentWeather: '/api/weather/current',
        forecast: '/api/weather/forecast',
      },
      documentation: 'https://github.com/your-repo/departures',
    });
  });

  // 404 handler
  app.notFound((c) => {
    return c.json(
      {
        error: 'Not Found',
        message: `Route ${c.req.path} not found`,
        statusCode: 404,
      },
      404,
    );
  });

  // Global error handler: log (redacted), never echo the error to the client
  app.onError((err, c) => {
    logError('[Global Error]', err);
    return c.json(INTERNAL_ERROR_BODY, 500);
  });

  return app;
}
