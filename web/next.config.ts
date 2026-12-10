import type { NextConfig } from 'next';

/**
 * The browser only ever talks to this app's own origin. /api/* is proxied to the Express API, so
 * the session cookie is first-party (both apps live on different *.vercel.app domains, and
 * vercel.app is on the Public Suffix List, so a cookie set by the API's own domain would be
 * third-party and blocked by most browsers). No CORS is needed either.
 */
const apiUrl = process.env.API_URL?.replace(/\/+$/, '');
if (!apiUrl && process.env.VERCEL) {
  throw new Error('Set API_URL to the API deployment URL, e.g. https://my-api.vercel.app');
}

const isDev = process.env.NODE_ENV !== 'production';

// Model output and document text are rendered as plain text; the CSP is defense in depth.
// 'unsafe-inline' scripts are needed by Next.js for statically rendered pages (no per-request nonce).
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src 'self'${isDev ? ' ws: wss:' : ''}`,
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  turbopack: {
    rules: {
      '*.css': {
        loaders: ['@tailwindcss/turbopack'],
        as: '*.css',
      },
    },
  },
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${apiUrl ?? 'http://localhost:4000'}/api/:path*` }];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: contentSecurityPolicy },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
    ];
  },
};

export default nextConfig;
