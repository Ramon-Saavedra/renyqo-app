const assert = require('node:assert/strict');
const origin = 'https://renyqo-local.invalid';
async function waitApi() {
  const deadline = Date.now() + 45000;
  for (;;) {
    try {
      if (
        (
          await fetch('http://api:3000/api/v1/auth/csrf-token', {
            signal: AbortSignal.timeout(3000),
          })
        ).status === 200
      )
        return;
    } catch {
      /* Wait for the actual HTTP listener, not only the container. */
    }
    if (Date.now() > deadline) throw new Error('API readiness timed out');
    await require('node:timers/promises').setTimeout(500);
  }
}
class Client {
  constructor() {
    this.cookie = '';
  }
  async request(path, { method = 'GET', body, workspaceId, csrf = true } = {}) {
    let token;
    if (method !== 'GET' && csrf)
      token = (await this.request('/auth/csrf-token')).body.csrfToken;
    const headers = { origin, 'x-forwarded-proto': 'https' };
    if (this.cookie) headers.cookie = this.cookie;
    if (workspaceId) headers['x-workspace-id'] = workspaceId;
    if (token) headers['x-csrf-token'] = token;
    if (body && !(body instanceof FormData)) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(body);
    }
    const response = await fetch('http://api:3000/api/v1' + path, {
      method,
      headers,
      body,
      signal: AbortSignal.timeout(60000),
    });
    for (const value of response.headers.getSetCookie())
      this.cookie = value.split(';')[0];
    const bytes = Buffer.from(await response.arrayBuffer());
    return {
      status: response.status,
      body: response.headers.get('content-type')?.includes('application/json')
        ? JSON.parse(bytes.toString())
        : bytes,
    };
  }
  async login(email) {
    assert.equal(
      (
        await this.request('/auth/login', {
          method: 'POST',
          body: { email, password: 'RuntimeValidationOnly123!' },
        })
      ).status,
      200,
    );
    return this;
  }
  upload(application, request) {
    const form = new FormData();
    form.append(
      'file',
      new Blob(['%PDF-1.4\n% Synthetic runtime document\n%%EOF'], {
        type: 'application/pdf',
      }),
      'synthetic.pdf',
    );
    return this.request(
      `/applicant/applications/${application}/document-requests/${request}/document`,
      { method: 'POST', body: form },
    );
  }
}
module.exports = { Client, waitApi };
