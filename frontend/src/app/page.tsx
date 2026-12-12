import { auth } from '@clerk/nextjs/server';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { hasClerkConfig } from '@/lib/clerk-config';

export default async function Home() {
  const userId = hasClerkConfig() ? (await auth()).userId : null;

  return (
    <main className="grid min-h-[calc(100dvh-3.75rem)] items-center">
      <div className="mx-auto grid w-full max-w-[83rem] items-center gap-10 px-5 py-13 sm:px-8 lg:grid-cols-[1fr_1.1fr] lg:gap-14 lg:py-20">
        <div>
          <h1 className="max-w-[11ch] text-display font-semibold tracking-display">
            Ask your documents.
          </h1>
          <p className="mt-6 max-w-[37ch] text-base leading-relaxed text-muted-foreground sm:text-lg">
            Find answers across your PDFs, notes, and Markdown files. Every cited answer takes you back to the source.
          </p>
          <div className="mt-7 flex flex-wrap items-center gap-4">
            <Button asChild>
              <Link href={userId ? '/dashboard' : '/sign-in'}>{userId ? 'Open workspace' : 'Sign in'}</Link>
            </Button>
          </div>
        </div>
        <section className="rounded-[1.8rem] border border-border bg-accent p-3 sm:p-6 lg:p-8" aria-label="Example chat with a cited document">
          <div className="workspace-panel overflow-hidden">
            <div className="flex items-center gap-4 border-b border-border px-4 py-3 sm:px-5">
              <span className="document-symbol" aria-hidden="true">PDF</span>
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold">Team handbook</p>
                <p className="text-xs text-muted-foreground">Example document</p>
              </div>
            </div>
            <div className="space-y-4 px-4 pt-6 pb-7 sm:px-6 sm:pt-8 sm:pb-9">
              <p className="ml-auto w-fit max-w-[95%] rounded-2xl bg-accent text-accent-foreground px-4 py-3 text-sm leading-relaxed">How much sick leave do employees get?</p>
              <div className="mr-4 rounded-2xl border border-border bg-card px-4 py-3 sm:mr-12">
                <p className="text-sm leading-relaxed">Full-time employees get <strong>14 days</strong> of sick leave per year.</p>
                <p className="mt-3 w-fit rounded-lg bg-accent px-2.5 py-1.5 text-xs font-semibold text-accent-foreground">Team handbook · Page 1</p>
              </div>
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}
