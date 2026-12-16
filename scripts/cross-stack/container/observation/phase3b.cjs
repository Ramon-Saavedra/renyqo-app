const assert = require('node:assert/strict');

async function observePhase3b(client, proof, nonce, report) {
  for (const s of proof.scenarios) {
    try {
      const messages = (
        await client.query(
          `SELECT am.id, am.conversation_id, am.sequence, am.sender_membership_id, am.sender_snapshot,
             am.first_reader_membership_id, am.read_at, upper(am.sender_type::text) sender_type
           FROM application_messages am
           WHERE am.conversation_id = $1::uuid ORDER BY am.sequence`,
          [s.conversationId],
        )
      ).rows;
      const conversation = (
        await client.query(
          'SELECT id, application_id FROM application_conversations WHERE application_id = $1::uuid',
          [s.applicationId],
        )
      ).rows;
      assert.equal(conversation.length, 1);
      assert.equal(conversation[0].id, s.conversationId);
      assert.equal(conversation[0].application_id, s.applicationId);
      if (s.name === 'membership-revocation') {
        const member = (
          await client.query(
            'SELECT m.status,l.responsible_membership_id FROM workspace_memberships m JOIN listings l ON l.workspace_id=m.workspace_id WHERE m.id=$1::uuid AND l.id=$2::uuid',
            [s.agentMembershipId, s.listingId],
          )
        ).rows[0];
        assert.equal(member.status, 'SUSPENDED');
        assert.equal(member.responsible_membership_id, s.agentMembershipId);
      }
      if (s.name === 'messaging-tenant-isolation') {
        assert.ok(s.agentDenied);
        assert.equal(messages.length, 0);
      } else {
        const expected = [
          'team-messaging-thread',
          'personal-review-dual-member',
        ].includes(s.name)
          ? 3
          : 1;
        assert.equal(
          messages.length,
          expected,
          'exact persisted message count',
        );
        for (const [index, message] of messages.entries()) {
          assert.equal(message.sequence, index + 1);
          if (message.sender_type === 'PROVIDER') {
            assert.ok(
              [s.providerMembershipId, s.agentMembershipId].includes(
                message.sender_membership_id,
              ),
            );
            assert.ok(message.sender_snapshot);
          } else {
            assert.equal(message.sender_type, 'APPLICANT');
            assert.equal(message.sender_membership_id, null);
            assert.equal(message.sender_snapshot, null);
          }
        }
        if (s.name === 'team-messaging-thread') {
          assert.equal(
            messages[1].sender_membership_id,
            s.providerMembershipId,
          );
          assert.equal(messages[2].sender_membership_id, s.agentMembershipId);
        }
        if (s.name === 'personal-review-dual-member') {
          for (const message of messages) {
            assert.ok(message.read_at);
            assert.equal(
              message.first_reader_membership_id,
              s.providerMembershipId,
            );
          }
          const reads = (
            await client.query(
              'SELECT membership_id,through_sequence FROM conversation_member_read_states WHERE conversation_id=$1::uuid',
              [s.conversationId],
            )
          ).rows;
          assert.equal(
            reads.find((r) => r.membership_id === s.providerMembershipId)
              ?.through_sequence,
            3,
          );
          assert.equal(
            reads.find((r) => r.membership_id === s.agentMembershipId)
              ?.through_sequence ?? 0,
            0,
          );
        }
      }
      for (const event of s.events || []) {
        const stored = (
          await client.query(
            'SELECT id,type,application_id,conversation_id,schema_version FROM outbox_events WHERE id=$1::uuid',
            [event.eventId],
          )
        ).rows[0];
        assert.ok(stored, 'observed event has persisted outbox source');
        assert.equal(stored.type, event.type);
        assert.equal(stored.application_id, s.applicationId);
        assert.equal(stored.conversation_id, event.conversationId ?? null);
        assert.equal(stored.schema_version, event.schemaVersion);
        assert.equal(event.workspaceId, s.workspaceId);
        assert.ok(
          [s.providerMembershipId, s.agentMembershipId].includes(
            event.membershipId,
          ),
        );
      }
      report.observations.push({
        scenario: s.name,
        messages: messages.length,
        conversation: conversation[0].id,
      });
    } catch (error) {
      report.errors.push(`${s.name}: ${error.message}`);
    }
  }
}

module.exports = { observePhase3b };
