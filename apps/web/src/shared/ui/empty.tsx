import type { ReactNode } from 'react';

/** Nothing here yet, and what to do about it. */
export function Empty({
  title,
  text,
  alert = false,
  wholePage = false,
  children,
}: {
  title: string;
  text?: string;
  /** Read aloud when it appears. For something that went wrong while the page was open. */
  alert?: boolean;
  /** There is nothing else on the page, so this is what it is called. */
  wholePage?: boolean;
  children?: ReactNode;
}) {
  const Title = wholePage ? 'h1' : 'h2';
  return (
    <div {...(alert && { role: 'alert' })} className="grid max-w-xl justify-items-start gap-3 py-8">
      {/* It can hold what somebody has searched for, also a word longer than the screen. */}
      <Title className="font-display text-lg font-semibold wrap-anywhere">{title}</Title>
      {text && <p className="text-muted">{text}</p>}
      {children && <div className="pt-2">{children}</div>}
    </div>
  );
}
