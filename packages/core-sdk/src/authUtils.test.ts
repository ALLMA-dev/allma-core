import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withAdminAuth } from './authUtils.js';

const BEARER = 'Bearer SENTINEL_BEARER_TOKEN';
const SENTINELS = [
  'SENTINEL_BEARER_TOKEN',
  'SENTINEL_COOKIE',
  'SENTINEL_QUERY',
  'SENTINEL_BODY',
  'SENTINEL_JTI',
  'SENTINEL_SECRET_CLAIM',
];
const SUB = 'user-sub-123';
const REQUEST_ID = 'req-1';

const sensitive = {
  headers: { authorization: BEARER },
  cookies: ['session=SENTINEL_COOKIE'],
  queryStringParameters: { token: 'SENTINEL_QUERY' },
  body: JSON.stringify({ password: 'SENTINEL_BODY' }),
};

const buildEvent = (claims?: Record<string, unknown>, overrides: Record<string, unknown> = {}) =>
  ({
    routeKey: 'POST /x',
    rawPath: '/x',
    ...sensitive,
    requestContext: {
      requestId: REQUEST_ID,
      http: { method: 'POST' },
      authorizer: claims ? { jwt: { claims } } : undefined,
    },
    ...overrides,
  }) as never;

const memberClaims = {
  sub: SUB,
  email: 'jane.doe@example.com',
  'cognito:groups': ['Admins'],
  jti: 'SENTINEL_JTI',
  'custom:secret': 'SENTINEL_SECRET_CLAIM',
};

let output: string[];

const entries = () => output.map((line) => JSON.parse(line));
const errorEntry = () => entries().find((e) => e.message.startsWith('Authorization error in Lambda middleware'));
const expectNoLeak = () => {
  for (const line of output) for (const sentinel of SENTINELS) expect(line).not.toContain(sentinel);
};
const errorOf = (res: { body?: string }) => JSON.parse(res.body ?? '{}').error;

beforeEach(() => {
  output = [];
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    output.push(String(line));
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('withAdminAuth failure logging', () => {
  it('403: logs only allowlisted fields and keeps the response', async () => {
    const handler = vi.fn();
    const res = (await withAdminAuth(handler)(buildEvent({ ...memberClaims, 'cognito:groups': ['Viewers'] }))) as {
      statusCode: number;
      body: string;
    };

    expect(res.statusCode).toBe(403);
    expect(errorOf(res)).toMatchObject({ message: 'Forbidden: You do not have access to this resource.', code: 'FORBIDDEN' });
    expect(handler).not.toHaveBeenCalled();
    expect(errorEntry()).toMatchObject({
      userId: SUB,
      route: 'POST /x',
      method: 'POST',
      reason: 'Forbidden',
      errorName: 'Error',
      correlationId: REQUEST_ID,
    });
    expectNoLeak();
  });

  it('500: logs the handler error reason without the event', async () => {
    const handler = vi.fn().mockRejectedValue(new Error('boom'));
    const res = (await withAdminAuth(handler)(buildEvent(memberClaims))) as { statusCode: number; body: string };

    expect(res.statusCode).toBe(500);
    expect(errorOf(res)).toMatchObject({ message: 'Internal Server Error: Failed to process authentication.', code: 'SERVER_ERROR' });
    expect(errorEntry()).toMatchObject({ userId: SUB, route: 'POST /x', method: 'POST', reason: 'boom' });
    expectNoLeak();
  });

  it('401: omits userId when claims are missing', async () => {
    const res = (await withAdminAuth(vi.fn())(buildEvent())) as { statusCode: number; body: string };

    expect(res.statusCode).toBe(401);
    expect(errorOf(res)).toMatchObject({ message: 'Unauthorized: Authentication token is missing or invalid.', code: 'UNAUTHORIZED' });
    const entry = errorEntry();
    expect(entry).toMatchObject({ route: 'POST /x', method: 'POST', reason: 'Unauthorized' });
    expect(entry).not.toHaveProperty('userId');
    expectNoLeak();
  });

  it('falls back to rawPath and survives a sparse event', async () => {
    const event = buildEvent(undefined, { routeKey: undefined, requestContext: { requestId: REQUEST_ID } });
    const res = (await withAdminAuth(vi.fn())(event)) as { statusCode: number };

    expect(res.statusCode).toBe(401);
    const entry = errorEntry();
    expect(entry.route).toBe('/x');
    expect(entry).not.toHaveProperty('method');
    expect(entry).not.toHaveProperty('userId');
    expectNoLeak();
  });

  it('omits userId when sub is not a non-empty string', async () => {
    const handler = vi.fn().mockRejectedValue(new Error('boom'));
    await withAdminAuth(handler)(buildEvent({ ...memberClaims, sub: 42 }));
    await withAdminAuth(handler)(buildEvent({ ...memberClaims, sub: '' }));

    const errors = entries().filter((e) => e.message.startsWith('Authorization error in Lambda middleware'));
    expect(errors).toHaveLength(2);
    for (const entry of errors) expect(entry).not.toHaveProperty('userId');
  });
});

describe('withAdminAuth success', () => {
  it('returns the handler result and passes authContext', async () => {
    const handler = vi.fn().mockResolvedValue({ statusCode: 200, body: 'ok' });
    const event = buildEvent(memberClaims);
    const res = await withAdminAuth(handler)(event);

    expect(res).toEqual({ statusCode: 200, body: 'ok' });
    expect(handler).toHaveBeenCalledWith(event, expect.objectContaining({ userId: SUB, isAuthenticated: true }));
    expect(output.some((line) => line.includes('Authorization error'))).toBe(false);
  });
});
