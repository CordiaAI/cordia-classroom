/** @type {import('next').NextConfig} */
const isDev = process.env.NODE_ENV !== 'production';
const apiOrigin = new URL(process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000').origin;
const supabaseHost = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://xoolkofwihjasrvjpbrs.supabase.co').host;

// Everything the app loads is same-origin except the API and Supabase (note covers and visuals
// are Supabase Storage images) and air drawing's MediaPipe files (jsDelivr wasm, Google-hosted
// model) and the account photo from a Google sign-in (lh3.googleusercontent.com, lib/avatar.mjs); other images, files and the PDF worker arrive as data:/blob: URLs. 'unsafe-inline' scripts cover Turbopack's per-page
// bootstrap script (a nonce would force every page to render per request). Dev mode needs eval.
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://cdn.jsdelivr.net${isDev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob: https://${supabaseHost} https://lh3.googleusercontent.com`,
  "font-src 'self' data:",
  "media-src 'self' blob:",
  "worker-src 'self' blob:",
  `connect-src 'self' blob: ${apiOrigin} https://${supabaseHost} wss://${supabaseHost} https://cdn.jsdelivr.net https://storage.googleapis.com`,
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  // No report-uri: the browser would send the page's full address. lib/cspReport.mjs reports violations instead.
].join('; ');

// Cordia Assistant (texting) is its own Next.js app with basePath /assistant, deployed as its own
// Vercel project at ASSISTANT_ORIGIN (lib/assistantOrigin.mjs). Classroom keeps forwarding /assistant/* to it
// (its API, Twilio webhooks and legal pages), so classroom.cordiaai.io/assistant keeps working.

const nextConfig = {
  reactStrictMode: true,
  async rewrites() {
    // The MCP server and its OAuth discovery document (pages/api/mcp.js, oauth-protected-resource.js).
    const mcp = [
      { source: '/mcp', destination: '/api/mcp' },
      { source: '/.well-known/oauth-protected-resource', destination: '/api/oauth-protected-resource' },
      { source: '/.well-known/oauth-protected-resource/mcp', destination: '/api/oauth-protected-resource' },
    ];
    const { assistantProxyTarget } = await import('./lib/assistantOrigin.mjs');
    const assistantUrl = assistantProxyTarget();
    if (!assistantUrl) return mcp;
    return [
      ...mcp,
      { source: '/assistant/:path*', destination: `${assistantUrl}/assistant/:path*` },
    ];
  },
  async redirects() {
    return [
    // Old pages: card sets live in Library's Cards tab; the Games hub only ever held Blocks.
    { source: '/flashcards', destination: '/library?tab=cards', permanent: false },
    { source: '/games/:guideId', destination: '/play/:guideId', permanent: false }];
  },
  async headers() {
    // The signed-in app stays out of search: every route outside the public pages
    // (lib/publicPages.mjs) is noindex. pages/_app.js adds the matching robots meta tag.
    const { ROBOTS_NOINDEX, appRouteSource } = await import('./lib/publicPages.mjs');
    return [{
      source: '/:path*',
      headers: [
        { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        { key: 'Permissions-Policy', value: 'camera=(self), geolocation=(), microphone=(self)' },
      ],
    }, {
      // Classroom's own pages only: the Assistant's pages load different resources.
      source: '/((?!assistant(?:/|$)).*)',
      headers: [
        // Enforced since 2026-10-22; violations still log via /api/csp-report (lib/cspReport.mjs).
        { key: 'Content-Security-Policy', value: contentSecurityPolicy },
      ],
    }, {
      source: appRouteSource(),
      headers: [{ key: 'X-Robots-Tag', value: ROBOTS_NOINDEX }],
    }];
  },
};

// robots.txt, sitemap.xml and llms.txt are written into public/ before each build or dev server
// (scripts/crawlFiles.mjs), whatever build command the host runs. The config's own fields stay
// on the export so tests can read headers() and rewrites() directly.
module.exports = Object.assign(async phase => {
  const { PHASE_PRODUCTION_BUILD, PHASE_DEVELOPMENT_SERVER } = require('next/constants');
  // The Assistant's own site, for the links that open it (Settings > Plan, the Assistant page).
  const { assistantOrigin } = await import('./lib/assistantOrigin.mjs');
  nextConfig.env = { ...nextConfig.env, NEXT_PUBLIC_ASSISTANT_ORIGIN: assistantOrigin() };
  if (phase === PHASE_PRODUCTION_BUILD || phase === PHASE_DEVELOPMENT_SERVER) {
    const { writeCrawlFiles } = await import('./scripts/crawlFiles.mjs');
    writeCrawlFiles();
  }
  return nextConfig;
}, nextConfig);
