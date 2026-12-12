import { ClerkProvider } from '@clerk/nextjs';
import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { hasClerkConfig } from '@/lib/clerk-config';
import './globals.css';

export const metadata: Metadata = {
  title: 'ViralLens',
  description: 'A private workspace for asking questions about your documents.',
};

export default function Layout({ children }: { children: ReactNode }) {
  const content = (
    <>
      <header className="border-b border-border bg-white/80 backdrop-blur-xl">
        <nav aria-label="Main" className="mx-auto flex h-15 max-w-[88rem] items-center px-5 sm:px-8">
          <Link href="/" className="inline-flex items-center gap-2.5 font-semibold tracking-tight">
            <span className="brand-mark" aria-hidden="true">VL</span>
            ViralLens
          </Link>
        </nav>
      </header>
      {children}
    </>
  );

  return (
    <html lang="en">
      <body className="min-h-dvh antialiased">
        {hasClerkConfig() ? (
          <ClerkProvider signInUrl="/sign-in" signUpUrl="/sign-up" signInFallbackRedirectUrl="/dashboard" signUpFallbackRedirectUrl="/dashboard">
            {content}
          </ClerkProvider>
        ) : content}
      </body>
    </html>
  );
}
