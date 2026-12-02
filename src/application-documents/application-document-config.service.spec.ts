import { ConfigService } from '@nestjs/config';
import { ApplicationDocumentConfigService } from './application-document-config.service';

const storage = {
  DOCUMENTS_S3_BUCKET: 'worker-config-test',
  DOCUMENTS_AWS_ACCOUNT_ID: '111122223333',
  DOCUMENTS_GUARDDUTY_PLAN_ARN:
    'arn:aws:guardduty:eu-central-1:111122223333:malware-protection-plan/test',
  DOCUMENTS_SCAN_QUEUE_URL:
    'https://sqs.eu-central-1.amazonaws.com/111122223333/test',
};

describe('Dedicated document worker configuration', () => {
  it('starts validation with only the worker database credential', () => {
    const config = new ConfigService({
      ...storage,
      DOCUMENT_WORKER_DATABASE_URL:
        'postgresql://worker:secret@localhost/documents',
    });
    const reads = jest.spyOn(config, 'get');
    expect(() =>
      new ApplicationDocumentConfigService(config).validateWorker(),
    ).not.toThrow();
    expect(reads).not.toHaveBeenCalledWith('DATABASE_URL');
  });

  it('refuses to fall back to the API credential', () => {
    const config = new ConfigService({
      ...storage,
      DOCUMENT_WORKER_DATABASE_URL: '',
      DATABASE_URL: 'postgresql://api:secret@localhost/documents',
    });
    expect(() =>
      new ApplicationDocumentConfigService(config).validateWorker(),
    ).toThrow('configuration is incomplete');
  });

  it('rejects a non-PostgreSQL worker URL even when the API URL is valid', () => {
    const config = new ConfigService({
      ...storage,
      DOCUMENT_WORKER_DATABASE_URL: 'https://localhost/documents',
      DATABASE_URL: 'postgresql://api:secret@localhost/documents',
    });
    expect(() =>
      new ApplicationDocumentConfigService(config).validateWorker(),
    ).toThrow('Invalid worker database configuration');
  });
});
