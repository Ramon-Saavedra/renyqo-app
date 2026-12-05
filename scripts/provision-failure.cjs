'use strict';

const CONFIGURATION = new Set([
  'Separate deployment and application credentials for the same database required',
  'Dedicated worker credential for the migration database required',
  'Invalid grant matrix',
  'Invalid table grant',
  'Invalid URL',
]);

const PRIVILEGE = new Set([
  'Unsafe existing application role',
  'Unsafe application object privileges',
  'Unsafe application grant role',
  'Unsafe application role graph',
  'Unsafe existing worker login',
  'Unsafe existing worker object privileges',
]);

const CONNECTION = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  '08000',
  '08001',
  '08003',
  '08004',
  '08006',
  '08007',
  '57P01',
  '57P02',
  '57P03',
  '53300',
  '3D000',
]);

const AUTHENTICATION = new Set(['28P01', '28000']);

function safeCode(value) {
  return typeof value === 'string' && /^[A-Z0-9]{1,15}$/.test(value)
    ? value
    : '';
}

function failureCode(error) {
  return (
    safeCode(error && error.code) ||
    safeCode(
      error && error.errors && error.errors[0] && error.errors[0].code,
    ) ||
    safeCode(error && error.cause && error.cause.code)
  );
}

function classifyProvisionFailure(error) {
  const message = error instanceof Error ? error.message : '';
  const code = failureCode(error);
  if (CONFIGURATION.has(message)) return { category: 'configuration', code };
  if (PRIVILEGE.has(message) || code === '42501') {
    return { category: 'privilege', code };
  }
  if (AUTHENTICATION.has(code)) return { category: 'authentication', code };
  if (CONNECTION.has(code)) return { category: 'connection', code };
  return { category: 'unexpected', code };
}

function reportProvisionFailure(scope, error) {
  const failure = classifyProvisionFailure(error);
  const prefix =
    scope === 'application'
      ? 'Application runtime provisioning failed; no credential fallback is permitted.'
      : 'Document worker credential provisioning failed.';
  console.error(
    `${prefix} reason=${failure.category}${
      failure.code ? ` code=${failure.code}` : ''
    }`,
  );
  process.exitCode = 1;
}

module.exports = {
  classifyProvisionFailure,
  reportProvisionFailure,
};
