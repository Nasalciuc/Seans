import type { ReactNode } from 'react';

/** Nothing here yet, and what to do about it. */
export function Empty({
  title,
  text,
  alert = false,
  children,
}: {
  title: string;
  text?: string;
  /** Read aloud when it appears. For something that went wrong while the page was open. */
  alert?: boolean;
  children?: ReactNode;
}) {
  return (
    <div {...(alert && { role: 'alert' })} className="grid max-w-xl justify-items-start gap-3 py-8">
      <h2 className="font-display text-lg font-semibold">{title}</h2>
      {text && <p className="text-muted">{text}</p>}
      {children && <div className="pt-2">{children}</div>}
    </div>
  );
}
