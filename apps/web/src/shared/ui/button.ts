import clsx from 'clsx';

const base =
  'inline-flex min-h-12 items-center justify-center gap-2.5 rounded-full font-semibold ' +
  'transition-colors duration-150 disabled:opacity-55';

const looks = {
  /** One on a screen: the thing we hope you came for. */
  primary:
    'px-6 bg-accent text-on-accent hover:bg-[color-mix(in_oklab,var(--accent),var(--ink)_12%)]',
  plain: 'px-6 border-[1.5px] border-ink text-ink hover:bg-ink hover:text-bg',
  chosen: 'px-6 border-[1.5px] border-ink bg-ink text-bg',
  /** Looks like text, still a button. */
  quiet: 'underline decoration-line decoration-2 underline-offset-4 hover:decoration-accent',
};

export const button = (look: keyof typeof looks, extra?: string) => clsx(base, looks[look], extra);

export const field =
  'min-h-12 w-full rounded-field border-[1.5px] border-line bg-surface px-4 text-ink ' +
  'placeholder:text-muted hover:border-muted focus:border-ink focus:outline-none ' +
  'focus-visible:outline-3 aria-invalid:border-accent';
