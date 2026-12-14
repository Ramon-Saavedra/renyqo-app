import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthenticatedGuard } from '../auth/guards/authenticated.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { SafeUser } from '../users/types/safe-user.type';
import { NotificationService } from './notification.service';
import {
  NotificationParamsDto,
  NotificationQueryDto,
  NotificationReadAllDto,
} from './notification.dto';
import type { Request } from 'express';
import { providerActorFromRequest } from '../provider-authorization/provider-listing-access';

const providerActor = (user: SafeUser, request: Request) =>
  user.role === 'PROVIDER' ? providerActorFromRequest(request) : undefined;

@Controller('me/notifications')
@UseGuards(AuthenticatedGuard)
export class NotificationsController {
  constructor(private readonly service: NotificationService) {}
  @Get() list(
    @CurrentUser() user: SafeUser,
    @Query() query: NotificationQueryDto,
    @Req() request: Request,
  ) {
    return this.service.list(user.id, query, providerActor(user, request));
  }
  @Get('unread-count') unread(
    @CurrentUser() user: SafeUser,
    @Req() request: Request,
  ) {
    return this.service.unread(user.id, providerActor(user, request));
  }
  @Post('read-all')
  @HttpCode(200)
  all(
    @CurrentUser() user: SafeUser,
    @Body() body: NotificationReadAllDto,
    @Req() request: Request,
  ) {
    return this.service.markAllRead(
      user.id,
      new Date(body.throughCreatedAt),
      providerActor(user, request),
    );
  }
  @Post(':notificationId/read')
  @HttpCode(200)
  read(
    @CurrentUser() user: SafeUser,
    @Param() params: NotificationParamsDto,
    @Req() request: Request,
  ) {
    return this.service.markRead(
      user.id,
      params.notificationId,
      providerActor(user, request),
    );
  }
}
