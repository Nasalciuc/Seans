import type { MetadataRoute } from 'next';

export const dynamic = 'force-dynamic';

export default function robots(): MetadataRoute.Robots {
  const site = process.env.SITE_URL ?? 'http://localhost:3000';
  return {
    rules: { userAgent: '*', disallow: ['/api/', '/auth/'] },
    sitemap: `${site}/sitemap.xml`,
  };
}
