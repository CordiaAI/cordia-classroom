import { useEffect } from 'react';
import { useRouter } from 'next/router';
import { Analytics } from '@vercel/analytics/react';
import { SpeedInsights } from '@vercel/speed-insights/next';
import { getToken } from '../lib/api';
import { createAnalyticsFilter } from '../lib/analyticsPrivacy.mjs';

const filter = createAnalyticsFilter(() => ({
  href: window.location.href, origin: window.location.origin, referrer: document.referrer, signedIn: Boolean(getToken()),
}));
// The off switch: set NEXT_PUBLIC_VERCEL_ANALYTICS=off in Vercel and redeploy. Neither tool loads. Use it instead of
// going back to a version from before this filter.
const OFF = process.env.NEXT_PUBLIC_VERCEL_ANALYTICS === 'off';

// Vercel Web Analytics and Speed Insights, the only place either one starts. Every event goes through
// lib/analyticsPrivacy.mjs first: public pages are measured, everything else stays in the browser.
export default function SiteAnalytics() {
  const { asPath } = useRouter();
  useEffect(() => { filter.notePage(); }, [asPath]);
  if (OFF) return null;
  return <><Analytics beforeSend={filter.webAnalytics} /><SpeedInsights beforeSend={filter.speedInsights} /></>;
}
