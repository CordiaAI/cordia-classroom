import { useEffect } from 'react';
import { useRouter } from 'next/router';
import { Analytics } from '@vercel/analytics/react';
import { SpeedInsights } from '@vercel/speed-insights/next';
import { createAnalyticsFilter } from '../lib/analyticsPrivacy.mjs';

const filter = createAnalyticsFilter(() => ({
  href: window.location.href, origin: window.location.origin, referrer: document.referrer,
}));

// Vercel Web Analytics and Speed Insights, the only place either one starts. Every event goes through
// lib/analyticsPrivacy.mjs first: public pages are measured, everything else stays in the browser.
// `inApp`: rendered in the signed-in shell.
export default function SiteAnalytics({ inApp = false }) {
  const { asPath } = useRouter();
  useEffect(() => { filter.notePage(inApp); }, [asPath, inApp]);
  return <><Analytics beforeSend={filter.webAnalytics} /><SpeedInsights beforeSend={filter.speedInsights} /></>;
}
