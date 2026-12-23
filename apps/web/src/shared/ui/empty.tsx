import type { ReactNode } from 'react';

/** Nothing here yet, and what to do about it. */
export function Empty({
  title,
  text,
  children,
}: {
  title: string;
  text?: string;
  children?: ReactNode;
}) {
  return (
    <div className="grid max-w-xl justify-items-start gap-3 py-8">
      <h2 className="font-display text-lg font-semibold">{title}</h2>
      {text && <p className="text-muted">{text}</p>}
      {children && <div className="pt-2">{children}</div>}
    </div>
  );
}
