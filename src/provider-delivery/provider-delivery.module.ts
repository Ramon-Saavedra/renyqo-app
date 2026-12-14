import { Module } from '@nestjs/common';
import { ProviderRecipientResolver } from './provider-recipient-resolver';

@Module({
  providers: [ProviderRecipientResolver],
  exports: [ProviderRecipientResolver],
})
export class ProviderDeliveryModule {}
