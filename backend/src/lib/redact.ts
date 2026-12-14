const APPID_PATTERN = /appid=[^&\s)"']+/gi;

export function redact(text: string): string {
  return text.replace(APPID_PATTERN, 'appid=***');
}

export function logError(label: string, err: unknown): void {
  console.error(label, redact(Deno.inspect(err)));
}
