import { UserButton } from '@clerk/nextjs';
import { auth } from '@clerk/nextjs/server';
import { redirect } from 'next/navigation';
import { hasClerkConfig } from '@/lib/clerk-config';
import { SessionPanel } from './session-panel';
import { DocumentWorkspace } from './documents';
import { ChatWorkspace } from './chat';

export default async function Dashboard() {
  if (!hasClerkConfig()) redirect('/sign-in');

  const session = await auth();

  if (!session.userId) redirect('/sign-in');

  return (
    <main className="mx-auto max-w-5xl px-6 py-12">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-3xl font-bold tracking-tight">Your workspace</h1>
        <UserButton />
      </div>
      <DocumentWorkspace />
      <ChatWorkspace />
      <SessionPanel />
    </main>
  );
}
