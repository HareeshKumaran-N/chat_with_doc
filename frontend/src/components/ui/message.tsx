import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

// Adapted from the shadcn/ui Radix Message and Bubble registry components.
export function Message({ align = 'start', className, ...props }: ComponentProps<'div'> & { align?: 'start' | 'end' }) {
  return <div data-slot="message" data-align={align} className={cn('group/message flex w-full min-w-0 gap-2 text-sm data-[align=end]:flex-row-reverse', className)} {...props} />;
}

export function Bubble({ variant = 'outline', className, ...props }: ComponentProps<'div'> & { variant?: 'outline' | 'tinted' }) {
  return (
    <div data-slot="bubble" data-variant={variant} className={cn(
      'group/bubble flex w-fit min-w-0 max-w-[90%] flex-col gap-1 rounded-2xl border border-border bg-card px-4 py-3 data-[variant=tinted]:border-transparent data-[variant=tinted]:bg-accent data-[variant=tinted]:text-accent-foreground sm:max-w-[85%]',
      className,
    )} {...props} />
  );
}
