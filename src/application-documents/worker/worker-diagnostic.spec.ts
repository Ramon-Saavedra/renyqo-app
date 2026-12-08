import { workerDiagnostic } from './worker-diagnostic';

describe('Worker operational diagnostics', () => {
  it.each([
    ['QueueDoesNotExist', 'MISSING_QUEUE'],
    ['ERR_TLS_CERT_ALTNAME_INVALID', 'TLS_FAILURE'],
    ['ENOTFOUND', 'ENDPOINT_FAILURE'],
    ['AccessDenied', 'AUTHORIZATION_FAILURE'],
    ['28P01', 'AUTHORIZATION_FAILURE'],
    ['P1001', 'DATABASE_FAILURE'],
    ['ServiceUnavailableException', 'INVALID_CONFIGURATION'],
    ['ECONNREFUSED', 'TEMPORARY_UNAVAILABILITY'],
  ])('classifies %s without disclosing error details', (code, category) => {
    expect(
      workerDiagnostic({ code, message: 'secret', body: 'document' }),
    ).toEqual({ code, category });
  });
  it('does not expose arbitrary error names or fields', () => {
    expect(
      workerDiagnostic({ name: 'credential=secret', stack: 'private' }),
    ).toEqual({
      category: 'UNCLASSIFIED_FAILURE',
      code: 'UNKNOWN',
    });
    expect(workerDiagnostic(null).code).toBe('UNKNOWN');
  });
});
