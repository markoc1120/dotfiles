const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');

const source = readFileSync(`${__dirname}/main.js`, 'utf8').replace(/^import .*;\n/gm, '')
  .replace('export default class Compass', 'globalThis.Compass = class Compass');
const date = '2028-02-29';

function element() {
  const tree = { children: [] };
  const el = new Proxy({}, { get: (_, name) => (...args) => {
    if (name === 'child') tree.children.push(args[0]);
    if (name === 'children') tree.children.push(...args[0]);
    if (name === 'when' && args[0]) args[1](el);
    if (name === 'id') tree.id = args[0];
    if (name === 'on_click') tree.click = args[0];
    return el;
  } });
  elements.set(el, tree);
  return el;
}
const elements = new WeakMap();
function* walk(el) {
  const tree = elements.get(el);
  if (!tree) return;
  yield tree;
  for (const child of tree.children) yield* walk(child);
}

function fixture() {
  const storage = new Map(), queue = [], calls = [];
  const input = { new() {
    let value = '';
    return { on() {}, blur() {}, focus() { this.focused = true; }, set_value: text => { value = text; }, value: () => value };
  } };
  const cx = { notify() {}, spawn: fn => queue.push(fn), focus_handle: () => ({focus() {}}),
    timer: {after: (_ms, action) => queue.push(action)} };
  const env = { View: class {}, div: element, Input: {new: element}, InputState: input, checking: () => false, theme: () => ({}),
    localStorage: {getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key)} };
  runInNewContext(source, env);
  const view = new env.Compass();
  view.record = {date, version: 'a', tasks: []};
  view.status = {initialized: true, journal: '/tmp/compass-unit'};
  view.loadId = 0;
  view.toggles = new Map();
  view.editing = null;
  view.editInput = input.new();
  view.taskInput = input.new();
  view.reviewInput = input.new();
  view.cli = async args => {
    calls.push(args);
    if (args[0] === 'draft') return {draft: {title: 'Read', outcome: 'Take notes', resource: '', tag: 'reading'}};
    if (args[0] === 'goal') return {...view.record, version: 'b', tasks: [JSON.parse(args.at(-1))]};
    return view.record;
  };
  return {view, cx, queue, calls};
}

test('manual blank card saves four fields, then adds explicitly', async () => {
  const {view, cx, queue, calls} = fixture();
  for (const [field, value] of Object.entries({title: 'Read', outcome: 'Take notes', resource: '~/books', tag: 'learning'})) {
    const card = [...walk(view.renderToday(view.record))];
    const target = card.find(node => node.id === `edit-draft-new-${field}`);
    assert.ok(target);
    target.click({click_count: 1}, cx);
    assert.equal(view.editing, null);
    target.click({click_count: 2}, cx);
    view.editInput.set_value(value);
    view.finishEdit(cx, false);
  }
  assert.equal(calls.length, 0);
  const add = [...walk(view.renderToday(view.record))].find(node => node.id === 'add-draft');
  add.click({}, cx);
  await queue.shift()(cx);
  assert.deepEqual(JSON.parse(calls[0].at(-1)), {title: 'Read', outcome: 'Take notes', resource: '~/books', tag: 'learning'});
  assert.equal(view.record.tasks.length, 1);
  assert.equal(view.local().draft, null);
});

test('quick ticks show at once, all save, and a slow push blocks none', async () => {
  const {view, cx, queue, calls} = fixture();
  const task = id => ({id, title: id, outcome: 'o', resource: '', tag: '', done: false, completed_at: null});
  view.record = {date, version: 'a', tasks: ['a', 'b', 'c'].map(task)};
  view.status.remote = 'owner/repo';
  let pushed;
  view.cli = async args => {
    calls.push(args);
    if (args[0] === 'push') return new Promise(resolve => { pushed = () => resolve({...view.status}); });
    const {done} = JSON.parse(args.at(-1));
    return {...view.record, tasks: view.record.tasks.map(item => item.id === args[2] ? {...item, done} : item)};
  };
  const box = id => [...walk(view.renderToday(view.record))].find(node => node.id === `done-${id}`);
  for (const id of ['a', 'b', 'c', 'c']) box(id).click({}, cx);
  assert.deepEqual(['a', 'b', 'c'].map(id => box(id).children[0]), ['☑', '☑', '☐']);
  const push = [];
  while (queue.length) {
    const running = queue.shift()(cx);
    if (calls.at(-1)[0] === 'push') push.push(running);
    else await running;
  }
  assert.deepEqual(view.record.tasks.map(item => item.done), [true, true, false]);
  assert.equal(view.toggles.size, 0);
  assert.equal(calls.filter(args => args[0] === 'push').length, 1);
  assert.equal(view.busy, false);
  pushed();
  await new Promise(setImmediate);
  assert.equal(calls.filter(args => args[0] === 'push').length, 2);
  pushed();
  await Promise.all(push);
  assert.equal(view.pushing, false);
});

test('a failed tick reverts and later ticks still save', async () => {
  const {view, cx, queue} = fixture();
  const task = id => ({id, title: id, outcome: 'o', resource: '', tag: '', done: false, completed_at: null});
  view.record = {date, version: 'a', tasks: ['a', 'b'].map(task)};
  view.cli = async args => {
    if (args[2] === 'a') throw new Error('disk full');
    return {...view.record, tasks: [task('a'), {...task('b'), done: true}]};
  };
  for (const id of ['a', 'b']) [...walk(view.renderToday(view.record))].find(node => node.id === `done-${id}`).click({}, cx);
  while (queue.length) await queue.shift()(cx);
  assert.deepEqual(view.record.tasks.map(item => item.done), [false, true]);
  assert.equal(view.toggles.size, 0);
});

test('unsent text stays with its day when a reload crosses midnight', async () => {
  const {view, cx, queue} = fixture();
  view.date = null;
  view.reviewInput.set_value('finished two chapters');
  view.cli = async () => ({date: '2028-03-01', version: 'b', tasks: []});
  view.reload(cx);
  await queue.shift()(cx);
  assert.equal(view.reviewInput.value(), '');
  assert.equal(view.local(date).reviewText, 'finished two chapters');
});

test('opening for task input navigates back to Today before focusing', async () => {
  const {view, cx, queue} = fixture();
  const day = view.record;
  view.view = 'month';
  view.record = {month: '2028-02'};
  view.cli = async () => day;
  view.show('today', null, cx, true);
  await queue.shift()(cx);
  await queue.shift()(cx);
  assert.equal(view.record.date, date);
  assert.equal(view.taskInput.focused, true);
});

test('agent request produces previews, without committing a task', async () => {
  const {view, cx, queue, calls} = fixture();
  view.taskInput.set_value('- read and take notes');
  view.ask(false, cx);
  await queue.shift()(cx);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'draft');
  assert.equal(calls[0][4], '--text=- read and take notes');
  assert.equal(view.record.tasks.length, 0);
  assert.equal(view.local().draft.tag, 'reading');
});

test('period arrows load and label the selected day or month', async () => {
  const {view, cx, queue, calls} = fixture();
  for (const [surface, field, key, earlier, later, label] of [
    ['today', 'date', '2028-03-01', '2028-02-29', '2028-03-02', '29 February 2028'],
    ['review', 'date', '2028-03-01', '2028-02-29', '2028-03-02', '29 February 2028'],
    ['month', 'month', '2028-01', '2027-12', '2028-02', 'December 2027'],
  ]) {
    view.view = surface;
    view[field] = key;
    view.record = {[field]: key};
    view.cli = async args => {
      calls.push(args);
      return {[field]: args.at(-1)};
    };
    const click = async direction => {
      const header = [...walk(view.periodNav(view.record[field]))];
      header.find(node => node.id === `period-${direction}`).click({}, cx);
      await queue.shift()(cx);
    };
    await click('prev');
    assert.deepEqual(Array.from(calls.at(-1)), [field === 'date' ? 'day' : 'month', 'show', `--${field}`, earlier]);
    assert.ok([...walk(view.periodNav(view.record[field]))].some(node => node.children.includes(label)));
    await click('next');
    await click('next');
    assert.equal(view.record[field], later);
  }
});

test('month renders every day, including leap day and all 24 hours', () => {
  const {view, cx} = fixture();
  const month = [...walk(view.renderMonth({month: '2028-02', days: [{date, count: 2}], hours: Array(24).fill(0)}))];
  assert.equal(month.filter(node => node.id?.startsWith('calendar-')).length, 29);
  assert.equal(month.filter(node => node.id?.startsWith('hour-')).length, 24);
  view.show = (surface, key) => { assert.equal(surface, 'review'); assert.equal(key, date); };
  month.find(node => node.id === `calendar-${date}`).click({}, cx);
});
