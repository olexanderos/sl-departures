import { createApp } from './app.ts';
import { loadEnv } from './lib/env.ts';

// Load and validate environment variables
const env = loadEnv();

const app = createApp(env);

// Start server
const port = env.PORT;

console.log(`
╔═══════════════════════════════════════════════════╗
║           Weather API Server Starting             ║
╠═══════════════════════════════════════════════════╣
║  Port:     ${port.toString().padEnd(38)}║
║  Location: ${env.WEATHER_LAT}, ${env.WEATHER_LON.toString().padEnd(24)}║
║  Cache:    ${env.CACHE_TTL_MINUTES} minutes TTL${' '.repeat(26)}║
╚═══════════════════════════════════════════════════╝
`);

Deno.serve({ port }, app.fetch);
