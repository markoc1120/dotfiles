import argparse
import json
from pathlib import Path
import os
import sys
import uuid
from zoneinfo import ZoneInfo

import drafting
from journal import EMPTY_REVIEW, Journal, SyncError, atomically, date_key, now, require, task_fields, validate_text


def payload(raw):
    if raw == "-":
        raw = sys.stdin.read()
    return json.loads(raw)


def task_by_id(day, ident):
    task = next((task for task in day["tasks"] if task["id"] == ident), None)
    require(task is not None, "Unknown task ID")
    return task


def check_version(day, args):
    # Updates may omit it: setting a task done is safe on any version.
    require(args.version is None or day["version"] == args.version, "Day changed; reload and try again")


def editable(day):
    require(not day["reviewed_at"], "Reopen the review before changing tasks")


def space(journal, task):
    folder = Path(task["resource"]).expanduser()
    require(task["resource"] and folder.is_dir(), "Set a resource folder that exists on this machine")
    context = journal.path.parent / f".{journal.path.name}-contexts" / f'{task["id"]}.md'
    atomically(context, f'# {task["title"]}\n\nOutcome: {task["outcome"]}\nTag: {task["tag"]}\n\nResource: {folder}\n'.encode())
    return {"name": f'Compass: {task["title"][:70]} · {task["id"]}', "folder": str(folder), "argv": ["omp"],
            "task": f"Read only the context file at {context}. Do not summarize or inspect anything else. Wait for my question."}


def execute(journal, args):
    group, action = args.group, getattr(args, "action", None)
    if group == "status":
        return journal.status()
    if group == "init":
        return journal.init(args.github, args.timezone)
    journal.ensure()
    if group == "sync":
        return journal.sync("continue" if args.resume else "abort" if args.abort else None)
    if group == "config":
        values = {"timezone": journal.zone().key, "model.draft": journal.setting("modeldraft"), "model.review": journal.setting("modelreview")}
        if action == "show":
            return values
        if args.key == "timezone":
            ZoneInfo(args.value)
        journal.set_setting(args.key.replace(".", ""), args.value)
        return {args.key: args.value}
    if group == "month":
        return journal.month(args.month or journal.today()[:7])
    date = date_key(args.date) if args.date else journal.today()
    day = journal.read(date)
    if group == "day":
        return day
    if group == "goal":
        if action == "space":
            return space(journal, task_by_id(day, args.id))
        journal.ensure_writable()
        check_version(day, args)
        editable(day)
        if action == "add":
            fields = {"resource": "", "tag": "", **task_fields(payload(args.input))}
            require(fields.get("title") and fields.get("outcome"), "Title and outcome are required")
            day["tasks"].append({**fields, "id": str(uuid.uuid4()), "added_at": now(), "done": False,
                                 "completed_at": None, "review": dict(EMPTY_REVIEW)})
        elif action == "update":
            task = task_by_id(day, args.id)
            changes = payload(args.input)
            require(isinstance(changes, dict) and changes, "Specify fields to change")
            if "done" in changes:
                done = changes.pop("done")
                require(type(done) is bool, "done must be true or false")
                if done != task["done"]:
                    if not done:
                        day["completion_events"] = [event for event in day["completion_events"] if event != task["completed_at"]]
                    task["done"] = done
                    task["completed_at"] = now() if done else None
                    if done:
                        day["completion_events"].append(task["completed_at"])
            task.update(task_fields(changes))
        elif action == "remove":
            day["tasks"].remove(task_by_id(day, args.id))
        return journal.write(day, f"task {action}")
    if group == "review":
        check_version(day, args)
        journal.ensure_writable()
        if action == "accept":
            editable(day)
            require(day["tasks"], "No tasks to review")
            reviews = drafting.reviews(payload(args.input), day, complete=True)
            for task in day["tasks"]:
                task["review"] = reviews[task["id"]]
            day["reviewed_at"] = now()
        else:
            require(day["reviewed_at"], "This review has not been accepted")
            day["reviewed_at"] = None
        return journal.write(day, f"review {action}")
    raise AssertionError(group)


def arguments():
    parser = argparse.ArgumentParser(prog="herdr-compass")
    groups = parser.add_subparsers(dest="group", required=True)
    init = groups.add_parser("init")
    init.add_argument("--github", metavar="OWNER/REPO")
    init.add_argument("--timezone", metavar="IANA_ZONE")
    groups.add_parser("status")
    groups.add_parser("push")
    sync = groups.add_parser("sync")
    recovery = sync.add_mutually_exclusive_group()
    recovery.add_argument("--continue", dest="resume", action="store_true")
    recovery.add_argument("--abort", action="store_true")
    actions = {
        "day": ["show"], "month": ["show"], "goal": ["add", "update", "remove", "space"],
        "draft": ["ask"], "review": ["ask", "accept", "reopen"], "config": ["show", "set"],
    }
    for group, names in actions.items():
        sub = groups.add_parser(group).add_subparsers(dest="action", required=True)
        for action in names:
            command = sub.add_parser(action)
            if group == "month":
                command.add_argument("--month")
            elif group != "config":
                command.add_argument("--date")
            if group == "goal" and action in ("update", "remove", "space"):
                command.add_argument("id")
            if group == "review" or (group == "goal" and action in ("add", "update", "remove")):
                command.add_argument("--version", required=action != "update")
            if action == "ask":
                command.add_argument("--text", required=True)
            if group == "draft" or action in ("add", "update", "accept"):
                command.add_argument("--input", required=True, help="JSON, or - for stdin")
            if group == "config" and action == "set":
                command.add_argument("key", choices=("timezone", "model.draft", "model.review"))
                command.add_argument("value")
    return parser.parse_args()


def main():
    os.umask(0o077)
    args = arguments()
    journal = Journal()
    try:
        if args.group == "draft" or (args.group == "review" and args.action == "ask"):
            # Keep the journal unlocked while waiting for the model. The input snapshot is versioned.
            with journal.lock():
                journal.ensure()
                day = journal.read(date_key(args.date) if args.date else journal.today())
                if args.group == "review":
                    check_version(day, args)
                    editable(day)
            text = validate_text(args.text, "request")
            require(text, "Enter a request")
            result = (drafting.draft(journal, day, text, payload(args.input)) if args.group == "draft"
                      else drafting.review(journal, day, text))
        elif args.group == "push":
            # Unlocked too, so a slow network never delays the next change.
            journal.ensure()
            result = journal.with_push(journal.status())
        else:
            with journal.lock():
                result = execute(journal, args)
        print(json.dumps(result, ensure_ascii=False))
        return 0
    except (OSError, RuntimeError, ValueError, KeyError) as error:
        print(json.dumps({"error": str(error)}), file=sys.stderr)
        if isinstance(error, SyncError) or args.group == "sync":
            return 3
        return 2 if isinstance(error, (ValueError, KeyError)) else 1


if __name__ == "__main__":
    sys.exit(main())
