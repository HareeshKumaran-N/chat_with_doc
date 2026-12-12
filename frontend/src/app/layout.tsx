import { ClerkProvider } from '@clerk/nextjs';
import type { Metadata } from 'next';
import { Architects_Daughter, Fira_Code } from 'next/font/google';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { AppBackground } from '@/components/app-background';
import { HeaderUser } from '@/components/header-user';
import { hasClerkConfig } from '@/lib/clerk-config';
import './globals.css';

const architectsDaughter = Architects_Daughter({
  subsets: ['latin'],
  weight: '400',
  variable: '--font-notebook-sans',
  display: 'swap',
});

const firaCode = Fira_Code({
  subsets: ['latin'],
  variable: '--font-notebook-code',
  fallback: ['Courier New', 'monospace'],
  adjustFontFallback: false,
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'Talk To Doc',
  description: 'A private workspace for asking questions about your documents.',
};

export default function Layout({ children }: { children: ReactNode }) {
  const clerkConfigured = hasClerkConfig();

  const content = (
    <>
      <header>
        <nav aria-label="Main" className="mx-auto flex h-15 max-w-[88rem] items-center justify-between gap-4 px-5 sm:px-8">
          <Link href="/" className="inline-flex items-center gap-2.5 font-semibold tracking-tight">
            <span className="brand-mark" aria-hidden="true">🦜</span>
            Talk To Doc
          </Link>
          {clerkConfigured && <HeaderUser />}
        </nav>
      </header>
      {children}
    </>
  );

  return (
    <html lang="en" className={`${architectsDaughter.variable} ${firaCode.variable}`}>
      <body className="isolate min-h-dvh antialiased">
        <AppBackground />
        {clerkConfigured ? (
          <ClerkProvider
            signInUrl="/sign-in"
            signUpUrl="/sign-up"
            signInFallbackRedirectUrl="/dashboard"
            signUpFallbackRedirectUrl="/dashboard"
            appearance={{
              variables: {
                fontFamily: 'var(--font-sans)',
                colorPrimary: 'var(--primary)',
                colorPrimaryForeground: 'var(--primary-foreground)',
                colorBackground: 'var(--card)',
                colorForeground: 'var(--foreground)',
                colorMutedForeground: 'var(--muted-foreground)',
                colorDanger: 'var(--destructive)',
              },
            }}
          >
            {content}
          </ClerkProvider>
        ) : content}
      </body>
    </html>
  );
}
