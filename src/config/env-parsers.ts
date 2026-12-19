export function envToken(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  throw new Error('Invalid environment value type');
}

export function parseBooleanEnv(
  value: unknown,
  fallback: boolean,
  label: string,
): boolean {
  const token = envToken(value);
  if (token === '') return fallback;
  const normalized = token.toLowerCase();
  if (normalized === 'true' || normalized === '1') return true;
  if (normalized === 'false' || normalized === '0') return false;
  throw new Error(`Invalid boolean environment value for ${label}`);
}

export function parseStrictBooleanEnv(
  value: unknown,
  allowed: readonly string[],
  label: string,
): boolean {
  const normalized = envToken(value) || 'false';
  if (!allowed.includes(normalized)) throw new Error(`Invalid ${label}`);
  return normalized === 'true' || normalized === '1';
}

export function parsePositiveIntEnv(
  value: unknown,
  fallback: number,
  label: string,
): number {
  const text = envToken(value);
  if (text === '') return fallback;
  const parsed = Number.parseInt(text, 10);
  if (!Number.isFinite(parsed) || parsed < 1) {
    throw new Error(`Invalid positive integer environment value for ${label}`);
  }
  return parsed;
}

export function parseSafePositiveIntEnv(
  value: unknown,
  fallback: number,
  label: string,
): number {
  const text = envToken(value);
  if (text === '') return fallback;
  const parsed = Number(text);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`Invalid ${label}`);
  }
  return parsed;
}

export function parseBoundedIntEnv(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
  label: string,
): number {
  const text = envToken(value);
  if (text === '') return fallback;
  const parsed = Number(text);
  if (
    !/^\d+$/.test(text) ||
    !Number.isSafeInteger(parsed) ||
    parsed < min ||
    parsed > max
  ) {
    throw new Error(`${label} must be an integer between ${min} and ${max}`);
  }
  return parsed;
}
