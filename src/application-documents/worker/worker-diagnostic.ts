// Never serialize upstream messages, stacks, request bodies or arbitrary error fields.
export function workerDiagnostic(error: unknown): {
  category: string;
  code: string;
} {
  const value = error as {
    name?: unknown;
    code?: unknown;
    cause?: { code?: unknown };
  } | null;
  const codes = [value?.name, value?.code, value?.cause?.code];
  const categories: Record<string, string[]> = {
    STORAGE_RESOURCE_MISSING: [
      'NoSuchBucket',
      'NoSuchKey',
      'NoSuchVersion',
      'NotFound',
    ],
    MISSING_QUEUE: [
      'QueueDoesNotExist',
      'AWS.SimpleQueueService.NonExistentQueue',
    ],
    TLS_FAILURE: [
      'EPROTO',
      'ERR_TLS_CERT_ALTNAME_INVALID',
      'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
      'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
      'SELF_SIGNED_CERT_IN_CHAIN',
      'CERT_HAS_EXPIRED',
      'DEPTH_ZERO_SELF_SIGNED_CERT',
    ],
    ENDPOINT_FAILURE: ['ENOTFOUND', 'EAI_AGAIN'],
    AUTHORIZATION_FAILURE: [
      'AccessDenied',
      'AccessDeniedException',
      'InvalidClientTokenId',
      'CredentialsProviderError',
      '42501',
      '28P01',
    ],
    DATABASE_FAILURE: [
      'PrismaClientInitializationError',
      'P1001',
      'P1002',
      '57P01',
      '08006',
    ],
    INVALID_CONFIGURATION: ['ServiceUnavailableException', 'TypeError'],
    TEMPORARY_UNAVAILABILITY: [
      'ECONNREFUSED',
      'ECONNRESET',
      'ETIMEDOUT',
      'TimeoutError',
      'AbortError',
    ],
  };
  for (const [category, allowed] of Object.entries(categories)) {
    const code = allowed.find((candidate) => codes.includes(candidate));
    if (code) return { category, code };
  }
  return { category: 'UNCLASSIFIED_FAILURE', code: 'UNKNOWN' };
}
