import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { apiErrorSchema, chatTurnStreamEventSchema, documentListSchema, documentSummarySchema } from '@virallens/shared/api';
import { MongoTopologyClosedError } from 'mongodb';
import { createApp } from '../src/http/app.ts';
import type { DocumentsService } from '../src/documents/service.ts';
import { ApiError } from '../src/http-errors.ts';

const appOrigin = 'http://localhost:3000';

const issuer = 'https://virallens-test.clerk.accounts.dev';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });

const { privateKey: otherKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });

const clerk = {
  secretKey: 'sk_test_local_fixture',
  publishableKey: `pk_test_${Buffer.from(new URL(issuer).hostname + '$').toString('base64')}`,
  jwtKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
};

let listener: Server;

let address: string;

const documentId = '6af345000000000000000001';

const versionId = '6af345000000000000000002';

const fixtureDocument = { documentId, versionId, name: 'Monthly notes', originalFilename: 'notes.txt',
  tags: ['demo', 'fixture'], byteSize: 8, status: 'QUEUED' as const, retryable: false, updatedAt: new Date().toISOString() };

const fixtureOwner = 'user_Phase1Owner';

const documentsService: DocumentsService = {
  async requestDeletion(userId, id) {
    if (userId !== fixtureOwner || id !== documentId) throw new ApiError(404, 'NOT_FOUND', 'Document not found.');

    return { documentId: id, lifecycle: 'DELETING' };
  },
  async upload(userId, key, input) {
    assert.equal(userId, fixtureOwner);

    assert.match(key, /^[a-f0-9-]+$/);

    assert.deepEqual({ name: input.name, tags: input.tags, filename: input.originalFilename },
      { name: fixtureDocument.name, tags: fixtureDocument.tags, filename: fixtureDocument.originalFilename });

    return fixtureDocument;
  },
  async list(userId) {
    return { documents: userId === fixtureOwner ? [fixtureDocument] : [], nextCursor: null };
  },
  async replace(userId, id, key, input) {
    if (userId !== fixtureOwner || id !== documentId) throw new ApiError(404, 'NOT_FOUND', 'Document not found.');

    return this.upload(userId, key, input);
  },
  async detail(userId, id) {
    if (userId !== fixtureOwner || id !== documentId) throw new ApiError(404, 'NOT_FOUND', 'Document not found.');

    return fixtureDocument;
  },
  async retry(userId, id, requestedVersion) {
    if (userId !== fixtureOwner || id !== documentId || requestedVersion !== versionId) {
      throw new ApiError(404, 'NOT_FOUND', 'Document not found.');
    }

    return fixtureDocument;
  },
};

test('deletion uses the verified owner and returns the pending cleanup state', async () => {
  const url = `${address}/api/documents/${documentId}`;

  assert.equal((await fetch(url, { method: 'DELETE' })).status, 401);

  const outsider = await fetch(url, {
    method: 'DELETE', headers: { Authorization: `Bearer ${token(appOrigin, privateKey, 'user_Other')}` },
  });

  assert.equal(outsider.status, 404);

  const accepted = await fetch(url, { method: 'DELETE', headers: { Authorization: `Bearer ${token()}` } });

  assert.equal(accepted.status, 202);

  assert.deepEqual(await accepted.json(), { documentId, lifecycle: 'DELETING' });
});

before(async () => {
  const app = createApp({
    appOrigin,
    clerk,
    documents: {
      service: documentsService, maxBytes: 8, maxPages: 2,
      async search(userId, query) {
        assert.equal(userId, fixtureOwner);

        assert.equal(query, 'synthetic query');

        throw new ApiError(429, 'SEARCH_BUSY', 'Search is temporarily limited.', 5);
      },
    },
  });

  listener = await new Promise<Server>((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });

  address = `http://127.0.0.1:${(listener.address() as AddressInfo).port}`;
});

after(async () => {
  if (listener) await new Promise<void>((resolve, reject) => {
    listener.close((error) => error ? reject(error) : resolve());
  });
});

function token(authorizedParty = appOrigin, key = privateKey, subject = fixtureOwner) {
  const now = Math.floor(Date.now() / 1000);

  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

  const claims = {
    iss: issuer, sub: subject, sid: 'sess_Phase1Fixture',
    azp: authorizedParty, iat: now, nbf: now - 5, exp: now + 60,
  };

  const content = `${encode({ alg: 'RS256', typ: 'JWT', kid: 'fixture', cat: 'cl_B7d4PD111AAA' })}.${encode(claims)}`;

  return `${content}.${sign('RSA-SHA256', Buffer.from(content), key).toString('base64url')}`;
}

test('health is public and exposes no service configuration', async () => {
  const response = await fetch(`${address}/health`);

  assert.equal(response.status, 200);

  assert.deepEqual(await response.json(), { status: 'ok' });
});

test('chat streams only the saved answer and preserves the JSON response for existing callers', async (t) => {
  const question = 'What is the policy?';

  const user = { id: documentId, role: 'user' as const, status: 'complete' as const, content: question, citations: [] };

  const assistant = { ...user, id: versionId, role: 'assistant' as const, content: 'The saved response includes Unicode café 📝.' };

  const unexpected = async () => {
    throw new Error('Unexpected chat operation');
  };

  const app = createApp({
    appOrigin, clerk,
    chats: {
      create: unexpected, list: unexpected, history: unexpected, original: unexpected,
      async send(userId, id, turn) {
        assert.equal(userId, fixtureOwner);

        assert.equal(id, documentId);

        assert.equal(turn.question, question);

        return { user, assistant };
      },
    },
  });

  const server = await new Promise<Server>((resolve) => {
    const http = app.listen(0, '127.0.0.1', () => resolve(http));
  });

  t.after(() => new Promise<void>((resolve) => {
    server.close(() => resolve());
  }));

  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/chats/${documentId}/messages`;

  const send = (accept: string) => fetch(url, {
    method: 'POST', headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json', Accept: accept },
    body: JSON.stringify({ question, requestId: randomUUID() }),
  });

  const stream = await send('application/x-ndjson');

  assert.equal(stream.status, 200);

  assert.match(stream.headers.get('Content-Type') ?? '', /^application\/x-ndjson/);

  const frames = (await stream.text()).trim().split('\n').map((line) => chatTurnStreamEventSchema.parse(JSON.parse(line)));

  assert(frames.length > 2);

  assert.equal(frames.flatMap((event) => event.type === 'delta' ? [event.text] : []).join(''), assistant.content);

  assert.deepEqual(frames.at(-1), { type: 'complete', turn: { user, assistant } });

  const json = await send('application/json');

  assert.deepEqual(await json.json(), { user, assistant });
});

test('document and chat lists report database outages and reconnect for later requests', async (t) => {
  let attempts = 0;

  const unexpected = async () => {
    throw new Error('Unexpected chat operation');
  };

  const app = createApp({
    appOrigin, clerk,
    connectDatabase: async () => {
      attempts++;

      if (attempts <= 2) throw new MongoTopologyClosedError();
    },
    documents: { service: documentsService, maxBytes: 8, maxPages: 2 },
    chats: {
      create: unexpected, send: unexpected, history: unexpected, original: unexpected,
      list: async () => ({ conversations: [], nextCursor: null }),
    },
  });

  const server = await new Promise<Server>((resolve) => {
    const http = app.listen(0, '127.0.0.1', () => resolve(http));
  });

  t.after(() => new Promise<void>((resolve) => {
    server.close(() => resolve());
  }));

  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  assert.equal((await fetch(`${base}/health`)).status, 200);

  assert.equal((await fetch(`${base}/api/documents`)).status, 401);

  assert.equal(attempts, 0);

  const getList = (path: string) => fetch(`${base}/api/${path}`, { headers: { Authorization: `Bearer ${token()}` } });

  for (const path of ['documents', 'chats']) {
    const response = await getList(path);

    assert.equal(response.status, 503);

    const body = apiErrorSchema.parse(await response.json());

    assert.equal(body.code, 'DATABASE_UNAVAILABLE');

    assert.equal(body.requestId, response.headers.get('X-Request-Id'));
  }

  for (const response of await Promise.all([getList('documents'), getList('chats')])) assert.equal(response.status, 200);

  assert.equal(attempts, 3);
});

test('missing and malformed tokens return a safe correlated 401', async () => {
  for (const headers of [new Headers(), new Headers({ Authorization: 'Bearer invalid' })]) {
    const response = await fetch(`${address}/api/session?userId=user_Attacker`, { headers });

    assert.equal(response.status, 401);

    const error = apiErrorSchema.parse(await response.json());

    assert.equal(error.code, 'UNAUTHENTICATED');

    assert.equal(error.requestId, response.headers.get('X-Request-Id'));
  }
});

test('session identity comes from the verified subject even when the caller supplies another ID', async () => {
  const response = await fetch(`${address}/api/session?userId=user_Attacker`, {
    headers: { Authorization: `Bearer ${token()}`, Origin: appOrigin, 'X-User-Id': 'user_Attacker' },
  });

  assert.equal(response.status, 200);

  assert.deepEqual(await response.json(), { userId: 'user_Phase1Owner' });

  assert.equal(response.headers.get('Cache-Control'), 'no-store');
});

test('wrong signatures and unauthorized token origins are rejected', async () => {
  for (const credential of [token(appOrigin, otherKey), token('https://untrusted.example')]) {
    const response = await fetch(`${address}/api/session`, {
      headers: { Authorization: `Bearer ${credential}` },
    });

    assert.equal(response.status, 401);
  }
});

test('CORS preflight permits the configured frontend origin only', async () => {
  for (const origin of [appOrigin, 'https://untrusted.example']) {
    const response = await fetch(`${address}/api/session`, {
      method: 'OPTIONS',
      headers: { Origin: origin, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization' },
    });

    assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin === appOrigin ? appOrigin : null);
  }
});

function multipart(size: number) {
  const body = new FormData();

  body.set('file', new File(['x'.repeat(size)], 'notes.txt'));

  body.set('name', 'Monthly notes');

  body.set('description', 'Synthetic');

  body.set('tags', '["demo","fixture"]');

  return body;
}

test('authorizes before parsing and accepts a multipart upload at the exact limit', async () => {
  const path = `${address}/api/documents`;

  const missing = await fetch(path, { method: 'POST', body: 'not a multipart body' });

  assert.equal(missing.status, 401);

  const headers = { Authorization: `Bearer ${token()}`, 'Idempotency-Key': randomUUID() };

  const accepted = await fetch(path, { method: 'POST', headers, body: multipart(8) });

  assert.equal(accepted.status, 202);

  assert.equal(documentSummarySchema.parse(await accepted.json()).versionId, versionId);

  const tooLarge = await fetch(path, { method: 'POST', headers, body: multipart(9) });

  assert.equal(tooLarge.status, 413);

  assert.equal(apiErrorSchema.parse(await tooLarge.json()).code, 'UPLOAD_TOO_LARGE');
});

test('scopes listing, detail, and retry to the verified owner', async () => {
  const owner = { Authorization: `Bearer ${token()}` };

  const outsider = { Authorization: `Bearer ${token(appOrigin, privateKey, 'user_OtherFixture')}` };

  const path = `${address}/api/documents`;

  assert.equal(documentListSchema.parse(await (await fetch(path, { headers: owner })).json()).documents.length, 1);

  assert.equal(documentListSchema.parse(await (await fetch(path, { headers: outsider })).json()).documents.length, 0);

  assert.equal((await fetch(`${path}/${documentId}`, { headers: outsider })).status, 404);

  assert.equal((await fetch(`${path}/${documentId}/versions/${versionId}/retry`, { method: 'POST', headers: outsider })).status, 404);

  assert.equal((await fetch(`${path}/${documentId}/versions/${versionId}/retry`, { method: 'POST', headers: owner })).status, 202);
});

test('requires a verified session and a strict JSON search query', async () => {
  const path = `${address}/api/documents/search`;

  const headers = { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json', 'X-User-Id': 'user_Attacker' };

  assert.equal((await fetch(path, { method: 'POST', body: '{' })).status, 401);

  assert.equal((await fetch(path, { method: 'POST', headers, body: '{' })).status, 400);

  assert.equal((await fetch(path, { method: 'POST', headers, body: JSON.stringify({ q: 'x', userId: 'user_Attacker' }) })).status, 400);

  const busy = await fetch(path, { method: 'POST', headers, body: JSON.stringify({ q: ' synthetic query ' }) });

  assert.equal(busy.status, 429);

  assert.equal(busy.headers.get('Retry-After'), '5');
});

test('replacement uses the verified owner and the same multipart limits as upload', async () => {
  const url = `${address}/api/documents/${documentId}/versions`;

  const headers = { Authorization: `Bearer ${token()}`, 'Idempotency-Key': randomUUID() };

  assert.equal((await fetch(url, { method: 'POST' })).status, 401);

  assert.equal((await fetch(url, { method: 'POST', headers, body: multipart(9) })).status, 413);

  const outsider = { ...headers, Authorization: `Bearer ${token(appOrigin, privateKey, 'user_Other')}` };

  assert.equal((await fetch(url, { method: 'POST', headers: outsider, body: multipart(8) })).status, 404);

  assert.equal((await fetch(url, { method: 'POST', headers, body: multipart(8) })).status, 202);
});
