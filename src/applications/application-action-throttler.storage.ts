import { Injectable } from '@nestjs/common';

import { InMemoryRateLimitStorage } from '../security/in-memory-rate-limit.storage';

@Injectable()
export class ApplicationActionThrottlerStorage extends InMemoryRateLimitStorage {}
