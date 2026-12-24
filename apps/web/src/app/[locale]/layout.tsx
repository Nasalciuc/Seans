import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Footer } from '@/features/shell/footer';
import { Header } from '@/features/shell/header';
import { Providers } from '@/features/shell/providers';
import { TabBar } from '@/features/shell/tab-bar';
import { isLocale, type Locale, messagesFor } from '@/i18n';
import { fontVariables } from '../fonts';
import '../globals.css';

type Props = { children: ReactNode; params: Promise<{ locale: string }> };

/** Nothing is built ahead: pages are made at the first visit, when the services are there. */
export const generateStaticParams = () => [];

/** In any other language there is only the "not found" page, and it has to speak one of ours. */
async function languageOf(params: Props['params']): Promise<Locale> {
  const { locale } = await params;
  return isLocale(locale) ? locale : 'ro';
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const locale = await languageOf(params);
  return {
    metadataBase: new URL(process.env.SITE_URL ?? 'http://localhost:3000'),
    title: { default: 'Seans', template: '%s | Seans' },
    description: messagesFor(locale).site.description,
  };
}

export const viewport: Viewport = {
  themeColor: '#f4eee3',
  viewportFit: 'cover',
};

export default async function Layout({ children, params }: Props) {
  const locale = await languageOf(params);
  const t = messagesFor(locale);
  return (
    // The theme script changes this element before React sees it.
    <html lang={locale} className={fontVariables} suppressHydrationWarning>
      <head>
        <script src="/theme.js" />
      </head>
      <body>
        <a
          href="#continut"
          className="sr-only rounded-full bg-ink px-5 py-3 text-bg focus:not-sr-only focus:absolute focus:top-3 focus:left-3 focus:z-20"
        >
          {t.site.skip}
        </a>
        <Providers locale={locale} t={t.client}>
          <div className="mx-auto max-w-[82rem] px-5 md:px-10">
            <Header locale={locale} t={t} />
            {/* Tall enough for what comes later not to push the footer around on the screen. */}
            <main id="continut" tabIndex={-1} className="min-h-[80dvh] outline-none">
              {children}
            </main>
            <Footer t={t} />
          </div>
          <TabBar locale={locale} t={t} />
        </Providers>
      </body>
    </html>
  );
}
