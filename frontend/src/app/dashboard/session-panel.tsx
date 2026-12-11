'use client';

import { useAuth } from '@clerk/nextjs';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { getApiSession } from '@/lib/api';

type SessionState = 'idle' | 'verifying' | 'verified' | 'error';

export function SessionPanel()
{
  const { getToken, isLoaded, userId } = useAuth();

  const [state, setState] = useState<SessionState>('idle');

  const messages: Record<SessionState, string> = {
    idle: 'Check that the API can verify your sign-in.',
    verifying: 'Verifying your session…',
    verified: 'API session verified.',
    error: 'Could not verify your session. Check that the API is running and try again.',
  };

  async function verify()
  {
    setState('verifying');

    try
    {
      const token = await getToken();

      if (!token)
      {
        setState('error');

        return;
      }

      const session = await getApiSession(token);

      setState(session.userId === userId ? 'verified' : 'error');
    }
    catch
    {
      setState('error');
    }
  }

  return (
    <section className="mt-8 max-w-lg rounded-xl border border-border bg-white p-6">
      <h2 className="text-lg font-semibold">API connection</h2>
      <p role="status" className="mt-2 text-sm text-foreground/75">{messages[state]}</p>
      <Button className="mt-5" type="button" onClick={verify} disabled={!isLoaded || state === 'verifying'}>
        Verify session
      </Button>
    </section>
  );
}
