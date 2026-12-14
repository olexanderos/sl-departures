import { assert, assertEquals, captureConsole } from '../test_helpers.ts';
import { logError, redact } from './redact.ts';

const URL_WITH_KEY =
  'https://api.openweathermap.org/data/2.5/weather?lat=1&appid=SECRET_KEY&units=metric';

Deno.test('redact masks appid in the middle of a query string', () => {
  const out = redact('GET /weather?lat=1&appid=SECRET&units=metric');
  assert(out.includes('appid=***'), out);
  assert(!out.includes('SECRET'), out);
  assertEquals(out, 'GET /weather?lat=1&appid=***&units=metric');
});

Deno.test('redact masks appid followed by a closing paren', () => {
  const out = redact(
    'error sending request for url (https://x/y?appid=SECRET)',
  );
  assert(!out.includes('SECRET'), out);
  assertEquals(out, 'error sending request for url (https://x/y?appid=***)');
});

Deno.test('redact is case-insensitive and masks every occurrence', () => {
  const out = redact('APPID=ONE and appid=TWO "appid=THREE" \'appid=FOUR\'');
  assert(!/ONE|TWO|THREE|FOUR/.test(out), out);
});

Deno.test('redact leaves text without appid unchanged', () => {
  assertEquals(redact('nothing to see here'), 'nothing to see here');
});

Deno.test('logError output never contains the key, including from cause', () => {
  const err = new TypeError('fetch failed', {
    cause: new Error(
      `error sending request for url (${URL_WITH_KEY})`,
    ),
  });
  const capture = captureConsole();
  try {
    logError('weather fetch failed:', err);
  } finally {
    capture.restore();
  }
  const output = capture.output();
  assert(output.includes('weather fetch failed:'), output);
  assert(output.includes('appid=***'), output);
  assert(!output.includes('SECRET_KEY'), output);
});
