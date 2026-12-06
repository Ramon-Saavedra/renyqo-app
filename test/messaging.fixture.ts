import { CapabilityFixture } from './provider-capabilities.fixture';
import { ApplicationConversationService } from '../src/application-conversation/application-conversation.service';
import { ConversationSide } from '../src/generated/prisma/enums';
import type { ProviderActor } from '../src/provider-authorization/provider-listing-access';

export class MessagingFixture extends CapabilityFixture {
  get conversations() {
    return this.app.get(ApplicationConversationService);
  }
  async actor(w: { id: string }, userId: string): Promise<ProviderActor> {
    return { workspaceId: w.id, authority: await this.db.session(userId) };
  }
  send(applicationId: string, actor: ProviderActor, text = 'Private message') {
    return this.conversations.send(
      applicationId,
      actor,
      ConversationSide.PROVIDER,
      text,
    );
  }
}
