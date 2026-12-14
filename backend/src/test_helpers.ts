export function assert(cond: unknown, msg?: string): asserts cond {
  if (!cond) {
    throw new Error(msg ?? 'Assertion failed');
  }
}

export function assertEquals<T>(actual: T, expected: T, msg?: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    throw new Error(
      `${
        msg ? msg + ': ' : ''
      }values are not equal\n  actual:   ${a}\n  expected: ${e}`,
    );
  }
}

export interface ConsoleCapture {
  output(): string;
  restore(): void;
}

export function captureConsole(): ConsoleCapture {
  const original = {
    log: console.log,
    error: console.error,
    warn: console.warn,
  };
  const lines: string[] = [];
  const record = (...args: unknown[]) => {
    lines.push(
      args.map((a) => (typeof a === 'string' ? a : Deno.inspect(a))).join(' '),
    );
  };
  console.log = record;
  console.error = record;
  console.warn = record;
  return {
    output: () => lines.join('\n'),
    restore: () => {
      console.log = original.log;
      console.error = original.error;
      console.warn = original.warn;
    },
  };
}
