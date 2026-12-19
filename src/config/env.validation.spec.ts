import 'reflect-metadata';
import { validateEnv } from './env.validation';

function baseConfig(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    NODE_ENV: 'development',
    PORT: 3000,
    DATABASE_URL: 'postgresql://renyqo_api:secret@localhost:5433/renyqo_dev',
    SESSION_SECRET: 'x'.repeat(32),
    CLOUDINARY_FOLDER: 'renyqo',
    OPENAI_API_KEY: 'test-key',
    OPENAI_LISTING_MODEL: 'gpt-test',
    OPENAI_TRANSCRIPTION_MODEL: 'whisper-test',
    AI_RATE_LIMIT_WINDOW_MS: 60000,
    AI_TEXT_RATE_LIMIT: 10,
    AI_PDF_RATE_LIMIT: 3,
    AI_AUDIO_RATE_LIMIT: 3,
    ...overrides,
  };
}

describe('validateEnv operational configuration', () => {
  it('rejects outbox dispatch without realtime', () => {
    expect(() =>
      validateEnv({
        ...baseConfig(),
        OUTBOX_DISPATCH_ENABLED: 'true',
        REALTIME_ENABLED: 'false',
      }),
    ).toThrow(/OUTBOX_DISPATCH_ENABLED requires REALTIME_ENABLED=true/);
  });

  it('requires FRONTEND_URL when realtime is enabled', () => {
    expect(() =>
      validateEnv({
        ...baseConfig(),
        REALTIME_ENABLED: 'true',
      }),
    ).toThrow(/FRONTEND_URL required for realtime/);
  });

  it('rejects migration administrator as DATABASE_URL', () => {
    expect(() =>
      validateEnv({
        ...baseConfig({
          DATABASE_URL:
            'postgresql://renyqo:renyqo_dev@localhost:5433/renyqo_dev',
          MIGRATION_DATABASE_URL:
            'postgresql://renyqo:renyqo_dev@localhost:5433/renyqo_dev',
        }),
      }),
    ).toThrow(/must not use the migration administrator login/);
  });

  it('rejects APPLICATION_DATABASE_URL divergent from DATABASE_URL', () => {
    expect(() =>
      validateEnv({
        ...baseConfig({
          APPLICATION_DATABASE_URL:
            'postgresql://other:secret@localhost:5433/renyqo_dev',
        }),
      }),
    ).toThrow(/same runtime database login/);
  });

  it('skips database URL contract checks in test profile', () => {
    expect(() =>
      validateEnv({
        ...baseConfig({ NODE_ENV: 'test' }),
        DATABASE_URL:
          'postgresql://renyqo:renyqo_dev@localhost:5433/renyqo_e2e',
        MIGRATION_DATABASE_URL:
          'postgresql://renyqo:renyqo_dev@localhost:5433/renyqo_e2e',
      }),
    ).not.toThrow();
  });

  it('requires FRONTEND_URL in production', () => {
    expect(() =>
      validateEnv({
        ...baseConfig({ NODE_ENV: 'production' }),
        AWS_REGION: 'eu-central-1',
        SES_FROM_EMAIL: 'no-reply@example.com',
        CLOUDINARY_CLOUD_NAME: 'cloud',
        CLOUDINARY_API_KEY: 'key',
        CLOUDINARY_API_SECRET: 'secret',
      }),
    ).toThrow(/FRONTEND_URL is required in production/);
  });
});
