import { useState, useEffect } from 'react';
import { openMakeItYours } from '../lib/makeItYours.mjs';
import { useRouter } from 'next/router';
import { useRequireAuth } from '../lib/auth';
import Link from 'next/link';
import { apiErrorMessage, apiFetch, cacheUserIdentity, clearAuth, getUserEmail, getUserId, getUserName, openUpgrade } from '../lib/api';
import { recordingsOf, deleteRecordingsOf } from '../lib/lectureUploads';
import { deleteNote } from '../lib/recordingPrompt.mjs';
import { signOut as signOutCarefully } from '../lib/signOut';
import { EXTENSION_STORE_URL } from '../lib/extension';
import { FEATURE_COPY, FREE_SUMMARY, METERED, TIERS, TIER_ORDER, isPaid, resetLabel, tierName } from '../lib/plans';
import { PLAN_EVENT, cardState, isUnlimited, planLabel, settingsTabFrom } from '../lib/planState.mjs';
import PlanSkeleton from '../components/PlanSkeleton';
import AssistantPlanCard from '../components/assistant/AssistantPlanCard';
import LearningStylePicker from '../components/LearningStylePicker';
import { useLearningStyle } from '../lib/learningStyle';
import TutorSettings from '../components/TutorSettings';
import MemoryTrickSettings from '../components/MemoryTrickSettings';
import MemorySettings from '../components/MemorySettings';
import { Check, CreditCard, Download, LogOut, Palette, Puzzle, Trash2, UserRound } from 'lucide-react';
import { downloadMyData } from '../lib/accountExport';
import BodyPortal from '../components/BodyPortal';
import SharingSettings from '../components/SharingSettings';
import PhoneSettings from '../components/PhoneSettings';
import { AccountPhotoButton, useAccountPhoto } from '../components/AccountPhoto';
import { initialsFor } from '../lib/avatar.mjs';
import ConnectorsSettings from '../components/ConnectorsSettings';
import ConnectedApps from '../components/ConnectedApps';
import useScrollerTabs from '../lib/useScrollerTabs';
import { canvasStatus } from '../lib/canvas';
import { openHelp } from '../lib/help';
import SegmentedControl from '../components/SegmentedControl';

export default function SettingsPage() {
  const { ready } = useRequireAuth();
  const router = useRouter();
  const [activeSection, setActiveSection] = useState(() => (['grove', 'assistant', 'learn'].includes(String(router.query.section)) ? 'account' : settingsTabFrom(router.query) || 'account'));
  const tabsRef = useScrollerTabs(activeSection);
  const [profileName, setProfileName] = useState('');

  // /settings?section=tutor (or ?tab=billing) opens a tab directly. Old links land on the tab that now holds them:
  // Study is part of Tutor, Appearance part of Account; the grove moved to Progress and Learn
  // Cordia lives in Help. The first render already reads the address, so Plan never flashes Account first.
  useEffect(() => {
    if (!router.isReady) return;
    const section = String(router.query.section ?? '');
    if (section === 'grove') { router.replace('/progress'); return; }
    // The Assistant moved to its own page; its app still links here when an app connects.
    if (section === 'assistant') { const { section: _s, ...rest } = router.query; router.replace({ pathname: '/assistant', query: rest }); return; }
    if (section === 'learn') { setActiveSection('account'); router.replace('/settings', undefined, { shallow: true }); openHelp(); return; }
    const key = settingsTabFrom(router.query);
    if (key) setActiveSection(key);
  }, [router.isReady, router.query.section, router.query.tab]);

  // Picking a tab updates the address, so Back and shared links land on it.
  function pickSection(key) {
    setActiveSection(key);
    router.replace({ pathname: '/settings', query: key === 'account' ? {} : { section: key } }, undefined, { shallow: true });
  }
  const [canvasReady, setCanvasReady] = useState(false);
  const [extensionInstalled, setExtensionInstalled] = useState(false);
  const [deleting, setDeleting] = useState(null); // null | { text, busy, error }
  const [unsentHere, setUnsentHere] = useState(0); // this account's unsent recordings on this device (the delete confirm says so)
  const confirming = Boolean(deleting);
  useEffect(() => {
    if (!confirming) return undefined;
    let current = true;
    const owner = getUserId();
    recordingsOf(owner).then(ids => { if (current && getUserId() === owner) setUnsentHere(ids.length); }, () => {});
    return () => { current = false; };
  }, [confirming]);
  const [exporting, setExporting] = useState(''); // '' | 'busy' | 'failed'
  useEffect(() => {
    if (!ready) return;
    canvasStatus().then(data => setCanvasReady(Boolean(data)));
    setExtensionInstalled(document.documentElement.getAttribute('data-asai-extension') === 'ready');
  }, [ready]);
  const [email, setEmail] = useState('');

  // Billing state
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [upgrading, setUpgrading] = useState(false);
  const [managing, setManaging] = useState(false);
  const [message, setMessage] = useState('');


  // Study style (in Tutor)
  const { learningStyle, saveStyle } = useLearningStyle();
  const [savingStyle, setSavingStyle] = useState(false);
  const photo = useAccountPhoto();

  async function chooseStyle(style) {
    setSavingStyle(true);
    const data = await saveStyle(style);
    setSavingStyle(false);
    setMessage(data?.enabled ? 'Saved.' : apiErrorMessage(data?.detail, 'Could not save that.'));
  }

  useEffect(() => {
    if (!ready) return;
    setEmail(getUserEmail() || '');
    setProfileName(getUserName() || '');
    apiFetch('/auth/me').then(identity => {
      if (!identity?.user_id) return;
      cacheUserIdentity(identity);
      setEmail(identity.email || getUserEmail() || '');
      setProfileName(identity.name || '');
    });

    if (router.query.billing === 'success') {
      setActiveSection('plan');
      const sessionId = typeof router.query.session_id === 'string' ? router.query.session_id : '';
      if (sessionId) {
        setMessage('Confirming your Cordia Classroom subscription...');
        confirmCheckout(sessionId);
      } else {
        setMessage('Checkout returned without a confirmation reference. Checking your plan...');
        loadStatus();
      }
    } else {
      if (router.query.billing === 'cancelled') setMessage('Checkout cancelled. Your plan did not change.');
      loadStatus();
    }
  }, [ready, router.query]);

  async function confirmCheckout(sessionId) {
    setLoading(true);
    const data = await apiFetch('/billing/confirm-checkout', {
      method: 'POST',
      body: JSON.stringify({ session_id: sessionId }),
    });
    if (isPaid(data)) {
      setStatus(data);
      setMessage(`${tierName(data.tier)} is active.`);
      router.replace('/settings?section=plan', undefined, { shallow: true });
    } else {
      setMessage(apiErrorMessage(data?.detail, 'We could not confirm this Checkout session. Please contact support.'));
      await loadStatus();
    }
    setLoading(false);
  }

  async function loadStatus() {
    setLoading(true);
    const data = await apiFetch('/billing/status');
    if (data) setStatus(data);
    setLoading(false);
  }

  // A trial started from the upgrade window (or any other plan change) shows here at once: the new status comes
  // with the announcement, and a fresh read behind it confirms it. /billing/status is never cached (lib/apiCache.mjs).
  useEffect(() => {
    if (!ready) return undefined;
    const onPlan = event => {
      if (event.detail?.tier) setStatus(event.detail);
      apiFetch('/billing/status').then(data => { if (data?.tier) setStatus(data); });
    };
    window.addEventListener(PLAN_EVENT, onPlan);
    return () => window.removeEventListener(PLAN_EVENT, onPlan);
  }, [ready]);

  async function handleUpgrade(tier) {
    setUpgrading(true);
    const data = await apiFetch('/billing/create-checkout-session', {
      method: 'POST',
      body: JSON.stringify({ tier }),
    });
    if (data?.url) {
      window.location.href = data.url;
    } else {
      setMessage(apiErrorMessage(data?.detail, 'Failed to start checkout. Please try again.'));
      setUpgrading(false);
    }
  }

  // A paid student moves between Pro and Academic Weapon on the same subscription.
  async function handleSwitch(tier) {
    const upgrade = TIER_ORDER.indexOf(tier) > TIER_ORDER.indexOf(status?.tier);
    const note = upgrade
      ? `Switch to ${tierName(tier)}? You pay the difference for the rest of this month now.`
      : `Switch to ${tierName(tier)}? Your lower limits start now, and the unused part of this month comes off your next bill.`;
    if (!window.confirm(note)) return;
    setUpgrading(true);
    const data = await apiFetch('/billing/change-plan', { method: 'POST', body: JSON.stringify({ tier }) });
    if (data?.tier === tier) {
      setStatus(data);
      setMessage(`You're on ${tierName(tier)} now.`);
    } else {
      setMessage(apiErrorMessage(data?.detail, 'Your plan could not be changed. Please try again.'));
    }
    setUpgrading(false);
  }

  async function handleManageBilling() {
    setManaging(true);
    const data = await apiFetch('/billing/create-portal-session', { method: 'POST' });
    if (data?.url) {
      window.location.href = data.url;
    } else {
      setMessage(apiErrorMessage(data?.detail, 'Could not open billing management. Please try again.'));
      setManaging(false);
    }
  }

  async function deleteAccount(event) {
    event.preventDefault();
    if (deleting.text !== 'DELETE' || deleting.busy) return;
    const owner = getUserId();
    setDeleting(current => ({ ...current, busy: true, error: '' }));
    const data = await apiFetch('/auth/account', { method: 'DELETE', body: JSON.stringify({ confirm: 'DELETE' }) });
    if (data?.deleted) {
      // The account is gone: its unsent recordings on this device go with it (never another account's).
      try { await deleteRecordingsOf(owner); } catch { /* storage blocked: nothing to delete */ }
      clearAuth();
      router.replace('/?deleted=1');
    } else {
      setDeleting(current => ({ ...current, busy: false, error: apiErrorMessage(data?.detail, 'Your account could not be deleted. Try again or email support@cordiaai.io.') }));
    }
  }

  if (!ready) return null;

  const isPlus = isPaid(status);
  const onTrial = Boolean(status?.on_trial);
  const paidNow = isPlus && !onTrial;
  const currentTier = paidNow ? status.tier : 'free';
  const unlimited = isUnlimited(status);

  const sections = [
    { key: 'account', label: 'Account' },
    { key: 'tutor', label: 'Tutor' },
    { key: 'plan', label: 'Plan & billing' },
    { key: 'connectors', label: 'Connectors' },
  ];
  const initials = initialsFor(profileName, email);

  function onTabKey(event) {
    const index = sections.findIndex(section => section.key === activeSection);
    const next = event.key === 'ArrowRight' ? index + 1 : event.key === 'ArrowLeft' ? index - 1 : null;
    if (next === null) return;
    event.preventDefault();
    const target = sections[(next + sections.length) % sections.length];
    pickSection(target.key);
    document.getElementById(`tab-${target.key}`)?.focus();
  }

  return (
    <>
      <div className="c-page profile-page">
        <header className="c-page-head"><h1 className="c-title">Settings</h1></header>

        <SegmentedControl kind="tabs" label="Settings" className="profile-tabs" scroller innerRef={tabsRef} onKeyDown={onTabKey}>
          {sections.map(section => (
            <button
              key={section.key}
              id={`tab-${section.key}`}
              type="button"
              role="tab"
              aria-selected={activeSection === section.key}
              aria-controls={`panel-${section.key}`}
              tabIndex={activeSection === section.key ? 0 : -1}
              onClick={() => pickSection(section.key)}
              data-agent-target={'settings.tab.' + section.key}
            >
              {section.label}
            </button>
          ))}
        </SegmentedControl>

        {message && <div className="profile-message" role="status">{message}</div>}

        {activeSection === 'plan' && (
          <div className="profile-section" role="tabpanel" id="panel-plan" aria-labelledby="tab-plan">
            {loading ? (
              <PlanSkeleton />
            ) : !status ? (
              <div className="c-card settings-card plan-failed" role="alert">
                <span>We couldn’t load your plan.</span>
                <button type="button" className="c-btn c-btn--secondary" onClick={loadStatus}>Try again</button>
              </div>
            ) : (
              <div className="plan-loaded">
                <div className="c-card settings-card billing-current-plan">
                  <div className="plan-badge" data-plan={isPlus ? 'plus' : 'free'}>
                    {planLabel(status)}
                  </div>
                  <div className="plan-usage">
                    {METERED.map(feature => {
                      const item = status?.features?.[feature];
                      if (!item) return null;
                      if (unlimited) {
                        return (
                          <div key={feature} className="plan-usage-row">
                            <span className="plan-usage-label">{FEATURE_COPY[feature].label}</span>
                            <span className="c-meta">Unlimited</span>
                          </div>
                        );
                      }
                      const pct = item.limit ? Math.min(100, (item.used / item.limit) * 100) : 0;
                      return (
                        <div key={feature} className="plan-usage-row">
                          <span className="plan-usage-label">{FEATURE_COPY[feature].label}</span>
                          <span className="c-meta">{item.used} / {item.limit}</span>
                          <div className="c-bar"><span style={{ width: pct + '%', background: pct >= 100 ? 'var(--error)' : undefined }} /></div>
                        </div>
                      );
                    })}
                    {status?.resets_at && !unlimited && <span className="c-meta">Resets {resetLabel(status.resets_at)}</span>}
                  </div>
                  {onTrial && status?.trial_ends_at && <span className="c-meta">Trial ends {new Date(status.trial_ends_at).toLocaleDateString([], { month: 'short', day: 'numeric' })}</span>}
                  {isPlus && !onTrial && status?.period_end && (
                    <span className="c-meta">{status.cancel_at_period_end ? 'Ends' : 'Renews'} {new Date(status.period_end).toLocaleDateString([], { month: 'short', day: 'numeric' })}</span>
                  )}
                  {status?.past_due && <div className="plan-warning" role="alert">Payment failed. Update your card.</div>}
                </div>

                <AssistantPlanCard status={status} />

                <div className="billing-plans">
                  <div className={'c-card settings-card plan-card' + (!isPlus ? ' plan-card-current' : '')}>
                    <h2 className="c-section-title">Free</h2>
                    <div className="plan-price">$0 <span>/month</span></div>
                    <ul className="plan-features">
                      {FREE_SUMMARY.map(item => <li key={item}><Check size={18} strokeWidth={2} aria-hidden="true" />{item}</li>)}
                    </ul>
                    {!isPlus && <span className="plan-current-label">Current</span>}
                  </div>

                  {Object.entries(TIERS).map(([key, tier]) => {
                    const current = currentTier === key;
                    const trialCard = cardState(status, key) === 'trial';
                    return (
                      <div key={key} className={'c-card settings-card plan-card plan-card-pro' + (current || trialCard ? ' plan-card-current' : '')}>
                        <h2 className="c-section-title">{tier.name}</h2>
                        <div className="plan-price">{tier.price}<span>/{tier.per}</span></div>
                        <span className="c-meta">{tier.pitch}</span>
                        <ul className="plan-features">
                          {tier.benefits.map(item => <li key={item}><Check size={18} strokeWidth={2} aria-hidden="true" />{item}</li>)}
                        </ul>
                        <div className="plan-actions">
                          {current ? (
                            <>
                              <span className="plan-current-label">Current</span>
                              {status?.source !== 'manual' && (
                                <button type="button" className="c-btn c-btn--secondary" data-agent-wait="wait.plan.manage" onClick={handleManageBilling} disabled={managing}>
                                  <CreditCard size={20} strokeWidth={1.75} aria-hidden="true" />{managing ? 'Opening…' : 'Manage'}
                                </button>
                              )}
                            </>
                          ) : paidNow ? (
                            <button type="button" className="c-btn c-btn--secondary" data-agent-wait={'wait.plan.switch:' + key} onClick={() => handleSwitch(key)} disabled={upgrading}>
                              {upgrading ? 'Switching…' : `Switch to ${tier.name}`}
                            </button>
                          ) : (
                            <>
                              {trialCard && <span className="plan-current-label">Your trial</span>}
                              {key === 'weapon' && status?.trial_available && (
                                <button type="button" className="c-btn c-btn--primary" data-agent-wait="wait.trial" onClick={() => openUpgrade({ tier_choice: 'weapon' })} disabled={upgrading}>Start free trial</button>
                              )}
                              <button type="button" className={key === 'weapon' && status?.trial_available ? 'c-btn c-btn--secondary' : 'c-btn c-btn--primary'} data-agent-wait={'wait.upgrade:' + key} onClick={() => handleUpgrade(key)} disabled={upgrading}>
                                {upgrading ? 'Opening…' : `Choose ${tier.name}`}
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {activeSection === 'connectors' && (
          <div className="profile-section c-stack" role="tabpanel" id="panel-connectors" aria-labelledby="tab-connectors">
            <ConnectorsSettings />
            <div className="c-card settings-card settings-row">
              <span className="setting-text"><Puzzle size={20} strokeWidth={1.75} aria-hidden="true" /><span className="c-section-title">Chrome extension</span></span>
              {extensionInstalled
                ? <span className="c-meta">Installed</span>
                : <a className="c-btn c-btn--secondary" href={EXTENSION_STORE_URL} target="_blank" rel="noopener noreferrer" data-agent-wait="wait.extension">Get extension</a>}
            </div>
            <ConnectedApps />
            {canvasReady && <SharingSettings />}
          </div>
        )}

        {activeSection === 'tutor' && (
          <div className="profile-section c-stack" role="tabpanel" id="panel-tutor" aria-labelledby="tab-tutor">
            <TutorSettings />
            <MemoryTrickSettings />
            <MemorySettings />
            {learningStyle?.enabled && (
              <div className="c-card settings-card">
                <h2 className="c-section-title">Explain things to me with…</h2>
                <p className="c-meta settings-note">Sets which Explain view opens first. Every view is always one tap away.</p>
                <LearningStylePicker value={learningStyle.style} onSelect={chooseStyle} disabled={savingStyle} />
                {learningStyle.style && (
                  <button type="button" className="c-btn c-btn--quiet" onClick={() => chooseStyle(null)} disabled={savingStyle}>Use standard</button>
                )}
              </div>
            )}
          </div>
        )}

        {activeSection === 'account' && (
          <div className="profile-section c-stack" role="tabpanel" id="panel-account" aria-labelledby="tab-account">
            <div className="c-card settings-card me-card">
              <AccountPhotoButton initials={initials} inputRef={photo.inputRef} busy={photo.busy} />
              {photo.input}
              <div className="me-names">
                <strong>{profileName || 'Your account'}</strong>
                <span className="c-meta">{email}</span>
                <span className="me-photo-actions">
                  <button type="button" className="c-chip" disabled={photo.busy} onClick={() => photo.inputRef.current?.click()}>{photo.slow ? 'Uploading…' : photo.own ? 'Change photo' : 'Upload photo'}</button>
                  {photo.own && !photo.busy && <button type="button" className="c-chip" onClick={photo.remove} aria-label="Remove photo">Remove</button>}
                </span>
              </div>
              <button type="button" className="c-btn c-btn--secondary" data-agent-wait="wait.signout" onClick={async () => { await signOutCarefully(); router.push('/'); }}><LogOut size={20} strokeWidth={1.75} aria-hidden="true" />Sign out</button>
            </div>
            {/* Appearance: light or dark lives in Make it yours now, with the theme, accent, background, font, text size and glass. */}
            <div className="c-card settings-card settings-row">
              <span className="setting-text"><Palette size={20} strokeWidth={1.75} aria-hidden="true" /><span className="c-section-title" id="settings-appearance">Appearance</span><span className="c-meta" id="settings-appearance-note">Theme, accent, background, font, text size, light or dark, and glass.</span></span>
              <button type="button" className="c-btn c-btn--secondary" aria-describedby="settings-appearance-note" data-agent-target="settings.make-it-yours" onClick={event => openMakeItYours(event.currentTarget)}>Make it yours</button>
            </div>
            <div className="c-card settings-card settings-row">
              <span className="setting-text"><UserRound size={20} strokeWidth={1.75} aria-hidden="true" /><span className="c-section-title">Profile and privacy</span></span>
              <Link href="/settings/privacy" className="c-btn c-btn--secondary" data-agent-target="settings.privacy">Open</Link>
            </div>
            <PhoneSettings />
            <div className="c-card settings-card settings-row">
              <span className="setting-text"><Download size={20} strokeWidth={1.75} aria-hidden="true" /><span className="c-section-title">Download my data</span><span className="c-meta">Your profile, guides, notes, lectures, practice history, Tutor chats and what the Tutor remembers, as one JSON file.</span></span>
              <button type="button" className="c-btn c-btn--secondary" disabled={exporting === 'busy'} data-agent-target="settings.download-data"
                onClick={async () => { setExporting('busy'); setExporting((await downloadMyData()) ? '' : 'failed'); }}>
                {exporting === 'busy' ? 'Preparing…' : 'Download'}
              </button>
              {exporting === 'failed' && <p className="retain-action-error settings-export-note" role="alert">The download didn’t start. Try again.</p>}
            </div>
            <div className="c-card settings-card settings-row">
              <span className="setting-text"><Trash2 size={20} strokeWidth={1.75} aria-hidden="true" /><span className="c-section-title">Delete account</span></span>
              <button type="button" className="c-btn c-btn--secondary settings-danger" data-agent-wait="wait.account.delete" onClick={() => setDeleting({ text: '', busy: false, error: '' })}>Delete account</button>
            </div>
            <nav className="settings-links" aria-label="Policies">
              <a href="/privacy" data-agent-target="settings.link.privacy">Privacy</a>
              <a href="/terms" data-agent-target="settings.link.terms">Terms</a>
              <a href="/honor-code" data-agent-target="settings.link.honor-code">Honor code</a>
            </nav>
          </div>
        )}
      </div>

      {deleting && (
        <BodyPortal>
          <div className="c-scrim" onClick={() => !deleting.busy && setDeleting(null)}>
            <form className="c-sheet delete-sheet" role="dialog" aria-modal="true" aria-labelledby="delete-title" onSubmit={deleteAccount} onClick={event => event.stopPropagation()}>
              <h2 id="delete-title" className="c-title">Delete your account?</h2>
              <p>This permanently deletes your study guides, notes, flashcards, lectures, classes, progress and Canvas connection, and cancels a paid plan. Sets you shared with a class are removed too. It can’t be undone.</p>
              {unsentHere > 0 && <p className="delete-unsent" data-delete-unsent>{deleteNote(unsentHere)}</p>}
              <label className="c-field">
                <span>Type DELETE to confirm</span>
                <input className="c-input" data-agent-wait="wait.account.delete.type" value={deleting.text} onChange={event => setDeleting(current => ({ ...current, text: event.target.value }))} autoComplete="off" autoFocus />
              </label>
              {deleting.error && <p className="delete-error" role="alert">{deleting.error}</p>}
              <div className="delete-actions">
                <button type="button" className="c-btn c-btn--secondary" onClick={() => setDeleting(null)} disabled={deleting.busy}>Cancel</button>
                <button type="submit" className="c-btn c-btn--primary delete-confirm" data-agent-wait="wait.account.delete.confirm" disabled={deleting.text !== 'DELETE' || deleting.busy}>{deleting.busy ? 'Deleting…' : 'Delete account'}</button>
              </div>
            </form>
          </div>
        </BodyPortal>
      )}

      <style jsx>{`
        .delete-sheet { display: grid; gap: 16px; width: min(480px, 100%); }
        .delete-sheet p { margin: 0; }
        .delete-error { color: var(--error); font-weight: 600; }
        .delete-actions { display: flex; justify-content: flex-end; gap: 8px; }
        :global(.delete-confirm:not(:disabled)) { background: var(--error-solid) !important; border-color: var(--error-solid) !important; color: var(--on-error) !important; }
        :global(.settings-danger) { color: var(--error) !important; }
        .profile-page { width: min(var(--page-max), 100%); margin: 0 auto; }
        :global(.profile-tabs) { justify-self: start; max-width: 100%; overflow-x: auto; }
        .profile-message { padding: 14px 18px; border-radius:var(--r-card); background: var(--olive-tint); font-weight:600; }
        .profile-section { animation: fadeIn 0.2s ease; }
        .settings-row :global(.c-seg) button { display: inline-flex; align-items: center; gap: 6px; }
        .settings-export-note { flex-basis: 100%; margin: 0; }
        .settings-note { margin: 0; }
        .settings-links { display: flex; gap: 1.25rem; font:600 0.8125rem/1 var(--font-sans); }
        /* Straight on the page backdrop, so the strong muted ink (4.5:1 there), not the card muted. */
        .settings-links a { color: var(--muted-strong); }
        .me-card { display: flex; align-items: center; gap: 1rem; }
        .me-card :global(.me-avatar) { position: relative; display: grid; place-items: center; width: 64px; height: 64px; flex: 0 0 auto; padding: 0; border: 0; border-radius:50%; background: var(--meter); color: var(--on-meter); font:600 1.375rem/1 var(--font-sans); cursor: pointer; }
        .me-card :global(.me-avatar .c-avatar-photo) { border-radius: 50%; }
        .me-card :global(.me-avatar) { transition: transform 150ms ease, box-shadow 150ms ease; }
        @media (hover: hover) { .me-card :global(.me-avatar:not(:disabled):hover) { transform: var(--lift); box-shadow: var(--lift-shadow); } }
        .me-card :global(.me-avatar:not(:disabled):active) { transform: scale(0.96); transition-duration: 120ms; }
        .me-card :global(.me-avatar:focus-visible) { box-shadow: var(--lift-shadow); }
        .me-card :global(.me-avatar[aria-busy]) { cursor: progress; }
        @media (prefers-reduced-motion: reduce) { .me-card :global(.me-avatar), .me-card :global(.me-avatar *) { transition: none !important; transform: none !important; } }
        .me-card :global(.me-avatar[aria-busy] .c-avatar-photo), .me-card :global(.me-avatar[aria-busy] > span:first-child) { opacity: .55; transition: opacity .2s ease; }
        .me-photo-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
        .me-names { display: grid; gap: 2px; flex: 1; min-width: 0; }
        .me-names > :not(.me-photo-actions) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .me-names strong { font:600 1.25rem/1.15 var(--font-sans); }
        .billing-current-plan { margin-bottom: 1rem; }
        .plan-badge { justify-self: start; padding: 6px 14px; border-radius:var(--r-pill); background: var(--card-sunk); font-weight:600; }
        .plan-badge[data-plan="plus"] { color: var(--meter-ink); }
        .plan-usage { display: grid; gap: 10px; }
        .plan-usage-row { display: grid; grid-template-columns: 1fr auto; gap: 6px 12px; }
        .plan-usage-row .c-bar { grid-column: 1 / -1; }
        .plan-usage-label { text-transform: capitalize; font-weight:600; }
        .plan-usage-row :global(.c-meta) { font-variant-numeric: tabular-nums; }
        /* The plan arrives in place of its skeleton: same shape, so only opacity changes. */
        .plan-failed { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
        .plan-loaded { animation: fadeIn 0.2s ease; }
        @media (prefers-reduced-motion: reduce) { .plan-loaded, .profile-section { animation: none; } }
        .plan-warning { color: var(--error); font-weight:600; }
        .billing-plans { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
        @media (max-width: 1100px) and (min-width: 768px) { .billing-plans { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
        .plan-card { align-content: start; }
        .plan-card-current { box-shadow: 0 0 0 2px var(--meter); }
        .plan-price { font:600 1.75rem/1 var(--font-sans); }
        .plan-price span { font-size: 0.9375rem; font-weight:500; }
        .plan-features { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
        .plan-features li { display: flex; gap: 8px; align-items: flex-start; }
        .plan-features :global(.lucide) { color: var(--meter-ink); margin-top: 2px; }
        .plan-current-label { color: var(--meter-ink); font-weight:600; }
        .plan-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; }
        /* A long plan name at Larger text wraps inside the card instead of running into its padding. */
        .plan-actions :global(.c-btn) { min-width: 0; max-width: 100%; height: auto; padding-block: 0.75rem; white-space: normal; text-align: center; line-height: 1.25; }
        @media (max-width: 767px) { .billing-plans { grid-template-columns: 1fr; } .me-card { flex-wrap: wrap; } .me-names { flex: 1 1 0; min-width: 0; } .me-card > :global(.c-btn) { width: 100%; } }
        @keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }
      `}</style>
    </>
  );
}
