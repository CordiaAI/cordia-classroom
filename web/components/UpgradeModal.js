import { useCallback, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useRouter } from 'next/router';
import { apiErrorMessage, apiFetch, getToken, LIMIT_EVENT, UPGRADE_EVENT } from '../lib/api';
import useDialogFocus from '../lib/useDialogFocus';
import { FEATURE_COPY, FREE_SUMMARY, TIERS, isPaid, resetLabel, tierName } from '../lib/plans';
import { toasts } from '../lib/toasts';
import { announcePlan } from '../lib/planState.mjs';

// One upgrade window for the whole app. It opens when:
//   - any API call returns 402 limit_reached (lib/api.js fires LIMIT_EVENT)
//   - any button calls openUpgrade()                (UPGRADE_EVENT)
//   - a 7-day trial has ended and the student hasn't been asked yet (on load)
// It also confirms a Checkout that returned to a page other than Settings.
// Free and trial students choose Pro or Academic Weapon; a Pro student can move up to
// Academic Weapon on the subscription they already have (/billing/change-plan).
// Features only Academic Weapon raises, so their upgrade window starts on it.
const WEAPON_FEATURES = new Set(['visual']);
// Its message is the window's own title, so the text under it starts with what helps.
const messageFor = limit => (limit?.feature === 'ai_budget' ? '' : limitMessage(limit?.message));
// "You've used all 1 practice sets this month." reads oddly; say it the way a person would.
function limitMessage(message = '') {
  return message.replace(/You've used all 1 ([A-Za-z ]+?)(?:zes|s) this month\./, (match, label) => `You've used your free ${match.includes('zes') ? `${label}z` : label}.`);
}

export default function UpgradeModal() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState('limit'); // limit | upgrade | trial_ended
  const [limit, setLimit] = useState(null);
  const [status, setStatus] = useState(null);
  const [tier, setTier] = useState('pro');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  // Plan news goes through the app's one toast host (lib/toasts.js), long enough to read.
  const setToast = text => toasts.say(text, { ms: 8000 });
  const dialogRef = useRef(null);

  const loadStatus = useCallback(async () => {
    const data = await apiFetch('/billing/status');
    if (data?.plan) {
      setStatus(data);
      // A Pro student can only move up, so their window always offers Academic Weapon.
      if (data.tier === 'pro' && !data.on_trial) setTier('weapon');
    }
    return data;
  }, []);

  const show = useCallback((nextMode, detail) => {
    setMode(nextMode);
    setLimit(detail || null);
    setTier(detail?.upgrade_tier || detail?.tier_choice || (WEAPON_FEATURES.has(detail?.feature) ? 'weapon' : 'pro'));
    setError('');
    setOpen(true);
    loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    const onLimit = event => show('limit', event.detail);
    const onUpgrade = event => show(event.detail?.feature ? 'limit' : 'upgrade', event.detail || null);
    window.addEventListener(LIMIT_EVENT, onLimit);
    window.addEventListener(UPGRADE_EVENT, onUpgrade);
    return () => {
      window.removeEventListener(LIMIT_EVENT, onLimit);
      window.removeEventListener(UPGRADE_EVENT, onUpgrade);
    };
  }, [show]);

  // After login / on load: ask once when a trial has ended. Never auto-subscribes.
  useEffect(() => {
    if (!getToken()) return;
    loadStatus().then(data => {
      if (data?.trial_ended_prompt) show('trial_ended');
    });
  }, [loadStatus, show]);

  // Deep link from the extension or emails: any page + ?upgrade=1 opens the window.
  useEffect(() => {
    if (router.isReady && router.query.upgrade === '1' && getToken()) show('upgrade');
  }, [router.isReady, router.query.upgrade, show]);

  // Checkout can return to the page the student was on; confirm it here (Settings does its own).
  useEffect(() => {
    if (!router.isReady || router.pathname === '/settings') return;
    const { billing, session_id: sessionId, ...rest } = router.query;
    if (billing !== 'success' && billing !== 'cancelled') return;
    const clean = () => router.replace({ pathname: router.pathname, query: rest }, undefined, { shallow: true });
    if (billing === 'cancelled' || typeof sessionId !== 'string') {
      clean();
      return;
    }
    apiFetch('/billing/confirm-checkout', { method: 'POST', body: JSON.stringify({ session_id: sessionId }) })
      .then(data => {
        setToast(isPaid(data) ? `${tierName(data.tier)} is active. Try that again.` : 'We are still confirming your payment. Refresh in a minute.');
        if (data?.plan) { setStatus(data); announcePlan(data); }
        clean();
      });
  }, [router.isReady, router.query, router.pathname]);

  function close() {
    if (mode === 'trial_ended') apiFetch('/billing/trial-prompt-seen', { method: 'POST' });
    setOpen(false);
  }
  useDialogFocus(dialogRef, close, open);

  async function checkout() {
    setBusy('checkout');
    setError('');
    const data = await apiFetch('/billing/create-checkout-session', {
      method: 'POST',
      body: JSON.stringify({ tier, return_path: router.asPath.split('?')[0] }),
    });
    if (data?.url) {
      if (mode === 'trial_ended') apiFetch('/billing/trial-prompt-seen', { method: 'POST' });
      window.location.href = data.url;
      return;
    }
    setError(apiErrorMessage(data?.detail, 'Checkout could not open. Please try again.'));
    setBusy('');
  }

  async function switchTier() {
    setBusy('switch');
    setError('');
    const data = await apiFetch('/billing/change-plan', { method: 'POST', body: JSON.stringify({ tier }) });
    if (data?.tier === tier) {
      setStatus(data);
      announcePlan(data);
      setOpen(false);
      setToast(`You're on ${tierName(tier)} now. Try that again.`);
    } else {
      setError(apiErrorMessage(data?.detail, 'Your plan could not be changed. Please try again.'));
    }
    setBusy('');
  }

  async function startTrial() {
    setBusy('trial');
    setError('');
    const data = await apiFetch('/billing/start-trial', { method: 'POST' });
    if (isPaid(data)) {
      setStatus(data);
      announcePlan(data);
      setOpen(false);
      setToast('Your 7-day Academic Weapon trial has started. No card needed. It ends on its own.');
    } else {
      setError(apiErrorMessage(data?.detail, 'The trial could not start. Please try again.'));
    }
    setBusy('');
  }

  const copy = limit?.feature ? FEATURE_COPY[limit.feature] : null;
  const isPro = isPaid(status);
  const onTrial = Boolean(status?.on_trial);
  const paidNow = isPro && !onTrial;
  const atTop = paidNow && status?.tier === 'weapon';
  const canSwitch = paidNow && status?.tier === 'pro';
  const canTrial = Boolean(status?.trial_available) && mode !== 'trial_ended';
  const chosen = TIERS[tier];
  const trialEnds = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
    .toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

  let title = canSwitch ? 'Upgrade to Academic Weapon' : 'Upgrade Cordia Classroom';
  let body = canSwitch ? 'Everything in Pro, plus higher limits on the expensive tools.' : 'Get more out of every class.';
  const resets = resetLabel(limit?.resets_at);
  if (mode === 'trial_ended') {
    title = 'Your Academic Weapon trial has ended';
    body = 'You are back on the free plan. Nothing was charged. Want to keep going?';
  } else if (mode === 'limit' && isPro && limit?.plan === 'free') {
    // The limit was hit under the free plan, but the status check just found (or
    // reconnected) the student's subscription.
    title = `Your ${tierName(status?.tier)} plan is active`;
    body = 'We found your subscription and connected it to this account. Close this and try that again.';
  } else if (mode === 'limit' && atTop) {
    title = copy?.title || "You've reached this month's limit";
    body = `You've reached this month's fair-use limit for ${copy?.label || 'this feature'}. It resets ${resets}.`;
  } else if (mode === 'limit' && canSwitch) {
    title = copy?.title || "You've reached this month's Pro limit";
    body = `${messageFor(limit)} Academic Weapon raises it now, or it resets ${resets}.`.trim();
  } else if (mode === 'limit') {
    title = copy?.title || "You've reached a free limit";
    body = `${messageFor(limit)}${resets ? ` ${onTrial ? "Your trial's limits reset" : 'Your free plan resets'} ${resets}.` : ''}`.trim();
  }

  return (
    <>
      {open && (
        <div className="upgrade-overlay" onClick={close}>
          <div ref={dialogRef} tabIndex={-1} className="upgrade-dialog" role="dialog" aria-modal="true" aria-labelledby="upgrade-title" onClick={e => e.stopPropagation()}>
            <button type="button" className="c-icon-btn upgrade-close" aria-label="Close" onClick={close}><X size={20} strokeWidth={1.75} aria-hidden="true" /></button>
            <h3 id="upgrade-title" tabIndex={-1} data-dialog-start>{title}</h3>
            <p className="upgrade-body">{body}</p>
            {copy?.pro && !atTop && <p className="upgrade-highlight">{copy.pro}.</p>}

            {canSwitch && (
              <>
                <ul className="upgrade-benefits">
                  {TIERS.weapon.benefits.map(item => <li key={item}>{item}</li>)}
                </ul>
                {error && <div className="upgrade-error">{error}</div>}
                <div className="upgrade-actions">
                  <button className="btn-upgrade" data-agent-wait="wait.plan.switch" onClick={switchTier} disabled={Boolean(busy)}>
                    {busy === 'switch' ? 'Switching...' : `Switch to Academic Weapon · ${TIERS.weapon.price}/${TIERS.weapon.per}`}
                  </button>
                  <button className="upgrade-later" onClick={close}>Not now</button>
                </div>
                <p className="upgrade-fineprint">You pay only the difference for the rest of this month, on the card you already use.</p>
              </>
            )}

            {!paidNow && (
              <>
                <div className="upgrade-tiers" role="radiogroup" aria-label="Plan">
                  {Object.entries(TIERS).map(([key, option]) => (
                    <button
                      key={key}
                      role="radio"
                      aria-checked={tier === key}
                      className={tier === key ? 'active' : ''}
                      data-agent-wait={'wait.upgrade.tier:' + key}
                      onClick={() => setTier(key)}
                    >
                      <strong>{option.name}</strong>
                      <span>{option.price} / {option.per}</span>
                    </button>
                  ))}
                </div>
                <p className="upgrade-pitch">{chosen.pitch}</p>
                <ul className="upgrade-benefits">
                  {chosen.benefits.map(item => <li key={item}>{item}</li>)}
                </ul>
                {error && <div className="upgrade-error">{error}</div>}
                {canTrial && (
                  <p className="upgrade-highlight">
                    Try Academic Weapon free for 7 days. It ends on <strong>{trialEnds}</strong> and will <strong>not</strong> start a paid
                    subscription: you go back to Free. No card needed.
                  </p>
                )}
                <div className="upgrade-actions">
                  {canTrial && (
                    <button className="btn-upgrade" data-agent-wait="wait.trial" onClick={startTrial} disabled={Boolean(busy)}>
                      {busy === 'trial' ? 'Starting...' : 'Start my free 7-day trial'}
                    </button>
                  )}
                  <button className={canTrial ? 'btn-outline' : 'btn-upgrade'} data-agent-wait="wait.upgrade" onClick={checkout} disabled={Boolean(busy)}>
                    {busy === 'checkout' ? 'Opening secure checkout...' : `${canTrial ? 'Or subscribe now' : tier === 'pro' ? 'Upgrade to Pro' : `Get ${chosen.name}`} · ${chosen.price}/${chosen.per}`}
                  </button>
                  <button className="upgrade-later" onClick={close}>Not now</button>
                </div>
                <p className="upgrade-fineprint">Have a promo code? Add it at checkout. Cancel anytime.</p>
              </>
            )}

            {mode === 'upgrade' && !isPro && (
              <details className="upgrade-free">
                <summary>What's in Free</summary>
                <ul>{FREE_SUMMARY.map(item => <li key={item}>{item}</li>)}</ul>
              </details>
            )}
          </div>
        </div>
      )}
      <style jsx>{`
        .upgrade-overlay { position: fixed; inset: 0; background: var(--scrim); display: flex; align-items: center; justify-content: center; z-index: 2000; padding: 16px; }
        .upgrade-dialog { position: relative; width: 100%; max-width: 440px; max-height: 92vh; overflow-y: auto; background: var(--lg-panel); -webkit-backdrop-filter: var(--lg-filter); backdrop-filter: var(--lg-filter); border: 1px solid var(--lg-edge); color: var(--ink); border-radius:20px; padding: 28px 24px 20px; box-shadow: var(--lg-highlight), var(--lg-shadow); }
        .upgrade-close { position: absolute; top: 12px; right: 12px; }
        h3 { margin: 0 0 8px; padding-right: 40px; font-size:1.25rem; color: var(--ink); }
        .upgrade-body { margin: 0 0 10px; color: var(--ink); }
        .upgrade-highlight { margin: 0 0 12px; font-weight:600; }
        .upgrade-benefits { margin: 0 0 16px; padding-left: 18px; }
        .upgrade-benefits li { margin: 4px 0; }
        .upgrade-tiers { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 12px; }
        .upgrade-tiers button { border: 1.5px solid var(--line); background: transparent; border-radius:12px; padding: 10px; font-size:0.8125rem; line-height:1.35; cursor: pointer; color: inherit; text-align: left; }
        .upgrade-tiers span { display: block; font-size: 0.8125rem; color: var(--olive-ink); margin-top: 2px; }
        .upgrade-pitch { margin: 0 0 8px; color: var(--muted); }
        .upgrade-actions { display: flex; flex-direction: column; gap: 8px; }
        .upgrade-actions .btn-upgrade { width: 100%; padding: 12px; border: none; border-radius:12px; background: var(--olive); color: var(--on-olive); font-weight:600; cursor: pointer; }
        .upgrade-actions .btn-outline { width: 100%; padding: 11px; }
        .upgrade-later { border: 1px solid var(--line); border-radius:12px; background: transparent; color: var(--ink); font-weight:600; cursor: pointer; padding: 6px; }
        .upgrade-error { color: var(--error); margin-bottom: 10px; }
        .upgrade-fineprint { margin: 10px 0 0; font-size: 0.8125rem; color: var(--muted); text-align: center; }
        .upgrade-free { margin-top: 12px; font-size:0.9375rem; }
      `}</style>
    </>
  );
}
