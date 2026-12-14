import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { OutboxModule } from '../outbox/outbox.module';
import { NotificationProducer } from './notification-producer.service';
import { NotificationService } from './notification.service';
import { NotificationRetention } from './notification-retention.service';
import { NotificationsController } from './notifications.controller';
import { ProviderDeliveryModule } from '../provider-delivery/provider-delivery.module';
import { ProviderAuthorizationModule } from '../provider-authorization/provider-authorization.module';
import { ProviderNotificationScope } from './provider-notification-scope';
@Module({
  imports: [
    PrismaModule,
    OutboxModule,
    ProviderDeliveryModule,
    ProviderAuthorizationModule,
  ],
  controllers: [NotificationsController],
  providers: [
    NotificationProducer,
    NotificationService,
    NotificationRetention,
    ProviderNotificationScope,
  ],
  exports: [NotificationProducer],
})
export class NotificationsModule {}
