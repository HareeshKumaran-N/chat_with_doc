'use client';

import { useSyncExternalStore } from 'react';
import DotGrid from '@/components/DotGrid';

const interactionQuery = '(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)';

function subscribeToInteraction(onChange: () => void) {
  const media = window.matchMedia(interactionQuery);

  media.addEventListener('change', onChange);

  return () => media.removeEventListener('change', onChange);
}

export function AppBackground() {
  const interactive = useSyncExternalStore(
    subscribeToInteraction,
    () => window.matchMedia(interactionQuery).matches,
    () => false
  );

  return (
    <div aria-hidden="true" className="app-dot-grid pointer-events-none fixed inset-0 -z-10">
      {interactive && (
        <DotGrid
          baseColor="--app-grid-dot"
          activeColor="--app-grid-active"
          shape="square"
          dotSize={2}
          gap={14}
          proximity={108}
          strength={0.75}
          swell={0.5}
          stretch={0.25}
          glow={5}
          intro={false}
          clickShock={false}
          dpr={1.5}
        />
      )}
    </div>
  );
}
