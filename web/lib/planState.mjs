// What a student's plan is, read from /billing/status, in one place for Settings and Pricing.
// The backend (entitlements.entitlement) stays the only place a number is enforced; this only decides what to show.
import { TIERS, isPaid, tierName } from './plans.js';

// Anything that changes the plan (a started trial, a switch, a confirmed Checkout) announces the new status here,
// so a screen already open shows it without a reload.
export const PLAN_EVENT = 'cordia:plan';

export function announcePlan(status) {
  if (typeof window !== 'undefined' && status) window.dispatchEvent(new CustomEvent(PLAN_EVENT, { detail: status }));
}

// The tier the account is on right now. A free trial is the trial's tier: a student trying Academic Weapon is on it.
export const effectiveTier = status => (isPaid(status) ? status.tier : 'free');

// "Academic Weapon trial" while on a trial, else the plan's name.
export const planLabel = status => (status?.on_trial ? `${tierName(status.tier)} trial` : tierName(effectiveTier(status)));

// UNLIMITED_USER_IDS accounts (entitlements.py `unlimited`): no allowance, so no meter.
export const isUnlimited = status => Boolean(status?.unlimited);

// The label a plan card shows for this account: 'current' for the plan it is on, 'trial' while that plan is a trial.
export function cardState(status, key) {
  if (!status) return '';
  if (effectiveTier(status) !== key) return '';
  return status.on_trial ? 'trial' : 'current';
}

export const SETTINGS_TABS = ['account', 'tutor', 'plan', 'connectors'];
// Old and informal names for a tab; every one opens the tab that now holds it.
const TAB_ALIASES = { subscription: 'plan', billing: 'plan', plans: 'plan', profile: 'account', learning: 'tutor', study: 'tutor', appearance: 'account', canvas: 'connectors', connections: 'connectors' };

// /settings?section=plan and /settings?tab=billing both open Plan & billing. Unknown names open Account.
export function settingsTabFrom(query = {}) {
  const raw = query.section ?? query.tab;
  const name = String(Array.isArray(raw) ? raw[0] : raw || '').toLowerCase();
  if (!name) return null;
  const key = TAB_ALIASES[name] || name;
  return SETTINGS_TABS.includes(key) ? key : 'account';
}

export const TRIAL_TIER_NAME = TIERS.weapon.name;
