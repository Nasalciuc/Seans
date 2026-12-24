'use client';

import clsx from 'clsx';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';

const useIsCurrent = (href: string, exact: boolean) => {
  const path = usePathname();
  return path === href || (!exact && path.startsWith(`${href}/`));
};

export function NavLink({
  href,
  exact = false,
  children,
}: {
  href: string;
  exact?: boolean;
  children: ReactNode;
}) {
  const current = useIsCurrent(href, exact);
  return (
    <Link
      href={href}
      aria-current={current ? 'page' : undefined}
      className={clsx(
        'rounded-full px-4 py-2.5 font-semibold',
        current ? 'bg-ink text-bg' : 'hover:bg-surface',
      )}
    >
      {children}
    </Link>
  );
}

export function TabLink({
  href,
  exact = false,
  icon,
  children,
}: {
  href: string;
  exact?: boolean;
  icon: ReactNode;
  children: ReactNode;
}) {
  const current = useIsCurrent(href, exact);
  return (
    <Link
      href={href}
      aria-current={current ? 'page' : undefined}
      className={clsx(
        'grid min-h-14 flex-1 place-content-center justify-items-center gap-0.5 text-xs font-semibold',
        current ? 'text-accent' : 'text-muted',
      )}
    >
      {icon}
      <span className="text-ink">{children}</span>
    </Link>
  );
}
