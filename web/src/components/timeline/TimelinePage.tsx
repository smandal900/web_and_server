import type { ReactNode } from 'react';
import { PageHeader } from '../ui/PageHeader';
import { Timeline, type TimelineProps } from './Timeline';

/** Page header + a Timeline that fills the rest. Most picture pages are just this with different filters. */
export function TimelinePage({ title, headerActions, toolbar, banner, ...timeline }: { title: ReactNode; headerActions?: ReactNode; toolbar?: ReactNode; banner?: ReactNode } & TimelineProps) {
  return (
    <div className="flex h-full flex-col">
      <PageHeader title={title}>{headerActions}</PageHeader>
      {/* Stays put under the title while the pictures below it reload (the Timeline remounts when its filters change). */}
      {toolbar}
      <div className="min-h-0 flex-1">
        {/* The banner is the Timeline's header, so it sits inside the scroll area and scrolls away with the pictures. */}
        <Timeline {...timeline} header={banner ?? timeline.header} />
      </div>
    </div>
  );
}
