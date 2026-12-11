import { SignIn } from '@clerk/nextjs';
import { AuthConfigurationNotice, AuthFrame } from '@/components/auth-frame';
import { hasClerkConfig } from '@/lib/clerk-config';

export default function SignInPage() {
  return <AuthFrame>{hasClerkConfig() ? <SignIn /> : <AuthConfigurationNotice />}</AuthFrame>;
}
