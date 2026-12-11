export function hasClerkConfig()
{
  return /^pk_(test|live)_.+/.test(process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ?? '')
    && /^sk_(test|live)_.+/.test(process.env.CLERK_SECRET_KEY ?? '');
}
