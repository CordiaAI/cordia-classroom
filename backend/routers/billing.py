"""Stripe billing for CordiaClassroom.

Tiers:  Classroom Pro $4.99/month (lookup key classroom_pro_499_monthly)
        Academic Weapon $9.99/month (lookup key classroom_aw_monthly)
        Older prices (classroom_pro_monthly, classroom_pro_semester) still map to a tier so
        existing subscriptions keep working.
Trial:  7 days of Academic Weapon, no card, one per account. Created server-side and set to
        cancel itself at trial end, so it can never turn into a charge on its own.
Switch: a paid student changes tier on the same subscription (/billing/change-plan).
Promo:  Codes live only in the Stripe dashboard and are entered at Checkout
        (allow_promotion_codes). Never write a code into this repository.

Stripe is the source of truth; every change reaches user_subscriptions through
_upsert_from_subscription(), whether it came from Checkout, the trial endpoint or
a webhook.

Cordia Assistant (its own app) sells its add-on on the same Stripe account. Its Checkout
sessions, subscriptions and invoices carry metadata app=cordia_assistant or the price lookup
key assistant_monthly; this webhook skips them (the Assistant's own webhook writes
assistant_subscriptions). A price this code doesn't know never grants a plan.
"""

import logging
import os
import time
from datetime import datetime, timezone
from typing import Literal, Optional

import stripe
from fastapi import APIRouter, Header, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from auth_utils import get_user_id
from database import get_supabase
from services.entitlements import (
    ACTIVE_STATUSES,
    PAID_TIERS,
    PRO,
    STORED_PLAN,
    TIERS,
    TRIAL_DAYS,
    TRIAL_TIER,
    entitlement,
    plan_for,
    subscription_row,
    tier_for,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/billing", tags=["billing"])

Tier = Literal["pro", "weapon"]
LOOKUP_KEYS = {"pro": "classroom_pro_499_monthly", "weapon": "classroom_aw_monthly"}
PRICE_ENV = {"pro": "STRIPE_PRO_PRICE_ID", "weapon": "STRIPE_WEAPON_PRICE_ID"}
# Prices from the single $9.99 plan. Nobody can buy them any more; a subscription on one
# keeps every feature it paid for.
LEGACY_LOOKUP_KEYS = {"classroom_pro_monthly": "weapon", "classroom_pro_semester": "weapon"}
# Cordia Assistant's add-on, sold on the same Stripe account: never a Classroom plan.
ASSISTANT_APP_TAG = "cordia_assistant"
ASSISTANT_LOOKUP_KEY = "assistant_monthly"
_price_cache: dict = {}


class CheckoutRequest(BaseModel):
    tier: Tier = "pro"
    return_path: Optional[str] = Field(default=None, max_length=300)


class ChangePlanRequest(BaseModel):
    tier: Tier


class ConfirmCheckoutRequest(BaseModel):
    session_id: str


def _stripe():
    key = os.getenv("STRIPE_SECRET_KEY")
    if not key:
        raise HTTPException(status_code=503, detail="Billing not configured")
    stripe.api_key = key
    return stripe


def cancel_subscription_for_deletion(user_id: str) -> None:
    """Account deletion ends a paid plan first, so a deleted account is never billed again."""
    row = (get_supabase().table("user_subscriptions").select("stripe_subscription_id,status").eq("user_id", user_id).limit(1).execute().data or [None])[0]
    subscription_id = (row or {}).get("stripe_subscription_id")
    if not subscription_id or (row or {}).get("status") in ("canceled", "incomplete_expired"):
        return
    try:
        _stripe().Subscription.cancel(subscription_id)
    except stripe.error.InvalidRequestError as exc:  # already gone at Stripe
        logger.info("Subscription %s not cancelled: %s", subscription_id, exc)
    except stripe.error.StripeError as exc:
        logger.error("Subscription cancel failed for %s: %s", user_id, exc)
        raise HTTPException(status_code=502, detail="We couldn't cancel your subscription, so your account wasn't deleted. Try again or email support@cordiaai.io.")


def delete_customer_for_deletion(user_id: str) -> None:
    """Account deletion also deletes the Stripe customer record (name, email, saved cards). Stripe keeps the
    invoices and payment records it must keep by law; the customer can no longer be charged or looked up."""
    customer_id = _customer_id(user_id)
    if not customer_id:
        return
    try:
        _stripe().Customer.delete(customer_id)
    except stripe.error.InvalidRequestError as exc:
        if getattr(exc, "code", "") != "resource_missing":
            logger.error("Customer delete rejected for %s: %s", user_id, exc)
            raise
        logger.info("Customer %s already gone at Stripe: %s", customer_id, exc)
    except stripe.error.StripeError as exc:
        logger.error("Customer delete failed for %s: %s", user_id, exc)
        raise HTTPException(status_code=502, detail="Your data is erased, but we couldn't remove your payment record, so deleting your account isn't finished. Try again or email support@cordiaai.io.")


def _frontend() -> str:
    return os.getenv("FRONTEND_URL", "http://localhost:3000").rstrip("/")


def _safe_path(path: Optional[str], default: str) -> str:
    if path and path.startswith("/") and not path.startswith("//"):
        return path
    return default


def _plain(value) -> dict:
    if hasattr(value, "to_dict_recursive"):
        return value.to_dict_recursive()
    if hasattr(value, "to_dict"):
        return value.to_dict()
    return dict(value)


def _price_id(tier: str) -> str:
    """Env override first, otherwise resolve the Stripe lookup key once and cache it."""
    configured = os.getenv(PRICE_ENV[tier])
    if configured:
        return configured
    if tier not in _price_cache:
        prices = _stripe().Price.list(lookup_keys=[LOOKUP_KEYS[tier]], active=True, limit=1)
        if not prices.data:
            raise HTTPException(status_code=503, detail="Billing not configured")
        _price_cache[tier] = prices.data[0].id
    return _price_cache[tier]


def _tier_of(price: dict) -> Optional[str]:
    """Which paid tier a Stripe price is, matched exactly by lookup key or configured id."""
    key = price.get("lookup_key")
    for tier, lookup_key in LOOKUP_KEYS.items():
        if key == lookup_key or (price.get("id") and price.get("id") == os.getenv(PRICE_ENV[tier])):
            return tier
    return LEGACY_LOOKUP_KEYS.get(key)


def _subscription_tier(subscription: dict) -> Optional[str]:
    """The tier a subscription pays for: its price first, then the tier written into its metadata."""
    items = (subscription.get("items") or {}).get("data") or []
    tier = _tier_of((items[0] if items else {}).get("price") or {})
    metadata_tier = (subscription.get("metadata") or {}).get("tier")
    return tier or (metadata_tier if metadata_tier in PAID_TIERS else None)


def _stripe_lookup_keys(obj: dict):
    """The price lookup keys a Checkout session, subscription or invoice names (items, lines, line_items). Newer
    invoice lines carry the price under pricing.price_details."""
    for group in ("items", "lines", "line_items"):
        for entry in (obj.get(group) or {}).get("data") or []:
            details = (entry.get("pricing") or {}).get("price_details") or {}
            for price in (entry.get("price"), details.get("price"), details):
                if isinstance(price, dict) and price.get("lookup_key"):
                    yield price["lookup_key"]


def _stripe_metadata(obj: dict):
    """The object's metadata, plus its subscription's when Stripe nests it (invoices, expanded sessions)."""
    yield obj.get("metadata") or {}
    yield (obj.get("subscription_details") or {}).get("metadata") or {}
    yield ((obj.get("parent") or {}).get("subscription_details") or {}).get("metadata") or {}
    subscription = obj.get("subscription")
    if isinstance(subscription, dict):
        yield subscription.get("metadata") or {}


def _is_assistant_object(obj: dict) -> bool:
    """Cordia Assistant's own Checkout sessions, subscriptions and invoices: written by the Assistant's webhook,
    never here (metadata.app, also on an invoice's subscription_details, or the assistant_monthly price)."""
    if any(metadata.get("app") == ASSISTANT_APP_TAG for metadata in _stripe_metadata(obj)):
        return True
    return any(key == ASSISTANT_LOOKUP_KEY for key in _stripe_lookup_keys(obj))


def _iso(ts) -> Optional[str]:
    return datetime.fromtimestamp(ts, timezone.utc).isoformat() if ts else None


def _customer_id(user_id: str) -> Optional[str]:
    row = subscription_row(user_id)
    return row.get("stripe_customer_id") if row else None


def _customer_exists(customer_id: str) -> bool:
    """False when the saved customer was deleted or belongs to another Stripe account/mode."""
    try:
        customer = _stripe().Customer.retrieve(customer_id)
    except stripe.InvalidRequestError:
        return False
    return not getattr(customer, "deleted", False)


def _ensure_customer(user_id: str, email: Optional[str] = None) -> str:
    existing = _customer_id(user_id)
    if existing and _customer_exists(existing):
        return existing
    if existing:
        logger.warning(f"Saved Stripe customer {existing} for user {user_id[:8]} no longer exists; creating a new one")
    params = {"metadata": {"user_id": user_id}}
    if email:
        params["email"] = email
    customer_id = _stripe().Customer.create(**params).id
    get_supabase().table("user_subscriptions").upsert(
        {"user_id": user_id, "stripe_customer_id": customer_id}, on_conflict="user_id"
    ).execute()
    return customer_id


# Paid subscriptions that never reached the account (made before user_id metadata, or
# saved under a customer this account no longer points to) are found by email.
_SYNC_TTL_SECONDS = 600
_last_sync: dict = {}


def _pro_product_ids() -> set:
    ids = set()
    for tier in LOOKUP_KEYS:
        try:
            product = _stripe().Price.retrieve(_price_id(tier)).product
            ids.add(product if isinstance(product, str) else product.id)
        except (stripe.StripeError, HTTPException):
            logger.warning("Could not resolve the %s product", tier, exc_info=True)
    return ids


def _is_pro_subscription(subscription: dict, pro_products: set) -> bool:
    """Whether a subscription is for Classroom at all (any paid tier)."""
    if _is_assistant_object(subscription):
        return False
    if (subscription.get("metadata") or {}).get("product") == PRO:
        return True
    for item in (subscription.get("items") or {}).get("data") or []:
        price = item.get("price") or {}
        product = price.get("product")
        product = product if isinstance(product, str) else (product or {}).get("id")
        if _tier_of(price) or product in pro_products:
            return True
    return False


def sync_pro_from_stripe(user_id: str, force: bool = False) -> bool:
    """Link an active Pro subscription under this account's email. True when one was linked."""
    now = time.monotonic()
    if not force and now - _last_sync.get(user_id, -_SYNC_TTL_SECONDS) < _SYNC_TTL_SECONDS:
        return False
    _last_sync[user_id] = now
    # Only an address the account has confirmed may claim a subscription found by email.
    email = _user_email(user_id, confirmed_only=True)
    if not email:
        return False
    try:
        api = _stripe()
        pro_products = None
        for customer in api.Customer.list(email=email, limit=10).data:
            for subscription in api.Subscription.list(customer=customer.id, status="all", limit=20).data:
                subscription = _plain(subscription)
                if subscription.get("status") not in ACTIVE_STATUSES:
                    continue
                if pro_products is None:
                    pro_products = _pro_product_ids()
                if not _is_pro_subscription(subscription, pro_products):
                    continue
                metadata = subscription.get("metadata") or {}
                # A subscription already tied to another account stays there; sharing an email never moves it.
                if metadata.get("user_id") not in (None, "", user_id):
                    continue
                if not _upsert_from_subscription(subscription, user_id):
                    continue  # nothing to link (unknown price); keep looking
                if metadata.get("user_id") != user_id:
                    api.Subscription.modify(subscription["id"], metadata={**metadata, "user_id": user_id})
                logger.info(f"Linked Stripe subscription {subscription['id']} to user {user_id[:8]} by email")
                return True
    except stripe.StripeError:
        logger.warning("Stripe email lookup failed for user %s", user_id[:8], exc_info=True)
    return False


def _user_email(user_id: str, confirmed_only: bool = False) -> Optional[str]:
    """The account's email; with confirmed_only, None unless the address has been confirmed (email_confirmed_at)."""
    try:
        user = get_supabase().auth.admin.get_user_by_id(user_id).user
        if confirmed_only and not getattr(user, "email_confirmed_at", None):
            return None
        return user.email
    except Exception:
        logger.warning("Could not load email for user %s", user_id[:8], exc_info=True)
        return None


def _upsert_from_subscription(subscription: dict, user_id: str) -> bool:
    """Mirror one Stripe subscription onto the user's single entitlement row. False when nothing was written
    (a Cordia Assistant subscription, or a price this code doesn't know)."""
    if _is_assistant_object(subscription):
        logger.info("Subscription %s is a Cordia Assistant add-on; Classroom leaves it alone", subscription.get("id"))
        return False
    items = (subscription.get("items") or {}).get("data") or []
    item = items[0] if items else {}
    is_trial = (subscription.get("metadata") or {}).get("kind") == "trial"
    tier = TRIAL_TIER if is_trial else _subscription_tier(subscription)
    if tier is not None:
        plan = STORED_PLAN[tier]
    else:
        # A price this code doesn't know is never a plan. The one exception keeps a subscription
        # that is already this student's current one on the plan it already has (status and dates
        # still follow Stripe); anything else is logged and not written.
        current = subscription_row(user_id) or {}
        if not (subscription.get("id") and current.get("stripe_subscription_id") == subscription.get("id")
                and current.get("plan") not in (None, "free")):
            logger.error("Subscription %s has no known Classroom price; not granting a plan", subscription.get("id"))
            return False
        logger.warning("Subscription %s has no known Classroom price; keeping its saved plan", subscription.get("id"))
        plan = current["plan"]
    row = {
        "user_id": user_id,
        "source": "stripe",
        "plan": plan,
        "status": subscription.get("status"),
        "stripe_customer_id": subscription.get("customer"),
        "stripe_subscription_id": subscription.get("id"),
        "billing_interval": None if is_trial else "monthly",
        "current_period_start": _iso(subscription.get("current_period_start") or item.get("current_period_start")),
        "current_period_end": _iso(subscription.get("current_period_end") or item.get("current_period_end")),
        "cancel_at_period_end": bool(subscription.get("cancel_at_period_end")) and not is_trial,
    }
    if is_trial:
        row["pro_trial_started_at"] = _iso(subscription.get("trial_start"))
        row["pro_trial_ends_at"] = _iso(subscription.get("trial_end"))
    get_supabase().table("user_subscriptions").upsert(row, on_conflict="user_id").execute()
    return True


def _cancel_replaced_trial(previous: Optional[dict], new_subscription_id: str) -> None:
    """A student who pays during a trial must not keep a second (trial) subscription."""
    old_id = (previous or {}).get("stripe_subscription_id")
    if old_id and old_id != new_subscription_id and (previous or {}).get("status") == "trialing":
        try:
            _stripe().Subscription.cancel(old_id)
        except stripe.StripeError:
            logger.warning("Could not cancel replaced trial %s", old_id, exc_info=True)


def _handle_subscription_event(subscription: dict) -> None:
    user_id = (subscription.get("metadata") or {}).get("user_id")
    if not user_id:
        rows = (
            get_supabase().table("user_subscriptions").select("user_id")
            .eq("stripe_customer_id", subscription.get("customer")).execute()
        )
        if not rows.data:
            logger.warning(f"Stripe subscription {subscription.get('id')} matches no user")
            return
        user_id = rows.data[0]["user_id"]
    current = subscription_row(user_id) or {}
    current_id = current.get("stripe_subscription_id")
    # Events from an old/replaced subscription never overwrite the current one. A late
    # event from a trial the student already replaced by paying is ignored too.
    replaced_trial = (subscription.get("metadata") or {}).get("kind") == "trial"
    if current_id and current_id != subscription.get("id") and (
        subscription.get("status") not in ACTIVE_STATUSES or replaced_trial
    ):
        return
    _upsert_from_subscription(subscription, user_id)


def _handle_subscription_deleted(subscription: dict) -> None:
    result = (
        get_supabase().table("user_subscriptions")
        .update({
            "plan": "free",
            "status": "canceled",
            "stripe_subscription_id": None,
            "billing_interval": None,
            "current_period_start": None,
            "current_period_end": None,
            "cancel_at_period_end": False,
        })
        .eq("stripe_subscription_id", subscription.get("id"))
        .execute()
    )
    if not result.data:
        logger.info(f"Deleted subscription {subscription.get('id')} was not current for any user")


def _activate_checkout(session: dict, user_id: str) -> dict:
    session_user_id = (session.get("metadata") or {}).get("user_id") or session.get("client_reference_id")
    if session_user_id != user_id:
        raise HTTPException(status_code=403, detail="Checkout session does not belong to this account")
    if session.get("status") != "complete":
        raise HTTPException(status_code=409, detail="Checkout is not complete")
    if session.get("payment_status") not in {"paid", "no_payment_required"}:
        raise HTTPException(status_code=409, detail="Payment is still processing")
    subscription_id = session.get("subscription")
    if not subscription_id:
        raise HTTPException(status_code=409, detail="Checkout did not create a subscription")
    if not isinstance(subscription_id, str):
        subscription_id = subscription_id.get("id")
    subscription = _plain(_stripe().Subscription.retrieve(subscription_id))
    if _is_assistant_object(session) or _is_assistant_object(subscription):
        raise HTTPException(status_code=409, detail="This checkout is for Cordia Assistant, not a Classroom plan")
    previous = subscription_row(user_id)
    if _upsert_from_subscription(subscription, user_id):
        _cancel_replaced_trial(previous, subscription_id)
    return entitlement(user_id)


@router.get("/status")
def billing_status(authorization: str = Header(default="")):
    user_id = get_user_id(authorization)
    if plan_for(subscription_row(user_id)) != "pro" and os.getenv("STRIPE_SECRET_KEY"):
        sync_pro_from_stripe(user_id)
    return entitlement(user_id)


@router.post("/create-checkout-session")
def create_checkout_session(body: CheckoutRequest, authorization: str = Header(default="")):
    user_id = get_user_id(authorization)
    row = subscription_row(user_id)
    if plan_for(row) != "pro" and sync_pro_from_stripe(user_id, force=True):
        row = subscription_row(user_id)
    on_trial = bool(row and row.get("status") == "trialing" and row.get("pro_trial_started_at"))
    if plan_for(row) == "pro" and not on_trial:
        # A paid student switches tier on the subscription they have, never with a second one.
        raise HTTPException(status_code=409, detail="You already have a paid plan. Change it from Settings > Subscription.")

    return_path = _safe_path(body.return_path, "/settings?section=subscription")
    sep = "&" if "?" in return_path else "?"
    metadata = {"user_id": user_id, "product": PRO, "tier": body.tier}
    params = {
        "mode": "subscription",
        "line_items": [{"price": _price_id(body.tier), "quantity": 1}],
        "success_url": f"{_frontend()}{return_path}{sep}billing=success&session_id={{CHECKOUT_SESSION_ID}}",
        "cancel_url": f"{_frontend()}{return_path}{sep}billing=cancelled",
        "client_reference_id": user_id,
        "metadata": metadata,
        "subscription_data": {"metadata": metadata},
        "allow_promotion_codes": True,
    }
    customer_id = row.get("stripe_customer_id") if row else None
    if customer_id and _customer_exists(customer_id):
        params["customer"] = customer_id
    return {"url": _stripe().checkout.Session.create(**params).url}


@router.post("/change-plan")
def change_plan(body: ChangePlanRequest, authorization: str = Header(default="")):
    """Move a paid subscription between Classroom Pro and Academic Weapon.

    Upgrading charges the prorated difference now and only takes effect once that payment
    succeeds. Downgrading credits the unused part of the month to the next invoice.
    """
    user_id = get_user_id(authorization)
    row = subscription_row(user_id) or {}
    current = tier_for(row)
    subscription_id = row.get("stripe_subscription_id")
    on_trial = row.get("status") == "trialing" and row.get("pro_trial_started_at")
    if current == "free" or on_trial or not subscription_id:
        raise HTTPException(status_code=409, detail="Choose a plan at checkout first.")
    if current == body.tier:
        return entitlement(user_id)

    api = _stripe()
    subscription = _plain(api.Subscription.retrieve(subscription_id))
    items = (subscription.get("items") or {}).get("data") or []
    if not items:
        raise HTTPException(status_code=409, detail="This subscription can't be changed here. Email support@cordiaai.io.")
    upgrade = TIERS.index(body.tier) > TIERS.index(current)
    try:
        updated = api.Subscription.modify(
            subscription_id,
            items=[{"id": items[0]["id"], "price": _price_id(body.tier)}],
            proration_behavior="always_invoice" if upgrade else "create_prorations",
            # A declined card leaves the student on their current tier instead of half-switched.
            payment_behavior="pending_if_incomplete",
            cancel_at_period_end=False,
            metadata={**(subscription.get("metadata") or {}), "user_id": user_id, "product": PRO, "tier": body.tier},
        )
    except stripe.error.CardError as exc:
        raise HTTPException(status_code=402, detail=exc.user_message or "Your card was declined, so your plan didn't change.")
    except stripe.StripeError as exc:
        logger.error("Plan change failed for user %s: %s", user_id[:8], exc)
        raise HTTPException(status_code=502, detail="Your plan couldn't be changed right now. Please try again in a minute.")
    updated = _plain(updated)
    if updated.get("pending_update"):
        raise HTTPException(status_code=402, detail="The payment for the upgrade didn't go through, so your plan didn't change. Update your card and try again.")
    _upsert_from_subscription(updated, user_id)
    return entitlement(user_id)


@router.post("/start-trial")
def start_trial(authorization: str = Header(default="")):
    """7-day Academic Weapon trial, no card. It cancels itself at the end; it never bills."""
    user_id = get_user_id(authorization)
    row = subscription_row(user_id)
    if plan_for(row) != "pro" and sync_pro_from_stripe(user_id, force=True):
        return entitlement(user_id)
    if plan_for(row) == "pro":
        raise HTTPException(status_code=409, detail="Pro is already active on this account. Refresh the page.")
    if row and row.get("pro_trial_started_at"):
        raise HTTPException(status_code=409, detail="Your free trial has already been used")

    try:
        customer_id = _ensure_customer(user_id, _user_email(user_id))
        subscription = _stripe().Subscription.create(
            customer=customer_id,
            items=[{"price": _price_id(TRIAL_TIER)}],
            trial_period_days=TRIAL_DAYS,
            cancel_at_period_end=True,
            trial_settings={"end_behavior": {"missing_payment_method": "cancel"}},
            metadata={"user_id": user_id, "product": PRO, "kind": "trial", "tier": TRIAL_TIER},
        )
    except stripe.StripeError as e:
        logger.error(f"Trial could not start for user {user_id[:8]}: {e}")
        raise HTTPException(status_code=502, detail="The trial could not start right now. Please try again in a minute.")
    _upsert_from_subscription(_plain(subscription), user_id)
    return entitlement(user_id)


@router.post("/trial-prompt-seen")
def trial_prompt_seen(authorization: str = Header(default="")):
    user_id = get_user_id(authorization)
    get_supabase().table("user_subscriptions").update(
        {"trial_end_prompted_at": datetime.now(timezone.utc).isoformat()}
    ).eq("user_id", user_id).execute()
    return {"ok": True}


@router.post("/create-portal-session")
def create_portal_session(authorization: str = Header(default="")):
    user_id = get_user_id(authorization)
    customer_id = _customer_id(user_id)
    if not customer_id:
        raise HTTPException(status_code=404, detail="No billing account found")
    session = _stripe().billing_portal.Session.create(
        customer=customer_id,
        return_url=f"{_frontend()}/settings?section=subscription",
    )
    return {"url": session.url}


@router.post("/confirm-checkout")
def confirm_checkout(body: ConfirmCheckoutRequest, authorization: str = Header(default="")):
    user_id = get_user_id(authorization)
    if not body.session_id.startswith("cs_"):
        raise HTTPException(status_code=400, detail="Invalid Checkout session")
    return _activate_checkout(_plain(_stripe().checkout.Session.retrieve(body.session_id)), user_id)


def process_stripe_event(event) -> None:
    event_type = event["type"]
    data = _plain(event["data"]["object"])
    if _is_assistant_object(data) and event_type != "customer.subscription.deleted":
        # Cordia Assistant's add-on: its own webhook handles it. Acknowledged (200) with no writes. A deletion
        # still runs: it only frees a row whose stripe_subscription_id is that subscription, which no correct
        # row ever is, so it can only undo a plan an Assistant purchase should never have granted.
        logger.info("Stripe %s %s is a Cordia Assistant event; skipped", event_type, data.get("id"))
        return
    if event_type in {"checkout.session.completed", "checkout.session.async_payment_succeeded"}:
        if data.get("mode") != "subscription":
            return
        user_id = (data.get("metadata") or {}).get("user_id") or data.get("client_reference_id")
        subscription_id = data.get("subscription")
        if not subscription_id or not user_id:
            raise ValueError("Checkout event is missing subscription metadata")
        if not isinstance(subscription_id, str):
            subscription_id = subscription_id.get("id")
        subscription = _plain(_stripe().Subscription.retrieve(subscription_id))
        if _is_assistant_object(subscription):
            logger.info("Checkout %s bought a Cordia Assistant add-on; skipped", data.get("id"))
            return
        previous = subscription_row(user_id)
        if _upsert_from_subscription(subscription, user_id):
            _cancel_replaced_trial(previous, subscription_id)
    elif event_type in {"customer.subscription.created", "customer.subscription.updated"}:
        _handle_subscription_event(data)
    elif event_type == "customer.subscription.deleted":
        _handle_subscription_deleted(data)


@router.post("/webhook")
async def stripe_webhook(request: Request):
    secret = os.getenv("STRIPE_WEBHOOK_SECRET")
    signature = request.headers.get("stripe-signature", "")
    if not secret:
        raise HTTPException(status_code=503, detail="Billing webhook not configured")
    if not signature:
        raise HTTPException(status_code=400, detail="Missing Stripe signature")
    try:
        event = _stripe().Webhook.construct_event(await request.body(), signature, secret)
    except (ValueError, stripe.SignatureVerificationError) as exc:
        raise HTTPException(status_code=400, detail="Invalid Stripe signature") from exc
    # Stripe and database calls block; a worker thread keeps them off the event loop.
    await run_in_threadpool(process_stripe_event, event)
    return JSONResponse(content={"received": True})
