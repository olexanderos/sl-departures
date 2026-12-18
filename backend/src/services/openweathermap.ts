import type { Env } from '../lib/env.ts';
import { type Cached, CachedResource } from '../lib/cache.ts';
import { logError } from '../lib/redact.ts';
import {
  type CurrentWeather,
  type HourlyForecast,
  type HourlyForecastItem,
  type OpenWeatherCurrentResponse,
  openWeatherCurrentSchema,
  type OpenWeatherForecastResponse,
  openWeatherForecastSchema,
} from '../schemas/weather.ts';

const OPENWEATHERMAP_BASE_URL = 'https://api.openweathermap.org/data/2.5';
const ERROR_BACKOFF_MS = 60_000;
const MAX_STALE_MS = 6 * 60 * 60_000;
const FETCH_TIMEOUT_MS = 10_000;

interface ServiceDeps {
  fetch?: typeof fetch;
  now?: () => number;
  fetchTimeoutMs?: number;
}

/**
 * OpenWeatherMap API service with caching.
 *
 * The API key travels in the request URL, and runtime fetch errors embed that
 * URL in their message. Nothing thrown from a failed request is ever allowed
 * to escape: failures are logged (redacted) here and rethrown as a fixed
 * message with no cause.
 */
export class OpenWeatherMapService {
  private readonly env: Env;
  private readonly fetchFn: typeof fetch;
  private readonly fetchTimeoutMs: number;
  private readonly currentWeather: CachedResource<CurrentWeather>;
  private readonly forecast: CachedResource<HourlyForecast>;

  constructor(env: Env, deps: ServiceDeps = {}) {
    this.env = env;
    this.fetchFn = deps.fetch ?? globalThis.fetch;
    this.fetchTimeoutMs = deps.fetchTimeoutMs ?? FETCH_TIMEOUT_MS;
    const ttlMs = env.CACHE_TTL_MINUTES * 60_000;

    this.currentWeather = new CachedResource({
      load: () =>
        this.load(
          'weather',
          (raw) =>
            this.transformCurrentWeather(openWeatherCurrentSchema.parse(raw)),
        ),
      ttlMs,
      backoffMs: ERROR_BACKOFF_MS,
      maxStaleMs: MAX_STALE_MS,
      now: deps.now,
    });
    this.forecast = new CachedResource({
      load: () =>
        this.load(
          'forecast',
          (raw) => this.transformForecast(openWeatherForecastSchema.parse(raw)),
        ),
      ttlMs,
      backoffMs: ERROR_BACKOFF_MS,
      maxStaleMs: MAX_STALE_MS,
      now: deps.now,
    });
  }

  /**
   * Get current weather data
   */
  async getCurrentWeather(): Promise<CurrentWeather & { stale: boolean }> {
    return withStale(await this.currentWeather.get());
  }

  /**
   * Get hourly forecast data
   */
  async getHourlyForecast(): Promise<HourlyForecast & { stale: boolean }> {
    return withStale(await this.forecast.get());
  }

  /**
   * Fetch, validate and transform one endpoint. Any failure is logged once
   * (redacted) and rethrown as a fixed error carrying nothing from upstream.
   */
  private async load<T>(
    path: 'weather' | 'forecast',
    parse: (raw: unknown) => T,
  ): Promise<T> {
    try {
      return parse(await this.fetchJson(path));
    } catch (err) {
      logError('[OpenWeatherMap]', err);
      throw new Error('OpenWeatherMap request failed');
    }
  }

  private async fetchJson(path: 'weather' | 'forecast'): Promise<unknown> {
    const url = new URL(`${OPENWEATHERMAP_BASE_URL}/${path}`);
    url.searchParams.set('lat', this.env.WEATHER_LAT.toString());
    url.searchParams.set('lon', this.env.WEATHER_LON.toString());
    url.searchParams.set('appid', this.env.OPENWEATHERMAP_API_KEY);
    url.searchParams.set('units', 'metric');

    // Call as a plain function: a detached globalThis.fetch needs no `this`.
    const fetchFn = this.fetchFn;
    const response = await fetchFn(url.toString(), {
      // A hung upstream would otherwise pin the single-flight promise forever.
      signal: AbortSignal.timeout(this.fetchTimeoutMs),
    });

    if (!response.ok) {
      // The body is deliberately not read: upstream may echo the key back.
      await response.body?.cancel();
      throw new Error(
        `OpenWeatherMap responded with status ${response.status}`,
      );
    }

    try {
      return await response.json();
    } catch (err) {
      // The parser's message can quote the body, so replace it. Anything else
      // (e.g. an abort/timeout while reading the body) carries no URL or body
      // and is rethrown unchanged so it is reported for what it is.
      if (err instanceof SyntaxError) {
        throw new Error('OpenWeatherMap returned invalid JSON');
      }
      throw err;
    }
  }

  /**
   * Transform OpenWeatherMap current weather response to our domain type
   */
  private transformCurrentWeather(
    data: OpenWeatherCurrentResponse,
  ): CurrentWeather {
    const weather = data.weather[0];

    return {
      temperature: Math.round(data.main.temp),
      feelsLike: Math.round(data.main.feels_like),
      humidity: data.main.humidity,
      description: this.capitalizeFirst(weather?.description || 'Unknown'),
      icon: weather?.icon || '01d',
      windSpeed: Math.round(data.wind.speed * 10) / 10,
      pressure: data.main.pressure,
      clouds: data.clouds.all,
      sunrise: this.formatTime(data.sys.sunrise, data.timezone),
      sunset: this.formatTime(data.sys.sunset, data.timezone),
      location: data.name,
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Transform OpenWeatherMap forecast response to our domain type
   */
  private transformForecast(data: OpenWeatherForecastResponse): HourlyForecast {
    // Take the next 24 hours (8 entries at 3-hour intervals)
    const hours: HourlyForecastItem[] = data.list.slice(0, 8).map((item) => {
      const weather = item.weather[0];

      return {
        time: this.formatTime(item.dt, data.city.timezone),
        temperature: Math.round(item.main.temp),
        feelsLike: Math.round(item.main.feels_like),
        description: this.capitalizeFirst(weather?.description || 'Unknown'),
        icon: weather?.icon || '01d',
        precipitation: Math.round(item.pop * 100),
        humidity: item.main.humidity,
        windSpeed: Math.round(item.wind.speed * 10) / 10,
      };
    });

    return {
      location: data.city.name,
      hours,
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Format Unix timestamp to HH:MM format
   */
  private formatTime(unixTimestamp: number, timezoneOffset: number): string {
    const date = new Date((unixTimestamp + timezoneOffset) * 1000);
    const hours = date.getUTCHours().toString().padStart(2, '0');
    const minutes = date.getUTCMinutes().toString().padStart(2, '0');
    return `${hours}:${minutes}`;
  }

  /**
   * Capitalize the first letter of a string
   */
  private capitalizeFirst(str: string): string {
    return str.charAt(0).toUpperCase() + str.slice(1);
  }
}

function withStale<T extends object>(
  cached: Cached<T>,
): T & { stale: boolean } {
  return { ...cached.data, stale: cached.stale };
}
