"""Cordia Assistant sells its add-on on the same Stripe account as Classroom. Classroom's webhook must never turn
an Assistant purchase into a Classroom plan, and a price it doesn't know must never grant a plan."""
import os
import sys
import unittest
from unittest.mock import MagicMock, patch

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(__file__)), "backend"))

from fastapi import HTTPException
from routers import billing

PRICES = {"STRIPE_PRO_PRICE_ID": "price_pro", "STRIPE_WEAPON_PRICE_ID": "price_aw"}
ASSISTANT_PRICE = {"id": "price_asst", "lookup_key": "assistant_monthly"}


def sub(sub_id="sub_x", price=None, metadata=None, status="active"):
    return {"id": sub_id, "object": "subscription", "status": status, "customer": "cus_1",
            "metadata": metadata or {}, "items": {"data": [{"price": price or {"id": "price_unknown"}}]}}


def event(kind, obj):
    return {"type": kind, "data": {"object": obj}}


class AssistantGuardTests(unittest.TestCase):
    def setUp(self):
        self.db = MagicMock()
        self.stripe = MagicMock()
        self.current = None
        for p in (patch.object(billing, "get_supabase", return_value=self.db),
                  patch.object(billing, "_stripe", return_value=self.stripe),
                  patch.object(billing, "subscription_row", side_effect=lambda _u: self.current),
                  patch.dict(os.environ, PRICES)):
            p.start()
            self.addCleanup(p.stop)

    def writes(self):
        table = self.db.table.return_value
        return table.upsert.call_args_list + table.update.call_args_list + table.insert.call_args_list + table.delete.call_args_list

    def assert_no_writes(self):
        self.assertEqual(self.writes(), [])
        self.stripe.Subscription.cancel.assert_not_called()
        self.stripe.Subscription.modify.assert_not_called()

    # Assistant metadata -------------------------------------------------------------------------------------------
    def test_checkout_with_assistant_metadata_is_skipped(self):
        session = {"id": "cs_1", "mode": "subscription", "subscription": "sub_a",
                   "metadata": {"app": "cordia_assistant", "user_id": "u1"}}
        billing.process_stripe_event(event("checkout.session.completed", session))
        self.stripe.Subscription.retrieve.assert_not_called()
        self.assert_no_writes()

    def test_checkout_whose_subscription_is_the_assistant_is_skipped(self):
        # The session itself carries no marker; the subscription it made does (lookup key).
        self.stripe.Subscription.retrieve.return_value = sub("sub_a", price=ASSISTANT_PRICE, metadata={"user_id": "u1"})
        session = {"id": "cs_2", "mode": "subscription", "subscription": "sub_a", "metadata": {"user_id": "u1"}}
        billing.process_stripe_event(event("checkout.session.completed", session))
        self.assert_no_writes()

    def test_subscription_events_with_assistant_metadata_are_skipped(self):
        for kind in ("customer.subscription.created", "customer.subscription.updated"):
            billing.process_stripe_event(event(kind, sub("sub_a", metadata={"app": "cordia_assistant", "user_id": "u1"})))
        self.assert_no_writes()

    # Assistant lookup key -----------------------------------------------------------------------------------------
    def test_subscription_events_on_the_assistant_price_are_skipped(self):
        for kind in ("customer.subscription.created", "customer.subscription.updated"):
            billing.process_stripe_event(event(kind, sub("sub_a", price=ASSISTANT_PRICE, metadata={"user_id": "u1"})))
        self.assert_no_writes()

    def test_invoice_events_for_the_assistant_are_skipped(self):
        by_metadata = {"id": "in_1", "object": "invoice", "subscription": "sub_a",
                       "parent": {"subscription_details": {"metadata": {"app": "cordia_assistant"}}}, "lines": {"data": []}}
        by_price = {"id": "in_2", "object": "invoice", "subscription": "sub_a", "lines": {"data": [{"price": ASSISTANT_PRICE}]}}
        old_style = {"id": "in_3", "object": "invoice", "subscription_details": {"metadata": {"app": "cordia_assistant"}}}
        by_price_details = {"id": "in_4", "object": "invoice", "lines": {"data": [
            {"pricing": {"price_details": {"price": {"id": "price_asst", "lookup_key": "assistant_monthly"}}}}]}}
        for invoice in (by_metadata, by_price, old_style, by_price_details):
            self.assertTrue(billing._is_assistant_object(invoice))
            for kind in ("invoice.paid", "invoice.payment_failed"):
                billing.process_stripe_event(event(kind, invoice))
        self.assert_no_writes()

    def test_a_classroom_invoice_is_not_mistaken_for_the_assistant(self):
        invoice = {"id": "in_5", "object": "invoice", "subscription_details": {"metadata": {"user_id": "u1", "tier": "weapon"}},
                   "lines": {"data": [{"price": {"lookup_key": "classroom_aw_monthly"}},
                                      {"pricing": {"price_details": {"price": "price_aw"}}}]}}
        self.assertFalse(billing._is_assistant_object(invoice))

    def test_deleting_an_assistant_subscription_only_touches_a_row_it_wrongly_granted(self):
        # No correct row holds an Assistant subscription id; the delete only matches by that id, so it can only
        # free a plan an Assistant purchase should never have granted (from before this guard).
        billing.process_stripe_event(event("customer.subscription.deleted", sub("sub_a", price=ASSISTANT_PRICE)))
        update = self.db.table.return_value.update
        self.assertEqual(update.call_args.args[0]["plan"], "free")
        update.return_value.eq.assert_called_once_with("stripe_subscription_id", "sub_a")
        self.db.table.return_value.upsert.assert_not_called()

    def test_a_refused_checkout_keeps_the_trial(self):
        # The trial is cancelled only when the new subscription was actually saved.
        self.current = {"plan": "academic_weapon", "status": "trialing", "stripe_subscription_id": "sub_trial"}
        self.stripe.Subscription.retrieve.return_value = sub("sub_new", metadata={"user_id": "u1"})  # unknown price
        session = {"id": "cs_4", "mode": "subscription", "subscription": "sub_new", "metadata": {"user_id": "u1"}}
        billing.process_stripe_event(event("checkout.session.completed", session))
        self.assert_no_writes()

    def test_email_sync_keeps_looking_past_an_unknown_price(self):
        customer = MagicMock(id="cus_1")
        self.stripe.Customer.list.return_value.data = [customer]
        unknown = sub("sub_odd", metadata={"product": "classroom_plus"})
        good = sub("sub_ok", price={"lookup_key": "classroom_pro_499_monthly"})
        self.stripe.Subscription.list.return_value.data = [unknown, good]
        with patch.object(billing, "_user_email", return_value="a@b.c"), patch.object(billing, "_pro_product_ids", return_value=set()):
            self.assertTrue(billing.sync_pro_from_stripe("u1", force=True))
        saved = self.db.table.return_value.upsert.call_args.args[0]
        self.assertEqual((saved["stripe_subscription_id"], saved["plan"]), ("sub_ok", "classroom_pro"))
        self.stripe.Subscription.modify.assert_called_once()
        self.assertEqual(self.stripe.Subscription.modify.call_args.args[0], "sub_ok")

    def test_upsert_itself_refuses_an_assistant_subscription(self):
        # Every path (confirm-checkout, email sync) ends here, so it is guarded too.
        billing._upsert_from_subscription(sub("sub_a", price=ASSISTANT_PRICE), "u1")
        billing._upsert_from_subscription(sub("sub_b", metadata={"app": "cordia_assistant", "kind": "trial"}), "u1")
        self.assert_no_writes()

    def test_confirm_checkout_refuses_an_assistant_session(self):
        session = {"id": "cs_3", "status": "complete", "payment_status": "paid", "subscription": "sub_a",
                   "metadata": {"user_id": "u1", "app": "cordia_assistant"}}
        self.stripe.Subscription.retrieve.return_value = sub("sub_a", price=ASSISTANT_PRICE)
        with self.assertRaises(HTTPException) as caught:
            billing._activate_checkout(session, "u1")
        self.assertEqual(caught.exception.status_code, 409)
        self.assert_no_writes()

    def test_email_sync_never_links_an_assistant_subscription(self):
        self.assertFalse(billing._is_pro_subscription(sub("sub_a", price=ASSISTANT_PRICE, metadata={"product": "classroom_plus"}), set()))
        self.assertFalse(billing._is_pro_subscription(sub("sub_b", metadata={"app": "cordia_assistant"}), {"prod_x"}))

    # Unknown prices -----------------------------------------------------------------------------------------------
    def test_an_unknown_price_grants_nothing(self):
        billing.process_stripe_event(event("customer.subscription.created", sub("sub_new", metadata={"user_id": "u1"})))
        billing.process_stripe_event(event("customer.subscription.updated", sub("sub_new", metadata={"user_id": "u1"})))
        self.assert_no_writes()

    def test_an_unknown_price_on_the_current_subscription_keeps_its_saved_plan(self):
        self.current = {"plan": "classroom_pro", "status": "active", "stripe_subscription_id": "sub_cur"}
        billing.process_stripe_event(event("customer.subscription.updated",
                                           sub("sub_cur", metadata={"user_id": "u1"}, status="past_due")))
        saved = self.db.table.return_value.upsert.call_args.args[0]
        self.assertEqual((saved["plan"], saved["status"]), ("classroom_pro", "past_due"))

    def test_an_unknown_price_never_upgrades_a_free_row(self):
        self.current = {"plan": "free", "status": "canceled", "stripe_subscription_id": "sub_cur"}
        billing._upsert_from_subscription(sub("sub_cur"), "u1")
        self.assert_no_writes()

    # Classroom prices are unchanged --------------------------------------------------------------------------------
    def _saved_plan(self, subscription):
        self.db.reset_mock()
        billing.process_stripe_event(event("customer.subscription.updated", subscription))
        return self.db.table.return_value.upsert.call_args.args[0]["plan"]

    def test_known_classroom_prices_still_map(self):
        cases = {
            "classroom_pro": [sub(price={"id": "price_pro"}, metadata={"user_id": "u1"}),
                              sub(price={"lookup_key": "classroom_pro_499_monthly"}, metadata={"user_id": "u1"}),
                              sub(metadata={"user_id": "u1", "tier": "pro"})],
            "academic_weapon": [sub(price={"id": "price_aw"}, metadata={"user_id": "u1"}),
                                sub(price={"lookup_key": "classroom_aw_monthly"}, metadata={"user_id": "u1"}),
                                sub(price={"lookup_key": "classroom_pro_monthly"}, metadata={"user_id": "u1"}),
                                sub(price={"lookup_key": "classroom_pro_semester"}, metadata={"user_id": "u1"}),
                                sub(metadata={"user_id": "u1", "tier": "weapon"}),
                                sub(status="trialing", metadata={"user_id": "u1", "kind": "trial", "tier": "weapon"})],
        }
        for plan, subscriptions in cases.items():
            for subscription in subscriptions:
                self.assertEqual(self._saved_plan(subscription), plan, subscription)

    def test_deleting_a_classroom_subscription_still_frees_the_row(self):
        billing.process_stripe_event(event("customer.subscription.deleted", sub("sub_1", price={"id": "price_aw"})))
        update = self.db.table.return_value.update
        self.assertEqual(update.call_args.args[0]["plan"], "free")
        update.return_value.eq.assert_called_with("stripe_subscription_id", "sub_1")

    def test_the_webhook_answers_200_for_an_assistant_event(self):
        from fastapi.testclient import TestClient
        from fastapi import FastAPI
        app = FastAPI()
        app.include_router(billing.router)
        self.stripe.Webhook.construct_event.return_value = event(
            "customer.subscription.created", sub("sub_a", price=ASSISTANT_PRICE, metadata={"user_id": "u1"}))
        with patch.dict(os.environ, {"STRIPE_WEBHOOK_SECRET": "whsec_test"}):
            response = TestClient(app).post("/billing/webhook", content=b"{}", headers={"stripe-signature": "t=1,v1=x"})
        self.assertEqual(response.status_code, 200)
        self.assert_no_writes()


if __name__ == "__main__":
    unittest.main()
