/** Who may import whom. A rule that is only written in a document lasts until the first hurry. */
export default {
  forbidden: [
    {
      name: 'no-circular',
      comment: 'Two modules that need each other are one module.',
      severity: 'error',
      from: {},
      to: { circular: true, viaOnly: { dependencyTypesNot: ['type-only'] } },
    },
    {
      name: 'services-meet-only-through-contracts',
      comment: 'A service talks to another over gRPC or events, never by importing its code.',
      severity: 'error',
      from: { path: '^apps/([^/]+)/' },
      to: { path: '^apps/', pathNot: '^apps/$1/' },
    },
    {
      name: 'packages-know-no-service',
      severity: 'error',
      from: { path: '^packages/' },
      to: { path: '^apps/' },
    },
    {
      name: 'contracts-depend-on-nothing-of-ours',
      severity: 'error',
      from: { path: '^packages/contracts/' },
      to: { path: '^(apps|packages/common)/' },
    },
    {
      name: 'the-browser-gets-no-server-code',
      comment: 'The site knows the backend only through its public API.',
      severity: 'error',
      from: { path: '^apps/web/' },
      to: { path: '^packages/' },
    },
    {
      name: 'features-do-not-know-each-other',
      comment: 'What two features need goes into shared, or the page puts them together.',
      severity: 'error',
      from: { path: '^apps/web/src/features/([^/]+)/' },
      to: { path: '^apps/web/src/features/', pathNot: '^apps/web/src/features/$1/' },
    },
    {
      name: 'shared-knows-no-feature',
      severity: 'error',
      from: { path: '^apps/web/src/(shared|i18n)/' },
      to: { path: '^apps/web/src/(features|app)/' },
    },
    {
      name: 'no-import-from-nowhere',
      comment: 'Not installed, or not declared by the package that uses it.',
      severity: 'error',
      from: {},
      to: { couldNotResolve: true },
    },
    {
      name: 'no-dev-dependency-in-production',
      severity: 'error',
      from: { path: '^(apps|packages)/[^/]+/(src|server)/' },
      to: { dependencyTypes: ['npm-dev'], dependencyTypesNot: ['type-only'] },
    },
  ],
  options: {
    // Another package is seen as its users see it: built, and only what it exports.
    doNotFollow: { path: 'node_modules|/dist/' },
    exclude: { path: '^(apps|packages)/[^/]+/(\\.next|test)/' },
    tsPreCompilationDeps: 'specify',
    // For the "@/" of the web application.
    tsConfig: { fileName: 'apps/web/tsconfig.json' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'node', 'default', 'types'],
    },
  },
};
