"""Self-serve account deletion: confirmation, plan cancel first, data and login removed."""
import pathlib
import sys
import unittest
from unittest.mock import MagicMock, patch

from fastapi import HTTPException

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "backend"))

from routers import auth, billing  # noqa: E402
from services import composio  # noqa: E402


class DeleteAccountTests(unittest.TestCase):
    def setUp(self):
        self.db = MagicMock()
        self.buckets = {name: MagicMock() for name in ("lecture-audio", "visuals", "card-images", "wallpapers", "avatars", "feedback-attachments")}
        self.db.storage.from_.side_effect = lambda name: self.buckets[name]
        self.buckets["lecture-audio"].list.side_effect = lambda path: [{"name": "rec-1", "id": None}] if path == "u1" else [{"name": "00000.webm", "id": "x"}]
        photos = [[{"name": "a.jpg", "id": "1"}, {"name": "b.png", "id": "2"}], []]
        self.buckets["card-images"].list.side_effect = lambda path, options=None: photos.pop(0) if photos else []
        walls = [[{"name": "w.webp", "id": "3"}], []]
        self.buckets["wallpapers"].list.side_effect = lambda path, options=None: walls.pop(0) if walls else []
        faces = [[{"name": "f.webp", "id": "4"}], []]
        self.buckets["avatars"].list.side_effect = lambda path, options=None: faces.pop(0) if faces else []
        shots = [[{"name": "s.png", "id": "4"}], []]
        self.buckets["feedback-attachments"].list.side_effect = lambda path, options=None: shots.pop(0) if shots else []

    def run_delete(self, confirm="DELETE"):
        with patch.object(auth, "get_user_id", return_value="u1"), patch.object(auth, "get_supabase", return_value=self.db), \
                patch.object(billing, "cancel_subscription_for_deletion") as cancel, \
                patch.object(billing, "delete_customer_for_deletion") as customer, \
                patch.object(composio, "disconnect_all", return_value=2) as apps:
            self.customer, self.apps = customer, apps
            result = auth.delete_account(auth.DeleteAccountRequest(confirm=confirm), "Bearer t")
        return result, cancel

    def test_requires_typed_confirmation(self):
        with self.assertRaises(HTTPException) as caught:
            self.run_delete("yes")
        self.assertEqual(caught.exception.status_code, 400)
        self.db.auth.admin.delete_user.assert_not_called()

    def test_cancels_plan_removes_data_audio_and_login(self):
        result, cancel = self.run_delete()
        self.assertEqual(result, {"deleted": True})
        cancel.assert_called_once_with("u1")
        tables = [call.args[0] for call in self.db.table.call_args_list]
        for table in ("study_guides", "smart_notes", "folders", "quiz_attempts", "study_sessions", "user_streaks", "user_profiles", "feedback"):
            self.assertIn(table, tables)
        self.buckets["lecture-audio"].remove.assert_called_once_with(["u1/rec-1/00000.webm"])
        self.buckets["card-images"].remove.assert_called_once_with(["u1/a.jpg", "u1/b.png"])
        self.buckets["wallpapers"].remove.assert_called_once_with(["u1/w.webp"])
        self.buckets["avatars"].remove.assert_called_once_with(["u1/f.webp"])
        self.buckets["feedback-attachments"].remove.assert_called_once_with(["u1/s.png"])
        self.customer.assert_called_once_with("u1")
        self.apps.assert_called_once_with("u1")
        self.db.auth.admin.delete_user.assert_called_once_with("u1")

    def test_a_composio_outage_does_not_stop_the_deletion(self):
        with patch.object(auth, "get_user_id", return_value="u1"), patch.object(auth, "get_supabase", return_value=self.db), \
                patch.object(billing, "cancel_subscription_for_deletion"), patch.object(billing, "delete_customer_for_deletion"), \
                patch.object(composio, "disconnect_all", side_effect=HTTPException(status_code=502, detail="down")):
            self.assertEqual(auth.delete_account(auth.DeleteAccountRequest(confirm="DELETE"), "Bearer t"), {"deleted": True})
        self.db.auth.admin.delete_user.assert_called_once_with("u1")

    def test_a_failed_customer_delete_stops_the_deletion(self):
        fake_stripe = MagicMock()
        fake_stripe.Customer.delete.side_effect = billing.stripe.error.APIConnectionError("down")
        with patch.object(billing, "subscription_row", return_value={"stripe_customer_id": "cus_1"}), patch.object(billing, "_stripe", return_value=fake_stripe):
            with self.assertRaises(HTTPException) as caught:
                billing.delete_customer_for_deletion("u1")
        self.assertEqual(caught.exception.status_code, 502)

    def test_a_customer_already_gone_at_stripe_is_fine_but_other_rejections_are_not(self):
        gone = billing.stripe.error.InvalidRequestError("No such customer", "id")
        gone.code = "resource_missing"
        fake_stripe = MagicMock()
        fake_stripe.Customer.delete.side_effect = gone
        with patch.object(billing, "subscription_row", return_value={"stripe_customer_id": "cus_1"}), patch.object(billing, "_stripe", return_value=fake_stripe):
            billing.delete_customer_for_deletion("u1")
            other = billing.stripe.error.InvalidRequestError("bad request", "id")
            fake_stripe.Customer.delete.side_effect = other
            with self.assertRaises(billing.stripe.error.InvalidRequestError):
                billing.delete_customer_for_deletion("u1")

    def test_the_stripe_customer_is_deleted_last_so_a_failed_step_keeps_it(self):
        db = MagicMock()
        db.table.return_value.delete.return_value.eq.return_value.execute.side_effect = RuntimeError("db down")
        with patch.object(auth, "get_supabase", return_value=db), patch.object(billing, "cancel_subscription_for_deletion"), \
                patch.object(billing, "delete_customer_for_deletion") as customer, patch.object(composio, "disconnect_all", return_value=0):
            with self.assertRaises(RuntimeError):
                auth._erase_account("u1")
        customer.assert_not_called()

    def test_the_stripe_customer_is_deleted(self):
        fake_stripe = MagicMock()
        with patch.object(billing, "subscription_row", return_value={"stripe_customer_id": "cus_1"}), patch.object(billing, "_stripe", return_value=fake_stripe):
            billing.delete_customer_for_deletion("u1")
        fake_stripe.Customer.delete.assert_called_once_with("cus_1")

    def test_failed_plan_cancel_stops_the_deletion(self):
        db = MagicMock()
        db.table.return_value.select.return_value.eq.return_value.limit.return_value.execute.return_value.data = [{"stripe_subscription_id": "sub_1", "status": "active"}]
        fake_stripe = MagicMock()
        fake_stripe.Subscription.cancel.side_effect = billing.stripe.error.APIConnectionError("down")
        with patch.object(billing, "get_supabase", return_value=db), patch.object(billing, "_stripe", return_value=fake_stripe):
            with self.assertRaises(HTTPException) as caught:
                billing.cancel_subscription_for_deletion("u1")
        self.assertEqual(caught.exception.status_code, 502)


if __name__ == "__main__":
    unittest.main()
