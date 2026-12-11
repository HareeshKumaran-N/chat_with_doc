import Link from 'next/link';
import { Button } from '@/components/ui/button';

export default function Home()
{
  return (
    <main className="mx-auto max-w-5xl px-6 py-20 sm:py-28">
      <h1 className="max-w-2xl text-5xl leading-tight font-bold tracking-tight sm:text-6xl">Chat with your documents</h1>
      <p className="mt-5 max-w-md text-lg text-foreground/75">Sign in to your private ViralLens workspace.</p>
      <div className="mt-8 flex flex-wrap gap-3">
        <Button asChild><Link href="/dashboard">Open workspace</Link></Button>
        <Button asChild variant="outline"><Link href="/sign-up">Create account</Link></Button>
      </div>
    </main>
  );
}
