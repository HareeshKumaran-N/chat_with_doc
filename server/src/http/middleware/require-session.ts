import { clerkMiddleware, getAuth } from '@clerk/express';
import { userIdSchema } from '@virallens/shared/api';
import type { RequestHandler } from 'express';
import { sendError } from '../../http-errors.ts';

// Check the header format before Clerk verifies the token.
const requireBearer: RequestHandler = (req, res, next) => {
  if (!/^Bearer \S+$/i.test(req.get('Authorization') ?? '')) {
    sendError(res, 401, 'UNAUTHENTICATED', 'Sign in to continue.');

    return;
  }

  next();
};

const requireVerifiedUser: RequestHandler = (req, res, next) => {
  for (const name of res.getHeaderNames()) {
    if (name.startsWith('x-clerk-auth-')) res.removeHeader(name);
  }

  const auth = getAuth(req, { acceptsToken: 'session_token' });

  const subject = userIdSchema.safeParse(auth.userId);

  if (!auth.isAuthenticated || !subject.success) {
    sendError(res, 401, 'UNAUTHENTICATED', 'Sign in to continue.');

    return;
  }

  // Downstream ownership checks use the subject from the verified session.
  res.locals.userId = subject.data;

  next();
};

export function createSessionMiddleware(clerk: Parameters<typeof clerkMiddleware>[0], appOrigin: string) {
  return [requireBearer, clerkMiddleware({ ...clerk, authorizedParties: [appOrigin] }), requireVerifiedUser];
}
