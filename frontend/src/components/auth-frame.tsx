import type { ReactNode } from 'react';

export function AuthFrame({ children }: { children: ReactNode }) {
  return <main className="grid justify-items-center px-4 py-12 sm:py-16">{children}</main>;
}

export function AuthConfigurationNotice() {
  return (
    <section className="max-w-sm rounded-xl border border-border bg-card p-6">
      <h1 className="text-xl font-semibold">Authentication setup required</h1>
      <p className="mt-2 text-sm text-muted-foreground">Add the Clerk development keys to the frontend environment file and restart the frontend.</p>
    </section>
  );
}
