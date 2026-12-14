import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { RealtimeEventRouter } from './realtime-event-router.service';
import { RealtimeConfigService } from './realtime-config.service';
import { RealtimeConnectionsService } from './realtime-connections.service';
import type { RealtimeEvent } from './realtime-event';

@Injectable()
export class RealtimeDeliveryService implements OnModuleInit, OnModuleDestroy {
  private ready = false;
  constructor(
    private readonly config: RealtimeConfigService,
    private readonly connections: RealtimeConnectionsService,
    private readonly router: RealtimeEventRouter,
  ) {}
  onModuleInit(): void {
    if (this.config.enabled) this.ready = true;
  }
  start(): void {
    this.ready = true;
  }
  assertReady(): void {
    if (!this.ready) throw new Error('Realtime transport unavailable');
  }
  async publish(
    event: RealtimeEvent,
    recipients: readonly string[],
    signal: AbortSignal,
  ): Promise<void> {
    this.assertReady();
    const connections = await this.connections.eligible(recipients);
    if (signal.aborted) throw new Error('Realtime publication cancelled');
    if (!this.ready || this.connections.isStopped())
      throw new Error('Realtime transport unavailable');
    const authorized = await this.router.routes(event);
    if (signal.aborted) throw new Error('Realtime publication cancelled');
    for (const { socket, identity } of connections) {
      if (
        identity.sessionExpiresAt &&
        identity.sessionExpiresAt.getTime() <= Date.now()
      ) {
        socket.disconnect(true);
        continue;
      }
      for (const route of authorized) {
        if (route.userId !== identity.userId) continue;
        if (identity.role === 'PROVIDER') {
          const bound = identity.providerScope,
            current = route.providerScope;
          if (
            !bound ||
            !current ||
            bound.workspaceId !== current.workspaceId ||
            bound.membershipId !== current.membershipId ||
            bound.membershipRevision !== current.membershipRevision ||
            bound.ownershipRevision !== current.ownershipRevision
          )
            continue;
        } else if (route.providerScope) continue;
        if (socket.connected && this.ready && !this.connections.isStopped())
          socket.emit('domain-event', route.event);
      }
    }
  }
  onModuleDestroy(): void {
    this.ready = false;
  }
}
