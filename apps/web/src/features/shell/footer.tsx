import type { Messages } from '@/i18n';

export function Footer({ t }: { t: Messages }) {
  return (
    <footer className="mt-20 mb-24 grid gap-1 border-t border-line pt-6 text-sm text-muted menu:mb-10">
      <p>{t.footer.demo}</p>
      <p>{t.footer.open}</p>
      <p>{t.footer.tmdb}</p>
    </footer>
  );
}
