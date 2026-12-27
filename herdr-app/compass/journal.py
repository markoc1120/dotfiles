import calendar
import contextlib
import datetime as dt
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import uuid
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

MARKER = {"schema_version": 1}
FIELDS = {"title", "outcome", "resource", "tag"}
RESULTS = {"achieved", "partial", "not_done", "not_verified"}
EMPTY_REVIEW = {"result": None, "reflection": "", "next_step": ""}


class Invalid(ValueError):
    pass


class SyncError(ValueError):
    pass


def require(condition, message):
    if not condition:
        raise Invalid(message)


def now():
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="microseconds")


def date_key(value):
    require(isinstance(value, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", value), "Use YYYY-MM-DD")
    return dt.date.fromisoformat(value).isoformat()


def timestamp(value):
    require(isinstance(value, str), "Expected a timestamp")
    result = dt.datetime.fromisoformat(value)
    require(result.utcoffset() is not None, "Timestamp requires a timezone")
    return result


def atomically(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as file:
        temporary = Path(file.name)
        try:
            file.write(content)
            file.flush()
            os.fsync(file.fileno())
            file.close()
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


def encode(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2) + "\n").encode()


def version(day):
    return hashlib.sha256(encode({k: v for k, v in day.items() if k != "version"})).hexdigest()


def validate_text(value, field):
    require(isinstance(value, str) and len(value) <= 4000 and "\0" not in value, f"Invalid {field}")
    return value.strip()


def task_fields(payload):
    require(isinstance(payload, dict) and payload.keys() <= FIELDS, "Unknown task fields")
    values = {key: validate_text(value, key) for key, value in payload.items()}
    if "resource" in values:
        resource = values["resource"]
        require(not any(ord(char) < 32 for char in resource), "Invalid resource folder")
        require(not resource or resource.startswith(("/", "~/")), "Resource must be a folder path starting with ~/ or /")
        home = str(Path.home())
        if resource.startswith(home + "/"):
            values["resource"] = "~" + resource[len(home):]
    return values


def review_fields(value, optional=False):
    require(isinstance(value, dict) and value.keys() == EMPTY_REVIEW.keys(), "Invalid review fields")
    result = value["result"]
    require((optional and result is None) or (isinstance(result, str) and result in RESULTS), "Choose a valid review outcome")
    return {"result": result, **{key: validate_text(value[key], key) for key in ("reflection", "next_step")}}


def validate_day(day, key):
    require(isinstance(day, dict) and day.keys() == {"schema_version", "date", "tasks", "reviewed_at", "version", "revision", "completion_events"}, "Invalid Compass day")
    require(day["schema_version"] == 1 and day["date"] == key and type(day["revision"]) is int and day["revision"] > 0, "Invalid Compass day metadata")
    require(day["reviewed_at"] is None or timestamp(day["reviewed_at"]), "Invalid review timestamp")
    require(isinstance(day["tasks"], list) and isinstance(day["completion_events"], list), "Invalid tasks or completions")
    ids = set()
    for task in day["tasks"]:
        require(isinstance(task, dict) and task.keys() == FIELDS | {"id", "done", "completed_at", "added_at", "review"}, "Invalid task record")
        ident = task["id"]
        require(isinstance(ident, str) and str(uuid.UUID(ident)) == ident and ident not in ids, "Invalid or repeated task ID")
        ids.add(task["id"])
        fields = task_fields({key: task[key] for key in FIELDS})
        require(fields["title"] and fields["outcome"], "Title and outcome are required")
        require(type(task["done"]) is bool and task["done"] == (task["completed_at"] is not None), "Invalid completion state")
        timestamp(task["added_at"])
        if task["done"]:
            timestamp(task["completed_at"])
        review_fields(task["review"], optional=day["reviewed_at"] is None)
    for event in day["completion_events"]:
        timestamp(event)
    return day


def markdown(day):
    lines = [f'# {day["date"]}', "", "## Tasks", ""]
    for task in day["tasks"]:
        mark = "x" if task["done"] else " "
        lines += [f'- [{mark}] **{task["title"]}** — {task["outcome"]}']
        if task["tag"]:
            lines += [f'  - Tag: {task["tag"]}']
        if task["resource"]:
            lines += [f'  - Resource: {task["resource"]}']
        if task["completed_at"]:
            lines += [f'  - Completed: {task["completed_at"]}']
    if day["reviewed_at"]:
        lines += ["", "## Review", ""]
        for task in day["tasks"]:
            review = task["review"]
            lines += [f'- **{task["title"]}** — {review["result"].replace("_", " ")}']
            for field, label in (("reflection", "Reflection"), ("next_step", "Next step")):
                if review[field]:
                    lines += [f'  - {label}: {review[field]}']
    return ("\n".join(lines) + "\n").encode()


def process(args, *, cwd=None, timeout=12, env=None):
    try:
        return subprocess.run(args, cwd=cwd, timeout=timeout, env=env, capture_output=True)
    except subprocess.TimeoutExpired as error:
        # Its own message repeats the whole command, prompt included.
        raise RuntimeError(f"{args[0]} timed out after {timeout} seconds") from error


class Journal:
    def __init__(self):
        data = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share")
        self.path = Path(os.environ.get("HERDR_COMPASS_HOME") or data / "herdr-compass/journal").expanduser().resolve()

    @contextlib.contextmanager
    def lock(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with (self.path.parent / f".{self.path.name}.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            yield

    def git(self, *args, check=True, network=False, cwd=None):
        env = {key: val for key, val in os.environ.items() if not key.startswith("GIT_")}
        # Allow normal Git identity and test/profile configuration, not inherited repository state.
        for key in ("GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"):
            if key in os.environ:
                env[key] = os.environ[key]
        env.update(GIT_TERMINAL_PROMPT="0", GIT_EDITOR="true")
        base = ["git", "-c", "rebase.autoStash=false", "-c", "core.hooksPath=/dev/null"]
        if network:
            base += ["-c", "credential.https://github.com.helper=", "-c", "credential.https://github.com.helper=!gh auth git-credential"]
        result = process([*base, *args], cwd=cwd or self.path, env=env, timeout=12 if network else 5)
        if check and result.returncode:
            message = result.stderr.decode(errors="replace").strip() or result.stdout.decode(errors="replace").strip()
            raise (SyncError if network else RuntimeError)(message or f"Git {args[0]} failed")
        return result

    def setting(self, key):
        result = self.git("config", "--local", "--get", f"compass.{key}", check=False)
        return result.stdout.decode().strip()

    def set_setting(self, key, value):
        self.git("config", "--local", f"compass.{key}", value)

    def zone(self):
        return ZoneInfo(self.setting("timezone") or local_timezone())

    def today(self):
        return dt.datetime.now(self.zone()).date().isoformat()

    def initialized(self):
        marker = self.path / ".compass.json"
        return (self.path / ".git").is_dir() and marker.is_file() and json.loads(marker.read_bytes()) == MARKER

    def ensure(self):
        require(self.initialized(), "Initialize Compass with herdr-compass init")

    def rebasing(self):
        return any((self.path / ".git" / f"rebase-{kind}").exists() for kind in ("merge", "apply"))

    def status(self):
        initialized = self.initialized()
        remote = self.setting("github") if initialized else None
        result = {"initialized": initialized, "journal": str(self.path), "remote": remote or None}
        if initialized:
            result["conflict"] = self.rebasing()
            if result["conflict"]:
                result["notice"] = "Resolve the journal conflict, then run herdr-compass sync --continue, or sync --abort."
            elif remote:
                local = self.git("rev-parse", "HEAD").stdout
                upstream = self.git("rev-parse", "--verify", "refs/compass/github", check=False).stdout
                if local != upstream:
                    result["notice"] = "Local changes pending GitHub sync."
        return result

    def private_url(self, name):
        require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9_.-]+", name), "Use GitHub OWNER/REPO")
        try:
            verify = process(["gh", "repo", "view", f"https://github.com/{name}", "--json", "nameWithOwner,isPrivate,visibility"], timeout=8)
        except FileNotFoundError as error:
            raise SyncError("Install and sign in to GitHub CLI (gh) before configuring GitHub sync") from error
        except RuntimeError as error:
            raise SyncError("Could not check GitHub repository privacy") from error
        if verify.returncode:
            raise SyncError(f"Cannot verify {name}; check GitHub CLI login and repository access")
        repo = json.loads(verify.stdout)
        if repo.get("isPrivate") is not True or repo.get("visibility") != "PRIVATE" or repo.get("nameWithOwner", "").lower() != name.lower():
            raise SyncError("Compass sync requires the specified repository to be private")
        return f"https://github.com/{name}.git"

    def remote_ref(self, url, cwd=None):
        result = self.git("ls-remote", "--refs", url, network=True, cwd=cwd)
        refs = {row.split()[1] for row in result.stdout.decode().splitlines() if row.strip()}
        if refs and "refs/heads/main" not in refs:
            raise SyncError("Use an empty private repository or an existing Compass journal on main")
        return bool(refs)

    def init(self, github=None, timezone=None):
        if timezone is not None:
            ZoneInfo(timezone)
        url = self.private_url(github) if github else None
        if self.initialized():
            if url:
                self.ensure_writable()
                if self.remote_ref(url):
                    self.fetch(url)
                    common = self.git("merge-base", "HEAD", "refs/compass/github", check=False)
                    if common.returncode:
                        raise SyncError("GitHub and local journal have unrelated histories; existing data was not replaced")
                self.set_setting("github", github)
            if timezone:
                self.set_setting("timezone", timezone)
            return self.with_push(self.status()) if url else self.status()
        require(not self.path.exists() or (self.path.is_dir() and not any(self.path.iterdir())), "Journal folder is not empty; leave existing data in place")
        with tempfile.TemporaryDirectory(dir=self.path.parent, prefix=".compass-init-") as temp:
            checkout = Path(temp) / "journal"
            if url and self.remote_ref(url, cwd=Path(temp)):
                self.git("clone", "--branch", "main", "--single-branch", url, str(checkout), cwd=Path(temp), network=True)
                candidate = Journal()
                candidate.path = checkout
                candidate.ensure()
                for key in candidate.keys():
                    candidate.read(key)
                candidate.git("update-ref", "refs/compass/github", "HEAD")
            else:
                checkout.mkdir()
                atomically(checkout / ".compass.json", encode(MARKER))
                atomically(checkout / "README.md", b"# Compass journal\n\nJSON is canonical. Markdown work logs are generated by Compass.\n")
                self.git("init", "--initial-branch=main", cwd=checkout)
                self.git("add", "--", ".compass.json", "README.md", cwd=checkout)
                self.git("-c", "user.name=Herdr Compass", "-c", "user.email=compass@users.noreply.github.com", "commit", "-m", "compass: initialize journal", cwd=checkout)
            checkout.replace(self.path)
        self.set_setting("timezone", timezone or local_timezone())
        if github:
            self.set_setting("github", github)
            return self.with_push(self.status())
        return self.status()

    def ensure_writable(self):
        self.ensure()
        if self.rebasing():
            raise SyncError("Journal has a sync conflict; resolve it or run sync --abort")
        if self.git("branch", "--show-current").stdout.strip() != b"main":
            raise SyncError("Switch the Compass journal to main before writing")

    def fetch(self, url):
        self.git("fetch", "--no-tags", url, "+refs/heads/main:refs/compass/github", network=True)

    def push(self, url):
        # Pushes run without the lock: pin the commit, and never take a rebase's temporary HEAD.
        head = self.git("rev-parse", "refs/heads/main").stdout.decode().strip()
        self.git("push", url, f"{head}:refs/heads/main", network=True)
        self.git("update-ref", "refs/compass/github", head)

    def with_push(self, response):
        name = self.setting("github")
        if name:
            try:
                self.push(self.private_url(name))
                response.pop("notice", None)
            except (SyncError, RuntimeError) as error:
                response["sync_pending"] = True
                response["notice"] = "Saved locally. GitHub sync pending: " + str(error).splitlines()[0][:230]
        return response

    def sync(self, action=None):
        self.ensure()
        if action == "abort":
            require(self.rebasing(), "No Compass sync to abort")
            self.git("rebase", "--abort")
            return self.status()
        if action == "continue":
            require(self.rebasing(), "No Compass sync to continue")
            self.continue_rebase()
        self.ensure_writable()
        name = self.setting("github")
        if not name:
            return self.status()
        if self.git("status", "--porcelain").stdout:
            raise SyncError("Sync needs a clean journal worktree and index")
        url = self.private_url(name)
        if self.remote_ref(url):
            self.fetch(url)
            ref = "refs/compass/github"
            if self.git("merge-base", "HEAD", ref, check=False).returncode:
                raise SyncError("GitHub and local journal have unrelated histories")
            result = self.git("-c", "user.name=Herdr Compass", "-c", "user.email=compass@users.noreply.github.com", "rebase", ref, check=False)
            if result.returncode:
                raise SyncError("Sync needs Git conflict resolution; run sync --continue or sync --abort" if self.rebasing() else result.stderr.decode().strip())
        self.push(url)
        return self.status()

    def continue_rebase(self):
        changed = self.git("diff-tree", "--no-commit-id", "--name-only", "-r", "-z", "REBASE_HEAD").stdout.decode().strip("\0").split("\0")
        keys = set()
        for name in changed:
            match = re.fullmatch(r"days/(\d{4})/(\d{2})/(\d{4}-\d{2}-\d{2})\.(?:json|md)", name)
            if match and self.names(date_key(match[3]))[0].removesuffix(".json") == name.rsplit(".", 1)[0]:
                keys.add(match[3])
        allowed = {name for key in keys for name in self.names(key)}
        staged = self.git("diff", "--cached", "--name-only", "-z").stdout.decode().strip("\0").split("\0")
        if not keys or (set(staged) - {""} - allowed):
            raise SyncError("Resolve this rebase manually; index contains paths outside the affected Compass days")
        resolved = {}
        for key in keys:
            path, _ = map(self.safe_path, self.names(key))
            if path.exists():
                try:
                    record = json.loads(path.read_bytes())
                    validate_day(record, key)
                except ValueError as error:
                    raise SyncError(f"Resolve {path} as valid JSON before continuing: {error}") from error
                record["version"] = version(record)
                resolved[key] = record
            elif self.git("diff", "--cached", "--name-only", "--diff-filter=D", "--", self.names(key)[0]).stdout:
                resolved[key] = None
            else:
                raise SyncError("Stage intentionally deleted JSON files before continuing")
        for key, record in resolved.items():
            for name, body in zip(self.names(key), (encode(record), markdown(record)) if record else (None, None)):
                path = self.safe_path(name)
                if body is None:
                    path.unlink(missing_ok=True)
                else:
                    atomically(path, body)
            self.git("add", "-A", "--", *self.names(key))
        if self.git("-c", "user.name=Herdr Compass", "-c", "user.email=compass@users.noreply.github.com", "rebase", "--continue", check=False).returncode:
            raise SyncError("Rebase still needs resolution; inspect the journal with Git and run sync --continue")

    @staticmethod
    def names(key):
        date_key(key)
        base = f"days/{key[:4]}/{key[5:7]}/{key}"
        return (base + ".json", base + ".md")

    def safe_path(self, name):
        path = self.path / name
        require(path.resolve() == path, "Journal day paths cannot be symlinks")
        return path

    def keys(self):
        if self.rebasing():
            names = self.git("ls-tree", "-r", "--name-only", "ORIG_HEAD", "--", "days").stdout.decode().splitlines()
        else:
            names = (str(path.relative_to(self.path)) for path in (self.path / "days").glob("*/*/*.json"))
        return sorted(name.rsplit("/", 1)[-1][:-5] for name in names if name.endswith(".json"))

    def read(self, key):
        name, _ = self.names(key)
        if self.rebasing():
            result = self.git("show", f"ORIG_HEAD:{name}", check=False)
            content = result.stdout if result.returncode == 0 else None
        else:
            path = self.safe_path(name)
            content = path.read_bytes() if path.exists() else None
        if content is None:
            day = {"schema_version": 1, "date": key, "revision": 0, "tasks": [], "completion_events": [], "reviewed_at": None}
            return {**day, "version": version(day)}
        day = validate_day(json.loads(content), key)
        require(day["version"] == version(day), f"Day {key} has invalid version")
        return day

    def write(self, day, operation):
        self.ensure_writable()
        names = self.names(day["date"])
        if self.git("status", "--porcelain", "--", *names).stdout:
            raise SyncError("Day files have uncommitted changes; preserve or resolve them before writing")
        paths = tuple(map(self.safe_path, names))
        before = [path.read_bytes() if path.exists() else None for path in paths]
        day["revision"] += 1
        day["version"] = version(day)
        validate_day(day, day["date"])
        try:
            for path, body in zip(paths, (encode(day), markdown(day))):
                atomically(path, body)
            self.git("add", "--", *names)
            self.git("-c", "user.name=Herdr Compass", "-c", "user.email=compass@users.noreply.github.com", "commit", "-m", f'compass: {day["date"]} {operation}', "--only", "--", *names)
        except (RuntimeError, OSError):
            for path, body in zip(paths, before):
                if body is None:
                    path.unlink(missing_ok=True)
                else:
                    atomically(path, body)
            self.git("reset", "-q", "HEAD", "--", *names)
            raise
        return day

    def month(self, month):
        require(re.fullmatch(r"\d{4}-\d{2}", month), "Use YYYY-MM")
        first = dt.date.fromisoformat(month + "-01")
        zone = self.zone()
        days = [{"date": f"{month}-{day:02}", "count": 0} for day in range(1, calendar.monthrange(first.year, first.month)[1] + 1)]
        hours = [0] * 24
        added = reviews = 0
        active = set()
        for key in self.keys():
            day = self.read(key)
            if key.startswith(month):
                added += len(day["tasks"])
                reviews += day["reviewed_at"] is not None
                if day["tasks"] or day["reviewed_at"]:
                    active.add(key)
            for event in day["completion_events"]:
                local = timestamp(event).astimezone(zone)
                if (local.year, local.month) == (first.year, first.month):
                    days[local.day - 1]["count"] += 1
                    hours[local.hour] += 1
                    active.add(local.date().isoformat())
        return {"month": month, "days": days, "hours": hours, "added": added, "reviews": reviews, "active_days": len(active), "completed": sum(hours)}


def local_timezone():
    candidates = [os.environ.get("TZ"), str(Path("/etc/localtime").resolve()).partition("/zoneinfo/")[2]]
    for name in candidates:
        if name:
            try:
                ZoneInfo(name)
                return name
            except (ValueError, ZoneInfoNotFoundError):
                pass
    return "UTC"
