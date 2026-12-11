import { SignUp } from '@clerk/nextjs';
import { AuthConfigurationNotice, AuthFrame } from '@/components/auth-frame';
import { hasClerkConfig } from '@/lib/clerk-config';

export default function SignUpPage() {
  return <AuthFrame>{hasClerkConfig() ? <SignUp /> : <AuthConfigurationNotice />}</AuthFrame>;
}
