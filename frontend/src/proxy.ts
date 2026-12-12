import { clerkMiddleware } from '@clerk/nextjs/server';
import { NextResponse } from 'next/server';
import type { NextFetchEvent, NextRequest } from 'next/server';
import { hasClerkConfig } from './lib/clerk-config';

const authenticate = clerkMiddleware({ signInUrl: '/sign-in', signUpUrl: '/sign-up' });

export default function proxy(request: NextRequest, event: NextFetchEvent) {
  return hasClerkConfig() ? authenticate(request, event) : NextResponse.next();
}

export const config = {
  matcher: ['/', '/dashboard/:path*', '/sign-in/:path*', '/sign-up/:path*', '/__clerk/:path*'],
};
