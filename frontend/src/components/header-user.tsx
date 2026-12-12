'use client';

import { UserButton, useAuth } from '@clerk/nextjs';

export function HeaderUser() {
  const { isSignedIn } = useAuth();

  return isSignedIn ? <UserButton /> : null;
}
