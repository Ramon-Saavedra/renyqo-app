const assert = require('node:assert/strict');
const membershipsSql =
  'SELECT m.id,m.user_id,m.workspace_id FROM workspace_memberships m JOIN listings l ON l.workspace_id=m.workspace_id WHERE l.id=$1::uuid';
function assertNotificationContext(data) {
  const seen = new Set();
  const members = new Map(data.memberships.map((m) => [m.id, m]));
  for (const n of data.notifications) {
    const key = n.source_activity_id + ':' + n.recipient_id;
    assert.ok(!seen.has(key), 'unique source/recipient');
    seen.add(key);
    const app = data.applications.find((a) => a.id === n.application_id);
    assert.ok(app);
    if (n.recipient_side === 'APPLICANT') {
      assert.equal(n.recipient_id, app.applicant_id);
      assert.equal(n.workspace_id, null);
      assert.equal(n.recipient_membership_id, null);
    } else {
      assert.equal(n.recipient_side, 'PROVIDER');
      const member = members.get(n.recipient_membership_id);
      assert.ok(member);
      assert.equal(member.workspace_id, n.workspace_id);
      assert.equal(member.user_id, n.recipient_id);
    }
  }
}
module.exports = { assertNotificationContext, membershipsSql };
