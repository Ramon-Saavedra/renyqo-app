import { ApplicationMessageService } from './application-message.service';
import { ConversationSide } from '../generated/prisma/enums';

describe('ApplicationMessageService', () => {
  const service = new ApplicationMessageService();

  it('normalizes plain text without interpreting encoded markup', () => {
    expect(service.validateBody('  Grüße &lt;b&gt;\nhello  ')).toBe(
      'Grüße &lt;b&gt;\nhello',
    );
  });

  it.each(['', '\n\t ', '<script>alert(1)</script>', 'x'.repeat(4001)])(
    'rejects invalid input at the service boundary',
    (body) => {
      expect(() => service.validateBody(body)).toThrow();
    },
  );

  it('maps explicit message fields without actor or conversation metadata', () => {
    const dto = service.toDto({
      id: 'message-id',
      conversationId: 'internal-conversation-id',
      sequence: 1,
      senderType: ConversationSide.PROVIDER,
      body: 'Hello',
      createdAt: new Date(),
      readAt: null,
    });
    expect(Object.keys(dto).sort()).toEqual(
      ['id', 'sequence', 'senderType', 'body', 'createdAt', 'readAt'].sort(),
    );
    expect(dto).not.toHaveProperty('conversationId');
  });

  it('only exposes historical sender presentation to the provider audience', () => {
    const message = {
      id: 'm',
      sequence: 1,
      senderType: ConversationSide.PROVIDER,
      body: 'private',
      createdAt: new Date(),
      readAt: null,
      senderSnapshot: {
        snapshotVersion: 1,
        actorUserId: 'u',
        actorMembershipId: 'm',
        actorWorkspaceId: 'w',
        actorRoleAtTime: 'AGENT',
        actorDisplayNameAtTime: 'Historic name',
        actorColorAtTime: 'ROYAL_BLUE',
        capturedAt: new Date().toISOString(),
      },
    };
    expect(
      service.toDto(message, ConversationSide.PROVIDER).sender,
    ).toMatchObject({
      state: 'CAPTURED',
      snapshot: { actorDisplayNameAtTime: 'Historic name' },
    });
    expect(
      JSON.stringify(service.toDto(message, ConversationSide.APPLICANT)),
    ).not.toContain('Historic name');
    expect(
      service.toDto(
        { ...message, senderSnapshot: null },
        ConversationSide.PROVIDER,
      ).sender?.state,
    ).toBe('LEGACY_UNSNAPSHOTTED');
    expect(
      service.toDto(
        { ...message, senderType: ConversationSide.APPLICANT },
        ConversationSide.PROVIDER,
      ),
    ).not.toHaveProperty('sender');
  });

  it('exposes first-reader evidence only to providers and only after agency acknowledgement', () => {
    const message = {
      id: 'm',
      sequence: 2,
      senderType: ConversationSide.APPLICANT,
      body: 'Need to know',
      createdAt: new Date(),
      readAt: new Date(),
      firstReaderSnapshot: null,
    };
    expect(
      service.toDto(message, ConversationSide.PROVIDER).firstReader,
    ).toEqual({ state: 'LEGACY_UNSNAPSHOTTED', snapshot: null });
    expect(service.toDto(message)).not.toHaveProperty('firstReader');
    expect(
      service.toDto({ ...message, readAt: null }, ConversationSide.PROVIDER),
    ).not.toHaveProperty('firstReader');
    expect(
      JSON.stringify(service.toDto(message, ConversationSide.APPLICANT)),
    ).not.toContain('LEGACY_UNSNAPSHOTTED');
  });
});
