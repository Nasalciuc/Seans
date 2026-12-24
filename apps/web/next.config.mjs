const { GATEWAY_URL, AUTH_URL } = process.env;

// Plain JavaScript: a TypeScript one is compiled at every start, by a compiler of 100 MB that
// the image does not carry.
/** @type {import('next').NextConfig} */
export default {
  poweredByHeader: false,
  // Traefik compresses. The page must reach our own server uncompressed: it reads the inline
  // scripts to build the content policy (server/csp.ts).
  compress: false,
  reactStrictMode: true,
  // The rules for coding agents are ours, in CLAUDE.md. `next dev` would write its own file.
  agentRules: false,
  experimental: {
    agentUpgrade: false,
    // Rendered pages stay in memory. The container's own files are read-only.
    isrFlushToDisk: false,
  },

  redirects: async () => [{ source: '/', destination: '/ro', permanent: false }],

  headers: async () => [
    {
      source: '/:path*',
      headers: [
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
      ],
    },
  ],

  // Development only: everywhere else, Traefik sends these paths to the services.
  rewrites: async () =>
    process.env.NODE_ENV === 'development'
      ? [
          { source: '/api/:path*', destination: `${GATEWAY_URL}/api/:path*` },
          { source: '/auth/refresh', destination: `${AUTH_URL}/auth/refresh` },
        ]
      : [],
};
