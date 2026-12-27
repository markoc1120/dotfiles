import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from cli import execute
import drafting
from journal import Invalid, Journal, SyncError, encode, markdown
from types import SimpleNamespace


DATE = "2026-12-27"


class CompassTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.a = self.journal("a")

    def journal(self, name):
        journal = Journal()
        journal.path = self.root / name
        return journal

    def call(self, journal, group, action=None, **args):
        defaults = {"date": DATE, "version": journal.read(DATE)["version"], "action": action, "group": group}
        return execute(journal, SimpleNamespace(**(defaults | args)))

    def add(self, journal, title="Read a chapter", **fields):
        return self.call(journal, "goal", "add", input=json.dumps({"title": title, "outcome": "Record three ideas", **fields}))

    def edit(self, journal, **fields):
        return self.call(journal, "goal", "update", id=journal.read(DATE)["tasks"][0]["id"], input=json.dumps(fields))

    def push(self, journal):
        return journal.with_push(journal.status())

    def private_origin(self):
        origin = self.root / "origin.git"
        subprocess.run(["git", "init", "-q", "--bare", "--initial-branch=main", origin], check=True)
        return origin

    def test_journal_review_and_quiet_context(self):
        self.a.init(timezone="UTC")
        empty = self.a.read(DATE)
        self.assertEqual(self.a.read(DATE), empty)
        self.assertFalse((self.a.path / "days").exists())
        added = self.add(self.a, resource=str(self.root), tag="learning")
        ident = added["tasks"][0]["id"]
        self.assertNotEqual(added["version"], empty["version"])
        with self.assertRaisesRegex(Invalid, "Day changed"):
            self.call(self.a, "goal", "update", id=ident, version=empty["version"], input='{"done":true}')
        done = self.edit(self.a, done=True)
        self.assertEqual(len(done["completion_events"]), 1)
        descriptor = self.call(self.a, "goal", "space", id=ident)
        self.assertTrue(descriptor["name"].endswith(" · " + ident))
        self.assertEqual(descriptor["folder"], str(self.root))
        self.assertIn("Wait for my question", descriptor["task"])
        with self.assertRaises(Invalid):
            self.call(self.a, "review", "accept", input="[]")
        review = [{"id": ident, "result": "partial", "reflection": "Captured one idea", "next_step": "Capture two more"}]
        reviewed = self.call(self.a, "review", "accept", input=json.dumps(review))
        self.assertTrue(reviewed["reviewed_at"])
        with self.assertRaisesRegex(Invalid, "Reopen"):
            self.edit(self.a, done=False)
        self.assertIn(b"Captured one idea", (self.a.path / self.a.names(DATE)[1]).read_bytes())
        reopened = self.call(self.a, "review", "reopen")
        self.assertIsNone(reopened["reviewed_at"])
        self.assertEqual(reopened["tasks"][0]["review"]["reflection"], "Captured one idea")
        self.assertFalse(self.edit(self.a, done=False)["tasks"][0]["done"])
        self.assertEqual(self.a.read(DATE)["completion_events"], [])
        self.assertTrue(self.call(self.a, "goal", "update", id=ident, version=None, input='{"done":true}')["tasks"][0]["done"])
        self.assertEqual(self.call(self.a, "goal", "remove", id=ident)["tasks"], [])

    def test_provider_output_never_changes_journal(self):
        self.a.init(timezone="UTC")
        day = self.add(self.a)
        head = self.a.git("rev-parse", "HEAD").stdout
        task = day["tasks"][0]
        blank = dict.fromkeys(("title", "outcome", "resource", "tag"), "")
        output = {"draft": {"title": "Read ten pages", "outcome": "One note", "resource": "", "tag": "reading"},
                  "assessment": {"status": "ready", "issues": []}}
        with patch.object(drafting, "ask", return_value=output):
            self.assertEqual(drafting.draft(self.a, day, "read ten pages", blank), output)
        with patch("subprocess.run", side_effect=subprocess.TimeoutExpired(["omp", "secret prompt"], 100)), patch.object(Journal, "setting", return_value=""):
            with self.assertRaisesRegex(RuntimeError, "^omp timed out after 100 seconds$"):
                drafting.draft(self.a, day, "read ten pages", blank)
        review = {"reviews": [{"id": task["id"], "result": "partial", "reflection": "One idea", "next_step": "Two more"}]}
        with patch.object(drafting, "ask", return_value=review):
            self.assertEqual(drafting.review(self.a, day, "captured one idea"), review)
        with patch.object(drafting, "ask", return_value={"reviews": [review["reviews"][0] | {"id": "invented"}]}):
            with self.assertRaises(Invalid):
                drafting.review(self.a, day, "captured one idea")
        self.assertEqual(self.a.git("rev-parse", "HEAD").stdout, head)
        self.assertEqual(self.a.read(DATE), day)

    def test_month_uses_local_completion_dates_and_hours(self):
        self.a.init(timezone="America/New_York")
        self.add(self.a)
        day = self.a.read(DATE)
        day["completion_events"] = ["2026-12-01T04:59:00Z", "2026-12-01T05:00:00Z", "2027-01-01T04:59:00Z", "2027-01-01T05:00:00Z"]
        self.a.write(day, "fixture")
        month = self.a.month("2026-12")
        self.assertEqual(len(month["days"]), 31)
        self.assertEqual(month["days"][0], {"date": "2026-12-01", "count": 1})
        self.assertEqual(month["days"][-1], {"date": "2026-12-31", "count": 1})
        self.assertEqual(month["days"][1]["count"], 0)
        self.assertEqual((month["hours"][0], month["hours"][23], month["completed"]), (1, 1, 2))
        self.assertEqual(len(self.a.month("2028-02")["days"]), 29)

    def test_failed_commit_rolls_back_both_files_not_other_index_entries(self):
        self.a.init(timezone="UTC")
        added = self.add(self.a)
        (self.a.path / "unrelated").write_text("leave staged")
        self.a.git("add", "unrelated")
        original = self.a.git

        def fail_commit(*args, **kwargs):
            if "commit" in args:
                raise RuntimeError("Injected commit failure")
            return original(*args, **kwargs)

        with patch.object(self.a, "git", side_effect=fail_commit), self.assertRaisesRegex(RuntimeError, "Injected"):
            self.edit(self.a, title="Do not persist")
        self.assertEqual(self.a.read(DATE), added)
        self.assertEqual((self.a.path / self.a.names(DATE)[1]).read_bytes(), markdown(added))
        self.assertEqual(self.a.git("diff", "--cached", "--name-only").stdout, b"unrelated\n")

    def test_initial_push_failure_keeps_local_journal(self):
        origin = self.private_origin()
        with patch.object(Journal, "private_url", return_value=str(origin)), patch.object(Journal, "push", side_effect=SyncError("offline")):
            status = self.a.init("owner/private", "UTC")
            self.assertTrue(status["sync_pending"])
            self.add(self.a)
            self.assertTrue(self.push(self.a)["sync_pending"])
        with patch.object(Journal, "private_url", return_value=str(origin)):
            self.assertNotIn("notice", self.a.sync())
            self.assertEqual(self.journal("clone").init("owner/private", "UTC")["remote"], "owner/private")

    def test_two_conflicts_and_unrelated_index_protection(self):
        origin = self.private_origin()
        with patch.object(Journal, "private_url", return_value=str(origin)):
            self.a.init("owner/private", "UTC")
            self.add(self.a)
            self.assertNotIn("notice", self.push(self.a))
            b = self.journal("b")
            b.init("owner/private", "UTC")
            a_one = self.edit(self.a, title="A-one")
            self.edit(self.a, title="A-two")
            self.push(self.a)
            self.edit(b, title="B-one")
            self.edit(b, title="B-two")
            self.assertTrue(self.push(b)["sync_pending"])
            with self.assertRaises(SyncError):
                b.sync()
            self.assertEqual(b.read(DATE)["tasks"][0]["title"], "B-two")
            with self.assertRaises(SyncError):
                self.edit(b, title="Blocked")
            record = b.path / b.names(DATE)[0]
            record.write_bytes(encode(a_one))
            (b.path / "unrelated").write_text("nothing to do with sync")
            b.git("add", "unrelated")
            with self.assertRaisesRegex(SyncError, "index contains"):
                b.sync("continue")
            b.git("reset", "HEAD", "--", "unrelated")
            (b.path / "unrelated").unlink()
            with self.assertRaises(SyncError):
                b.sync("continue")
            self.assertTrue(b.rebasing())
            b.git("checkout", "--theirs", "--", b.names(DATE)[0])
            b.sync("continue")
            self.a.sync()
            self.assertEqual(self.a.read(DATE)["tasks"][0]["title"], "B-two")

    def test_public_repo_is_rejected_before_clone(self):
        result = SimpleNamespace(returncode=0, stdout=b'{"isPrivate":false,"visibility":"PUBLIC","nameWithOwner":"owner/public"}')
        with patch("journal.process", return_value=result):
            with self.assertRaisesRegex(SyncError, "private"):
                self.a.init("owner/public")
        self.assertFalse(self.a.path.exists())


if __name__ == "__main__":
    unittest.main()
