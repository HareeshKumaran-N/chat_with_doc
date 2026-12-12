import { auth } from '@clerk/nextjs/server';
import { redirect } from 'next/navigation';
import { hasClerkConfig } from '@/lib/clerk-config';
import { DocumentWorkspace } from './documents';
import { ChatWorkspace } from './chat';

export default async function Dashboard() {
  if (!hasClerkConfig()) redirect('/sign-in');

  const session = await auth();

  if (!session.userId) redirect('/sign-in');

  return (
    <div className="min-h-[calc(100dvh-3.75rem)]">
      <main className="mx-auto max-w-[88rem] px-5 py-8 sm:px-8 sm:py-11">
        <div className="mb-7 sm:mb-9">
          <h1 className="text-title font-semibold tracking-title">Your workspace</h1>
          <p className="mt-1 text-sm text-muted-foreground">Ask questions across your private document library.</p>
        </div>
        <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,21rem)_minmax(0,1fr)]">
          <DocumentWorkspace />
          <ChatWorkspace />
        </div>
      </main>
    </div>
  );
}
