import { View, div } from "gpui-kit";
import { Input, InputState } from "gpui-base";
import { checking, closeOverlay, exec, home, nextCommand, props, spaces, theme, watchFolder } from "herdr";

// Set while the Compass window is open. All mods share one VM, so workflow-tabs can see it.
const OPEN = Symbol.for("herdr-compass.open");

const VIEWS = [["today", "Tasks"], ["review", "Review"], ["month", "Month"]];
const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const OUTCOMES = [["achieved", "Achieved"], ["partial", "Partial"], ["not_done", "Not done"], ["not_verified", "Not verified"]];
const LABELS = { title: "Title", outcome: "Outcome", resource: "Resource", tag: "Tag", reflection: "Reflection", next_step: "Next step" };
const DRAFT_KEY = "herdr-compass.drafts";
const emptyDraft = () => ({ title: "", outcome: "", resource: "", tag: "" });
const emptyLocal = () => ({ draft: null, assessment: null, reviews: {}, reviewVersion: null, taskText: "", reviewText: "" });

function dateAt(key) {
  return new Date(`${key.length === 7 ? `${key}-01` : key}T00:00:00Z`);
}

function moveDate(key, amount) {
  const date = dateAt(key);
  if (key.length === 7) date.setUTCMonth(date.getUTCMonth() + amount);
  else date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, key.length);
}

function calendarDays(month, entries) {
  const counts = new Map(entries.map(({ date, count }) => [date, count]));
  const end = dateAt(moveDate(month, 1));
  end.setUTCDate(0);
  return Array.from({ length: end.getUTCDate() }, (_, i) => {
    const date = `${month}-${String(i + 1).padStart(2, "0")}`;
    return { date, count: counts.get(date) ?? 0 };
  });
}

function describe(value) {
  if (typeof value === "string") return value;
  return value?.message ?? value?.error ?? (value ? JSON.stringify(value) : "");
}

function parse(text) {
  try { return JSON.parse(text); } catch { return null; }
}

export default class Compass extends View {
  init(_, cx) {
    this.view = "today";
    this.date = null;
    this.month = null;
    this.record = null;
    this.status = null;
    this.loadId = 0;
    this.notice = "";
    this.toggles = new Map();
    this.handle = cx.focus_handle();
    this.taskInput = InputState.new({ placeholder: "" });
    this.reviewInput = InputState.new({ placeholder: "" });
    this.editInput = InputState.new({ placeholder: "" });
    this.taskInput.on("focus", (_e, cx) => { this.taskFocused = true; cx.notify(); });
    this.taskInput.on("blur", (_e, cx) => { this.taskFocused = false; cx.notify(); });
    this.taskInput.on("submit", (_e, cx) => this.ask(false, cx));
    this.reviewInput.on("submit", (_e, cx) => this.ask(true, cx));
    this.editInput.on("submit", (_e, cx) => this.finishEdit(cx));
    this.editInput.on("blur", (_e, cx) => this.finishEdit(cx, false));
    if (checking()) return;
    this.overlay = props()?.overlay;
    if (this.overlay) {
      globalThis[OPEN] = true;
      this.handle.focus();
    }
    this.reload(cx, true, Boolean(this.overlay));
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        if (command === "leave") this.leave(cx);
        else if (command === "focus") this.handle.focus();
      }
    });
  }

  working() {
    return this.busy || this.pushing || this.toggles.size > 0;
  }

  // Closing ends this view, and with it the reply, change or push it is still waiting for.
  leave(cx) {
    if (!this.overlay) return;
    this.finishEdit(cx);
    if (this.leaving || !this.working()) {
      closeOverlay(this.overlay);
      return;
    }
    this.leaving = true;
    this.notice = "Finishing up, then closing. Press Esc again to close now.";
    cx.notify();
  }

  settle() {
    if (this.leaving && !this.working()) closeOverlay(this.overlay);
  }

  close() {
    if (this.overlay) globalThis[OPEN] = false;
    if (!checking()) this.retainInputs();
    this.watch?.cancel();
    this.watched = null;
    this.taskInput.release();
    this.reviewInput.release();
    this.editInput.release();
  }

  async cli(args, timeout = 60000) {
    const result = await exec(`${home()}/.local/bin/herdr-compass`, args, { timeout });
    const payload = parse(result.stdout);
    if (result.code !== 0 || !payload) {
      const message = describe(parse(result.stderr)?.error) || result.stderr.trim() || "Invalid Compass response";
      throw Object.assign(new Error(message), { code: result.code });
    }
    return payload;
  }

  draftKey(date) {
    return `${DRAFT_KEY}:${this.status?.journal}:${date}`;
  }

  local(date = this.record?.date) {
    return parse(localStorage.getItem(this.draftKey(date))) ?? emptyLocal();
  }

  saveLocal(date, update) {
    const key = this.draftKey(date);
    const local = { ...this.local(date), ...update };
    if (local.draft || local.assessment || local.reviewVersion !== null || local.taskText || local.reviewText) {
      localStorage.setItem(key, JSON.stringify(local));
    } else {
      localStorage.removeItem(key);
    }
  }

  retainInputs() {
    const date = this.record?.date;
    if (date) this.saveLocal(date, { taskText: this.taskInput.value(), reviewText: this.reviewInput.value() });
  }

  watchJournal(path, cx) {
    if (this.watched === path) return;
    this.watch?.cancel();
    this.watched = path;
    if (!path) return;
    cx.spawn(async cx => {
      try {
        while (this.watched === path) {
          this.watch = watchFolder(path);
          const changed = await this.watch;
          if (this.watched !== path) return;
          if (changed.some(file => file === path || file === `${path}/days` || file.startsWith(`${path}/days/`))) {
            if (this.busy || this.editing) this.changed = true;
            else this.reload(cx, Boolean(this.status.remote));
          }
        }
      } catch {
        // Refresh remains available if the OS cannot watch this journal.
        if (this.watched === path) this.watched = null;
      }
    });
  }

  refreshChanged(cx) {
    if (!this.changed || this.busy || this.editing) return;
    this.changed = false;
    this.reload(cx, Boolean(this.status.remote));
  }

  reload(cx, status = false, focusTask = false) {
    if (checking()) return;
    const id = ++this.loadId;
    const monthly = this.view === "month";
    const key = monthly ? this.month : this.date;
    this.loading = true;
    cx.notify();
    cx.spawn(async cx => {
      try {
        if (status || !this.status) {
          const info = await this.cli(["status"]);
          if (id !== this.loadId) return;
          if (this.status && this.status.journal !== info.journal) {
            this.retainInputs();
            this.record = null;
          }
          this.status = info;
          this.watchJournal(info.initialized ? info.journal : null, cx);
        }
        if (!this.status.initialized) return;
        const record = await this.cli([
          monthly ? "month" : "day", "show", ...(key ? [monthly ? "--month" : "--date", key] : []),
        ]);
        if (id !== this.loadId) return;
        if (record.date && record.date !== this.record?.date) {
          // Past midnight, today's record becomes another day's: keep what was typed for the old one.
          this.retainInputs();
          const local = this.local(record.date);
          this.taskInput.set_value(local.taskText);
          this.reviewInput.set_value(local.reviewText);
        }
        this.record = record;
        if (record.notice && !this.notice) this.notice = describe(record.notice);
      } catch (error) {
        if (id === this.loadId) this.notice = error.message;
      } finally {
        if (id === this.loadId) {
          this.loading = false;
          this.saveToggles(cx);
          cx.notify();
          if (focusTask && this.record?.date && !this.record.reviewed_at) {
            cx.timer.after(0, () => {
              if (id === this.loadId && this.view === "today") this.taskInput.focus();
            });
          }
        }
      }
    });
  }

  show(view, key, cx) {
    this.finishEdit(cx);
    const oldKey = this.view === "month" ? this.month : this.date;
    if (this.view === view && oldKey === key && this.record) return;
    const sameDay = this.view !== "month" && view !== "month" && this.date === key && this.record?.date;
    this.view = view;
    if (view === "month") this.month = key;
    else this.date = key;
    this.notice = "";
    if (!sameDay) {
      this.retainInputs();
      this.record = null;
    }
    this.reload(cx);
  }

  job(cx, action, day = this.record) {
    if (checking() || this.busy) return;
    this.busy = true;
    this.notice = "";
    cx.notify();
    cx.spawn(async cx => {
      try {
        await action(cx);
      } catch (error) {
        if (error.code === 2 && this.record?.date === day?.date) this.reload(cx);
        this.notice = error.message;
        this.leaving = false;
      } finally {
        this.busy = false;
        this.saveToggles(cx);
        this.refreshChanged(cx);
        this.settle();
        cx.notify();
      }
    });
  }

  versionArgs(day) {
    return ["--date", day.date, "--version", String(day.version)];
  }

  // Outside job(): a push takes seconds and must not hold up the next change.
  push(cx) {
    if (!this.status.remote) return;
    this.pushAgain = true;
    if (this.pushing) return;
    this.pushing = true;
    cx.spawn(async cx => {
      try {
        while (this.pushAgain) {
          this.pushAgain = false;
          this.status = await this.cli(["push"]);
        }
      } catch (error) {
        this.notice = error.message;
        this.leaving = false;
      } finally {
        this.pushing = false;
        this.settle();
        cx.notify();
      }
    });
  }

  writeDay(day, args, cx, accepted, settled) {
    this.job(cx, async cx => {
      const updated = await this.cli(args).finally(settled);
      accepted?.();
      this.push(cx);
      if (this.record?.date === day.date) {
        // Invalidate any read started before this write completed.
        this.loadId++;
        this.loading = false;
        this.record = updated;
      } else if (this.view === "month" || (!this.record && this.date === day.date)) {
        this.reload(cx);
      }
    }, day);
  }

  // Clicks made during a save or a load show at once and are saved after it.
  saveToggles(cx) {
    if (this.busy || this.loading || !this.toggles.size) return;
    const [id, { date, done }] = this.toggles.entries().next().value;
    this.writeDay({ date }, ["goal", "update", id, "--date", date, "--input", JSON.stringify({ done })], cx, null, () => {
      if (this.toggles.get(id).done === done) this.toggles.delete(id);
    });
  }

  ask(review, cx) {
    const day = this.record;
    if (checking() || !day?.date || day.reviewed_at || this.busy || this.loading) return;
    this.finishEdit(cx);
    if (this.busy) return;
    const input = review ? this.reviewInput : this.taskInput;
    const text = input.value().trim();
    if (!text) return;
    this.retainInputs();
    const local = this.local(day.date);
    if (review && this.staleReview(day, local)) return;
    const args = review ? ["review", "ask", ...this.versionArgs(day), `--text=${text}`]
      : ["draft", "ask", "--date", day.date, `--text=${text}`, "--input",
        JSON.stringify(local.draft ?? emptyDraft())];
    this.job(cx, async () => {
      const reply = await this.cli(args, 120000);
      const edit = this.local(day.date);
      const key = review ? "reviewText" : "taskText";
      const active = this.record?.date === day.date;
      const unchanged = (active ? input.value() : edit[key]).trim() === text;
      const update = unchanged ? { [key]: "" } : {};
      if (review) {
        update.reviews = { ...edit.reviews };
        for (const { id, ...fields } of reply.reviews) update.reviews[id] = { ...update.reviews[id], ...fields };
        update.reviewVersion = day.version;
      } else {
        update.draft = reply.draft;
        update.assessment = reply.assessment;
      }
      this.saveLocal(day.date, update);
      if (active && unchanged) input.set_value("");
    }, day);
  }

  startEdit(item, field, kind, cx) {
    const day = this.record;
    if (checking() || day.reviewed_at || this.busy || this.loading || (kind === "review" && this.staleReview(day))) return;
    this.finishEdit(cx, false);
    if (this.busy) return;
    this.editing = { item, field, kind, day };
    this.editInput.set_value(item[field] ?? "");
    this.editInput.focus();
    cx.notify();
  }

  finishEdit(cx, blur = true) {
    if (!this.editing) return;
    const { item, field, kind, day } = this.editing;
    const value = this.editInput.value().trim();
    this.editing = null;
    if (blur) this.handle.focus();
    cx.notify();
    if (value === (item[field] ?? "")) {
      this.refreshChanged(cx);
      return;
    }
    if (kind === "draft") {
      const { draft } = this.local(day.date);
      this.saveLocal(day.date, { assessment: null, draft: { ...(draft ?? emptyDraft()), [field]: value } });
    } else if (kind === "review") {
      this.editReview(day, item.id, { [field]: value }, cx);
    } else {
      this.updateTask(day, item.id, { [field]: value }, cx);
    }
    this.refreshChanged(cx);
  }

  addTask(cx) {
    const day = this.record;
    if (day.reviewed_at || this.busy || this.loading) return;
    this.finishEdit(cx);
    const { draft } = this.local(day.date);
    if (!draft?.title || !draft.outcome) {
      this.notice = "Enter a title and outcome.";
      cx.notify();
      return;
    }
    this.writeDay(day, ["goal", "add", ...this.versionArgs(day), "--input", JSON.stringify(draft)], cx, () => {
      this.saveLocal(day.date, { draft: null, assessment: null });
    });
  }

  updateTask(day, id, fields, cx) {
    if (day.reviewed_at) return;
    this.writeDay(day, ["goal", "update", id, ...this.versionArgs(day), "--input", JSON.stringify(fields)], cx);
  }

  async spaceCommand(command, args) {
    const result = await exec("herdr-app", ["do", command, JSON.stringify(args)]);
    const reply = parse(result.stdout);
    if (result.code !== 0 || !reply || reply.ok === false || reply.error) {
      throw new Error(describe(reply?.error) || result.stderr.trim() || "Could not open task space");
    }
  }

  openTask(id, cx) {
    const day = this.record;
    if (this.loading) return;
    this.job(cx, async () => {
      const { name, folder, argv, task } = await this.cli(["goal", "space", id, "--date", day.date]);
      const suffix = ` · ${id}`;
      const existing = spaces().find(space => !space.machine && (space.id === name
        || (space.named && (space.name === name || (space.name.startsWith("Compass: ") && space.name.endsWith(suffix))))));
      if (existing) await this.spaceCommand("space.select", { id: existing.id });
      else await this.spaceCommand("space.new", { name, folder, argv, task, machine: "", tab: "Context" });
    });
  }

  staleReview(day, local = this.local(day.date)) {
    return local.reviewVersion !== null && local.reviewVersion !== day.version;
  }

  editReview(day, id, fields, cx) {
    if (day.reviewed_at || this.busy || this.loading || this.staleReview(day)) return;
    const { reviews } = this.local(day.date);
    this.saveLocal(day.date, { reviewVersion: day.version, reviews: { ...reviews, [id]: { ...reviews[id], ...fields } } });
    cx.notify();
  }

  reviewFor(task, day, local) {
    return { ...task.review, ...(!day.reviewed_at && local.reviews[task.id]), id: task.id };
  }

  acceptReview(cx) {
    const day = this.record;
    if (day.reviewed_at || this.busy || this.loading || this.staleReview(day)) return;
    this.finishEdit(cx);
    const local = this.local(day.date);
    const reviews = day.tasks.map(task => this.reviewFor(task, day, local));
    if (!reviews.length || reviews.some(review => !review.result)) {
      this.notice = "Choose an outcome for every task before accepting.";
      cx.notify();
      return;
    }
    this.writeDay(day, ["review", "accept", ...this.versionArgs(day), "--input", JSON.stringify(reviews)], cx, () => {
      if (this.record?.date === day.date) this.reviewInput.set_value("");
      this.saveLocal(day.date, { reviews: {}, reviewVersion: null, reviewText: "" });
    });
  }

  sync(cx) {
    this.finishEdit(cx);
    this.job(cx, async cx => {
      const reply = await this.cli(["sync"]);
      this.notice = describe(reply.notice);
      this.reload(cx, true);
    });
  }

  button(id, label, action, { active = false, compact = false } = {}) {
    const t = theme();
    return div().id(id).cursor_pointer().rounded(7).px(compact ? 8 : 10).py(compact ? 4 : 6).text_size(compact ? 11 : 12)
      .bg(active ? t.selected : t.raised).text_color(t.foreground)
      .hover(style => style.bg(t.hover)).on_click(action).child(label);
  }

  // The header and its tabs look like Agent Usage's, which opens in the same kind of window.
  tab(view, label) {
    const t = theme();
    const on = this.view === view;
    return div().id(`nav-${view}`).h(22).px(8).flex().items_center().rounded(5).text_size(12).cursor_pointer()
      .bg(on ? t.raised : t.background).border(1).border_color(on ? t.border : t.background).text_color(on ? t.foreground : t.muted)
      .on_click((_e, cx) => this.show(view, view === "month" ? this.month : this.date, cx)).child(label);
  }

  input(state, label, inline = false) {
    const t = theme();
    return Input.new(state).accessibility_label(label).rounded(6).border(1).border_color(inline ? t.accent : t.border)
      .bg(t.background).text_color(t.foreground).px(8).py(inline ? 4 : 8).text_size(12);
  }

  field(item, field, kind, locked = false) {
    const t = theme();
    const title = field === "title";
    const label = LABELS[field];
    if (this.editing?.item.id === item.id && this.editing.field === field && this.editing.kind === kind) {
      return this.input(this.editInput, label, true).w_full();
    }
    return div().id(`edit-${kind}-${item.id}-${field}`).whitespace_normal().min_w(0)
      .text_color(title ? t.foreground : t.muted).text_size(title ? 14 : 11)
      .when(title, el => el.font_semibold()).when(!locked, el => el.cursor_pointer().tooltip(`Double-click to edit ${label.toLowerCase()}`)
        .on_click((event, cx) => { if (event.click_count >= 2) this.startEdit(item, field, kind, cx); }))
      .child(item[field] || (locked ? "" : label));
  }

  card() {
    const t = theme();
    return div().rounded(8).border(1).border_color(t.border).bg(t.surface).p(12);
  }

  caption(text) {
    return div().text_size(11).whitespace_normal().text_color(theme().muted).child(text);
  }

  askRow(review) {
    return div().flex().items_center().gap(7)
      .child(this.input(review ? this.reviewInput : this.taskInput, review ? "Review account" : "Task request")
        .when(!review && this.taskFocused, input => input.border_color(theme().accent)).flex_1().min_w(0))
      .child(this.button(review ? "ask-review" : "ask-task", "Ask", (_e, cx) => this.ask(review, cx), { active: true }));
  }

  draftCard(draft, assessment) {
    return this.card().flex().flex_col().gap(7)
      .child(div().flex().items_start().justify_between().gap(8)
        .child(div().flex_1().min_w(0).child(this.field(draft, "title", "draft")).child(this.field(draft, "outcome", "draft")))
        .child(div().w(80).flex_none().child(this.field(draft, "tag", "draft"))))
      .child(this.field(draft, "resource", "draft"))
      .when(assessment, card => card.child(this.caption(assessment.status.replaceAll("_", " ")))
        .children(assessment.issues.map(issue => this.caption(describe(issue)))))
      .child(div().flex().child(this.button("add-draft", "Add", (_e, cx) => this.addTask(cx), { active: true })));
  }

  completion(at) {
    const date = new Date(at);
    const time = [date.getHours(), date.getMinutes()].map(part => String(part).padStart(2, "0")).join(":");
    return div().mt(5).text_size(10).text_color(theme().done).tooltip(at).child(`Completed ${time}`);
  }

  taskCard(task, day) {
    const locked = Boolean(day.reviewed_at);
    const done = this.toggles.get(task.id)?.done ?? task.done;
    return this.card()
      .child(div().flex().items_start().gap(9)
        .child(div().id(`done-${task.id}`).text_size(17).text_color(done ? theme().done : theme().muted)
          .accessibility_label(done ? "Completed" : "Not completed")
          .when(!locked, el => el.cursor_pointer().on_click((_e, cx) => {
            this.finishEdit(cx);
            this.toggles.set(task.id, { date: day.date, done: !done });
            this.saveToggles(cx);
            cx.notify();
          })).child(done ? "☑" : "☐"))
        .child(div().flex_1().min_w(0).child(this.field(task, "title", "task", locked)).child(this.field(task, "outcome", "task", locked)))
        .child(div().w(80).flex_none().child(this.field(task, "tag", "task", locked))))
      .when(task.completed_at, card => card.child(this.completion(task.completed_at)))
      .child(div().mt(7).flex().items_center().justify_between().gap(8)
        .child(div().flex_1().min_w(0).child(this.field(task, "resource", "task", locked)))
        .when(task.resource, row => row.child(this.button(`open-${task.id}`, "Open", (_e, cx) => this.openTask(task.id, cx), { compact: true }))));
  }

  periodNav(key) {
    const date = dateAt(key);
    const monthly = key.length === 7;
    const label = `${monthly ? "" : `${date.getUTCDate()} `}${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
    const arrow = (id, icon, direction, step) => {
      const description = `${direction} ${monthly ? "month" : "day"}`;
      return this.button(`period-${id}`, icon, (_e, cx) => this.show(this.view, moveDate(key, step), cx))
        .w(40).h(36).px(0).py(0).flex_none().flex().items_center().justify_center().text_size(24)
        .accessibility_label(description).tooltip(description);
    };
    return div().flex().items_center().justify_between().gap(8)
      .child(arrow("prev", "‹", "Previous", -1))
      .child(div().text_size(17).font_semibold().child(label))
      .child(arrow("next", "›", "Next", 1));
  }

  renderToday(day) {
    const { draft, assessment } = this.local(day.date);
    return div().flex().flex_col().gap(9).child(this.periodNav(day.date))
      .when(!day.reviewed_at, root => root.child(this.caption("ADD NEW TASK"))
        .child(this.draftCard({ id: "new", ...(draft ?? emptyDraft()) }, assessment))
        .child(this.askRow(false)))
      .child(this.caption(`TASKS · ${day.tasks.filter(task => task.done).length}/${day.tasks.length}`))
      .children(day.tasks.map(task => this.taskCard(task, day)));
  }

  renderReview(day) {
    const local = this.local(day.date);
    const stale = !day.reviewed_at && this.staleReview(day, local);
    const locked = Boolean(day.reviewed_at || stale);
    return div().flex().flex_col().gap(9).child(this.periodNav(day.date))
      .when(!locked && day.tasks.length > 0, root => root.child(this.askRow(true)))
      .when(stale, root => root.child(this.caption("Tasks changed since this review draft was started."))
        .child(div().flex().child(this.button("reset-review", "Discard stale draft", (_e, cx) => {
          this.saveLocal(day.date, { reviews: {}, reviewVersion: null });
          cx.notify();
        }))))
      .children(day.tasks.map(task => {
        const review = this.reviewFor(task, day, local);
        return this.card().flex().flex_col().gap(7)
          .child(div().whitespace_normal().text_size(14).font_semibold().child(task.title))
          .child(this.caption(task.outcome))
          .when(task.completed_at, card => card.child(this.completion(task.completed_at)))
          .child(div().flex().flex_wrap().gap(5).children(locked
            ? OUTCOMES.filter(([result]) => result === review.result).map(([, label]) => this.caption(label))
            : OUTCOMES.map(([result, label]) => this.button(`result-${task.id}-${result}`, label, (_e, cx) => {
              this.finishEdit(cx);
              this.editReview(day, task.id, { result }, cx);
            }, { active: review.result === result, compact: true }))))
          .child(this.field(review, "reflection", "review", locked)).child(this.field(review, "next_step", "review", locked));
      }))
      .when(day.tasks.length === 0, root => root.child(this.caption("No tasks to review.")))
      .when(day.reviewed_at, root => root.child(div().flex().child(this.button("reopen-review", "Reopen review", (_e, cx) =>
        this.writeDay(day, ["review", "reopen", ...this.versionArgs(day)], cx)))))
      .when(!locked && day.tasks.length > 0, root => root.child(div().flex().child(this.button("accept-review", "Accept review", (_e, cx) =>
        this.acceptReview(cx), { active: true }))));
  }

  calendar(month) {
    const t = theme();
    const days = calendarDays(month.month, month.days);
    const offset = (dateAt(month.month).getUTCDay() + 6) % 7;
    const peak = Math.max(1, ...days.map(day => day.count));
    const cell = () => div().flex_1().min_w(0).flex().items_center().justify_center();
    return this.card().child(div().text_size(13).font_semibold().child("Completed by day"))
      .child(div().mt(8).flex().gap(4).text_size(10).text_color(t.muted).children(WEEKDAYS.map(label => cell().child(label))))
      .children(Array.from({ length: Math.ceil((offset + days.length) / 7) }, (_, week) =>
        div().mt(4).flex().gap(4).children(WEEKDAYS.map((_, column) => {
          const index = week * 7 + column - offset;
          const day = days[index];
          if (!day) return cell().h(24);
          const label = `${day.date}: ${day.count} completed`;
          return cell().id(`calendar-${day.date}`).relative().h(24).rounded(4).bg(t.hover).cursor_pointer()
            .tooltip(label).accessibility_label(label).on_click((_e, cx) => this.show("review", day.date, cx))
            .when(day.count > 0, tile => tile.child(div().absolute().inset_0().rounded(4).bg(t.done).opacity(0.25 + 0.6 * day.count / peak)))
            .child(div().relative().text_size(11).child(String(index + 1)));
        }))));
  }

  renderMonth(month) {
    const t = theme();
    const max = Math.max(1, ...month.hours);
    return div().flex().flex_col().gap(9).child(this.periodNav(month.month))
      .child(div().flex().gap(5).children([[month.added, "Added"], [month.completed, "Done"], [month.active_days, "Active days"], [month.reviews, "Reviews"]]
        .map(([value, label]) => this.card().flex_1().min_w(0).child(div().text_size(16).font_semibold().child(String(value))).child(this.caption(label)))))
      .child(this.calendar(month))
      .child(this.card().child(div().text_size(13).font_semibold().child("Completed by hour"))
        .child(div().mt(10).h(105).flex().items_end().gap(2).children(month.hours.map((count, hour) => {
          const label = `${String(hour).padStart(2, "0")}:00 · ${count} completed`;
          return div().id(`hour-${hour}`).flex_1().h(105).flex().flex_col().justify_end().tooltip(label).accessibility_label(label)
            .child(div().h(Math.max(2, Math.round(count / max * 100))).rounded_t(2).bg(count ? t.done : t.hover));
        })))
        .child(div().mt(5).flex().justify_between().text_size(9).text_color(t.muted)
          .children(["00", "06", "12", "18", "24"].map(label => div().child(label)))));
  }

  render() {
    const t = theme();
    const record = this.record;
    const setup = this.status && !this.status.initialized;
    // Every change is briefly unsynced: say so only when the push is over.
    const notice = this.notice || (this.pushing ? "" : describe(this.status?.notice));
    const content = setup ? this.card().flex().flex_col().gap(8)
      .child(div().font_semibold().child("Set up Compass"))
      .child(this.caption("For a private GitHub journal, run this in a terminal, then click Refresh:"))
      .child(div().text_size(12).whitespace_normal().child("herdr-compass init --github OWNER/REPO"))
      .child(div().flex().child(this.button("local-init", "Use local journal", (_e, cx) => this.job(cx, async cx => {
        await this.cli(["init"]);
        this.reload(cx, true);
      }))))
      : !record ? null : this.view === "month" ? this.renderMonth(record)
        : this.view === "review" ? this.renderReview(record) : this.renderToday(record);
    return div().size_full().bg(t.background).text_color(t.foreground).flex().flex_col().track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key !== "escape" || !this.overlay) return;
        cx.stop_propagation();
        if (this.editing) this.finishEdit(cx);
        else this.leave(cx);
      })
      .child(div().h(42).flex_none().px(14).border_b(1).border_color(t.border).flex().items_center().justify_between()
        .child(div().text_size(13).font_semibold().child("Compass"))
        .child(div().flex().items_center().p(2).gap(2).rounded(7).bg(t.chrome).children(VIEWS.map(([view, label]) => this.tab(view, label)))))
      // Only the header drags the window.
      .child(div().flex_1().min_h(0).overflow_y_scroll().px(14).py(10).on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(div().max_w(1100).self_center().w_full().flex().flex_col().gap(8)
        .child(div().flex().items_center().gap(5)
          .child(this.button("refresh", "Refresh", (_e, cx) => {
            this.finishEdit(cx);
            this.notice = "";
            this.reload(cx, true);
          }, { compact: true }))
          .when(this.status?.initialized && this.status.remote, row => row.child(this.button("sync", "Sync", (_e, cx) => this.sync(cx), { compact: true })))
          .when(this.busy || this.loading, row => row.child(this.caption(this.busy ? "Working…" : "Loading…"))))
        .when(notice, root => root.child(div().whitespace_normal().text_size(11).text_color(t.accent).child(notice)))
        .when(content, root => root.child(content))));
  }
}
