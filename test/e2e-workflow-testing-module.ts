import type { CanActivate } from '@nestjs/common';
import { Test, type TestingModuleBuilder } from '@nestjs/testing';

import { AppModule } from '../src/app.module';
import { AuthAbuseThrottlerGuard } from '../src/auth/guards/auth-abuse-throttler.guard';

const passthroughAuthAbuseGuard: CanActivate = {
  canActivate: () => true,
};

/** Workflow E2E suites disable auth-abuse throttling so repeated register/login fixtures stay stable. */
export function createE2eWorkflowTestingModule(): TestingModuleBuilder {
  return Test.createTestingModule({ imports: [AppModule] })
    .overrideGuard(AuthAbuseThrottlerGuard)
    .useValue(passthroughAuthAbuseGuard);
}
