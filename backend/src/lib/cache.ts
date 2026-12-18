/**
 * A cached value, flagged when it is being served past its TTL because the
 * upstream could not be reached. Stale data is served for at most
 * `maxStaleMs` after it was loaded.
 */
export interface Cached<T> {
  data: T;
  stale: boolean;
}

/**
 * Thrown when there is no cached value and the upstream cannot be reached.
 * The message is fixed and no cause is attached, so nothing from the upstream
 * failure (URLs, API keys) can leak through it.
 */
export class UpstreamUnavailableError extends Error {
  constructor() {
    super('Upstream unavailable');
    this.name = 'UpstreamUnavailableError';
  }
}

interface CachedResourceOptions<T> {
  load: () => Promise<T>;
  ttlMs: number;
  backoffMs: number;
  maxStaleMs: number;
  now?: () => number;
}

/**
 * Single-value cache with single-flight loading, stale-on-error (up to
 * `maxStaleMs` old) and a negative backoff after failures. Does not log;
 * callers handle reporting.
 */
export class CachedResource<T> {
  private readonly load: () => Promise<T>;
  private readonly ttlMs: number;
  private readonly backoffMs: number;
  private readonly maxStaleMs: number;
  private readonly now: () => number;

  private value: { data: T; loadedAt: number } | undefined;
  private failedAt: number | undefined;
  private inFlight: Promise<Cached<T>> | undefined;

  constructor(opts: CachedResourceOptions<T>) {
    this.load = opts.load;
    this.ttlMs = opts.ttlMs;
    this.backoffMs = opts.backoffMs;
    this.maxStaleMs = opts.maxStaleMs;
    this.now = opts.now ?? Date.now;
  }

  get(): Promise<Cached<T>> {
    if (this.value && this.now() - this.value.loadedAt < this.ttlMs) {
      return Promise.resolve({ data: this.value.data, stale: false });
    }

    if (this.inFlight) {
      return this.inFlight;
    }

    if (
      this.failedAt !== undefined && this.now() - this.failedAt < this.backoffMs
    ) {
      return this.staleOrThrow();
    }

    this.inFlight = this.refresh().finally(() => {
      this.inFlight = undefined;
    });
    return this.inFlight;
  }

  private async refresh(): Promise<Cached<T>> {
    try {
      // `await` inside try also catches a synchronous throw from load().
      const data = await this.load();
      this.value = { data, loadedAt: this.now() };
      this.failedAt = undefined;
      return { data, stale: false };
    } catch {
      this.failedAt = this.now();
      return this.staleOrThrow();
    }
  }

  private staleOrThrow(): Promise<Cached<T>> {
    if (this.value && this.now() - this.value.loadedAt < this.maxStaleMs) {
      return Promise.resolve({ data: this.value.data, stale: true });
    }
    return Promise.reject(new UpstreamUnavailableError());
  }
}
