// Screens and buttons.
import * as db from './db.js';
import * as cloud from './cloud.js';
import { syncOnce, pendingRecords, stateKey } from './sync.js';
import { makePin, checkPin } from './lock.js';
import {
  APP_VERSION, DEFAULT_SETTINGS, today, parseNumber, money, round2, costTotal,
  splitAmount, costForField, owedOn, makeBackup, readBackup, mergeRecords, countRecords
} from './logic.js';

const main = document.getElementById('main');
let records = [];
let meta = {};
let user = null;          // signed-in Google account
let locked = false;
const backup = { ready: false, busy: false, again: false, error: '', lastAt: 0, pending: 0, timer: 0 };

// ---------- small helpers ----------

// Build a screen element. Text is always added safely as text.
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.dataset.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(Infinity).filter(k => k !== null && k !== undefined && k !== false));
  if (el.dataset.value !== undefined) el.value = el.dataset.value;
  return el;
}

const live = type => records.filter(r => r.type === type && !r.deleted);
const byId = id => records.find(r => r.id === id && !r.deleted);
const settings = () => ({ ...DEFAULT_SETTINGS, ...(byId('settings') || {}) });
const cash = n => money(n, settings().currency);
const go = path => { location.hash = path; };
const byName = (a, b) => a.name.localeCompare(b.name);

function niceDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}
const niceTime = ms => new Date(ms).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });

async function save(...changed) {
  const now = Date.now();
  const stamped = changed.map(r => ({ ...r, updatedAt: now, createdAt: r.createdAt || now }));
  await db.putMany(stamped);
  await db.setMeta('changedAt', now);
  records = await db.allRecords();
  meta.changedAt = now;
  await readBackupState();
  queueSync();
}

function toast(text) {
  const el = document.getElementById('toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { el.hidden = true; }, 3500);
}

// A big question box. Returns true only if the farmer says yes.
function ask(question, yesLabel, danger = false) {
  return new Promise(resolve => {
    const done = answer => { box.close(); box.remove(); resolve(answer); };
    const box = h('dialog', { oncancel: e => { e.preventDefault(); done(false); } },
      h('p', {}, question),
      h('button', { class: 'btn', type: 'button', onclick: () => done(false) }, '✖ No, go back'),
      h('button', { class: `btn ${danger ? 'danger' : 'primary'}`, type: 'button', onclick: () => done(true) }, yesLabel));
    document.body.append(box);
    box.showModal();
  });
}

const button = (label, onclick, kind = '') => h('button', { class: `btn ${kind}`, type: 'button', onclick }, label);
const backButton = to => button('← Back', () => go(to), 'back');
const title = text => h('h1', {}, text);
const card = (...kids) => h('div', { class: 'card' }, ...kids);

const input = (value = '', attrs = {}) => h('input', { type: 'text', autocomplete: 'off', value, ...attrs });
const numberInput = (value, attrs = {}) => input(value ?? '', { inputmode: 'decimal', ...attrs });
const select = (options, value, attrs = {}) =>
  h('select', { ...attrs, value }, options.map(([v, label]) => h('option', { value: v }, label)));
const field = (label, control) => {
  control.setAttribute('aria-label', label);
  return h('label', {}, h('span', {}, label), control);
};

function form(onSave, saveLabel, ...kids) {
  const error = h('p', { class: 'error', role: 'alert' });
  return h('form', {
    novalidate: true,
    onsubmit: async e => {
      e.preventDefault();
      const btn = e.target.querySelector('[type=submit]');
      btn.disabled = true;
      error.textContent = '';
      try { await onSave(); }
      catch (err) { error.textContent = err.message; error.scrollIntoView({ block: 'center' }); }
      btn.disabled = false;
    }
  }, ...kids, error, h('button', { class: 'btn primary', type: 'submit' }, saveLabel));
}

function readNumber(el, name, required = false) {
  const n = parseNumber(el.value);
  if (Number.isNaN(n)) throw new Error(`${name}: type numbers only.`);
  if (required && n === null) throw new Error(`Please fill in: ${name}.`);
  return n;
}
function need(el, name) {
  const v = el.value.trim();
  if (!v) throw new Error(`Please fill in: ${name}.`);
  return v;
}

function searchList(items, textOf, draw, placeholder, summary) {
  const box = h('div', { class: 'list' });
  const sum = h('div', { class: 'total' });
  const search = h('input', { type: 'search', placeholder, 'aria-label': placeholder });
  const update = () => {
    const q = search.value.trim().toLowerCase();
    const found = items.filter(i => textOf(i).toLowerCase().includes(q));
    box.replaceChildren(...(found.length ? found.map(draw) : [h('p', {}, q ? 'Nothing found.' : 'Nothing saved yet.')]));
    if (summary) sum.replaceChildren(...summary(found));
  };
  search.addEventListener('input', update);
  update();
  return [search, summary ? sum : null, box];
}

// ---------- backup status ----------

function status() {
  let ok, head, line;
  if (user) {
    ok = backup.lastAt && !backup.pending;
    head = ok ? '✓ Backed up' : '⚠ Saved on phone only';
    const last = backup.lastAt ? `Last backup: ${niceTime(backup.lastAt)}` : 'Not backed up yet.';
    const why = backup.busy ? 'Backing up now...' : ok ? '' : backup.error || `${backup.pending} change(s) waiting to back up.`;
    line = [last, why].filter(Boolean).join(' · ');
  } else {
    const file = meta.fileBackupAt;
    ok = file && file >= (meta.changedAt || 0);
    head = ok ? '✓ Saved on phone and downloaded to a file' : '⚠ Saved on phone only';
    line = file ? `Last file backup: ${niceTime(file)}` : 'No backup yet. Tap to make one.';
  }
  return h('button', { class: `status ${ok ? 'ok' : ''}`, type: 'button', onclick: () => go('#/backup') },
    h('b', {}, head), h('span', {}, line));
}

const redrawStatus = () => { if (!locked) document.querySelector('.status')?.replaceWith(status()); };

async function readBackupState() {
  if (!user) return;
  const state = (await db.getMeta(stateKey(user.uid))) || {};
  backup.lastAt = state.lastAt || 0;
  backup.pending = pendingRecords(records, state.pushed).length;
}

function queueSync(delay = 2000) {
  clearTimeout(backup.timer);
  if (user && backup.ready) backup.timer = setTimeout(sync, delay);
}

async function sync() {
  if (!user || !backup.ready) return;
  if (!navigator.onLine) { backup.error = 'Waiting for internet.'; redrawStatus(); return; }
  if (backup.busy) { backup.again = true; return; }
  backup.busy = true;
  backup.error = '';
  redrawStatus();
  let received = 0;
  try {
    received = await syncOnce({ db, remote: cloud, uid: user.uid });
  } catch (err) {
    backup.error = cloud.explain(err);
  }
  records = await db.allRecords();
  await readBackupState();
  backup.busy = false;
  refresh(received);
  if (backup.again) { backup.again = false; queueSync(); }
}

// Redraw after cloud changes, but never wipe a form being filled in.
function refresh(received) {
  if (locked || document.querySelector('dialog')) return;
  const route = location.hash.replace(/^#\/?/, '');
  if (route === 'backup' || (received && ['', 'fields', 'seasons', 'costs', 'more'].includes(route))) render();
  else redrawStatus();
}

async function onUser(next) {
  if (next && meta.owner && meta.owner.uid !== next.uid && records.length) {
    const yes = await ask(`The records on this phone belong to ${meta.owner.email}. Copy them into ${next.email}?`, 'Yes, copy them', true);
    if (!yes) { await cloud.signOut(); return; }
  }
  user = next;
  backup.error = '';
  if (user) {
    meta.owner = user;
    await db.setMeta('owner', user);
    await readBackupState();
    queueSync(0);
  }
  refresh(0);
  if (location.hash === '#/backup') render();
}

async function signIn() {
  try { await cloud.signIn(); }
  catch (err) { await ask(cloud.explain(err), 'OK'); }
}

async function signOut() {
  const warn = backup.pending ? ` ${backup.pending} change(s) are NOT backed up yet.` : '';
  if (!await ask(`Sign out? Records stay on this phone, but backup stops.${warn}`, 'Yes, sign out')) return;
  await cloud.signOut();
}

// ---------- PIN lock ----------

const pinBox = label => h('input', { type: 'password', inputmode: 'numeric', autocomplete: 'off', maxlength: 8, 'aria-label': label });

function lockScreen() {
  const pin = pinBox('PIN');
  return [
    title('🔒 Locked'),
    form(async () => {
      const wait = Math.ceil(((meta.pinWaitUntil || 0) - Date.now()) / 1000);
      if (wait > 0) throw new Error(`Too many wrong tries. Wait ${wait} seconds.`);
      if (!await checkPin(pin.value, meta.pin)) {
        meta.pinFails = (meta.pinFails || 0) + 1;
        if (meta.pinFails >= 5) meta.pinWaitUntil = Date.now() + 30000;
        await db.setMeta('pinFails', meta.pinFails);
        await db.setMeta('pinWaitUntil', meta.pinWaitUntil || 0);
        pin.value = '';
        throw new Error('Wrong PIN.');
      }
      await unlock();
    }, '🔓 Open', field('Type your PIN', pin)),
    button('❓ Forgot PIN', forgotPin)
  ];
}

async function unlock() {
  locked = false;
  meta.pinFails = 0;
  await db.setMeta('pinFails', 0);
  render();
}

async function forgotPin() {
  if (!user || !navigator.onLine) {
    await ask(user ? 'Turn on internet, then try again.' : 'You need to have signed in with Google before to reset the PIN.', 'OK');
    return;
  }
  try { await cloud.confirmOwner(); }
  catch (err) { await ask(cloud.explain(err), 'OK'); return; }
  meta.pin = null;
  await db.setMeta('pin', null);
  await unlock();
  toast('PIN removed. You can set a new one.');
}

function pinScreen() {
  const old = pinBox('Current PIN');
  const one = pinBox('New PIN');
  const two = pinBox('Type new PIN again');
  const checkOld = async () => {
    if (meta.pin && !await checkPin(old.value, meta.pin)) throw new Error('Current PIN is wrong.');
  };
  return [
    backButton('#/backup'), title('PIN Lock'),
    card(h('p', {}, 'The PIN stops others opening this app. Keep your phone screen lock on too.'),
      !user ? h('p', { class: 'owe' }, 'You are not signed in. If you forget the PIN, you cannot reset it. Sign in first.') : null),
    form(async () => {
      await checkOld();
      if (!/^\d{4,8}$/.test(one.value)) throw new Error('The PIN must be 4 to 8 numbers.');
      if (one.value !== two.value) throw new Error('The two new PINs are not the same.');
      meta.pin = await makePin(one.value);
      await db.setMeta('pin', meta.pin);
      toast('PIN saved');
      go('#/backup');
    }, '✓ Save PIN',
      meta.pin ? field('Current PIN', old) : null, field('New PIN (4 to 8 numbers)', one), field('Type new PIN again', two)),
    meta.pin ? button('🔓 Remove PIN', async () => {
      try { await checkOld(); } catch { await ask('Type your current PIN first.', 'OK'); return; }
      meta.pin = null;
      await db.setMeta('pin', null);
      toast('PIN removed');
      go('#/backup');
    }) : null
  ];
}

// ---------- screens ----------

const SOON = {
  sale: ['Add Sale', 3], workers: ['Workers', 3], stock: ['Stock', 4], diary: ['Diary', 5], reports: ['Reports', 6],
  money: ['Money, Loans and Debts', 3], land: ['Land and Rent', 3], seeds: ['Seeds', 4],
  reminders: ['Reminders', 5], budget: ['Season Budget', 6]
};

function tile(icon, label, path, soon) {
  return h('button', { class: `tile ${soon ? 'later' : ''}`, type: 'button', onclick: () => go(path) },
    h('span', { class: 'icon', 'aria-hidden': 'true' }, icon), h('span', {}, label),
    soon ? h('small', {}, 'Coming soon') : null);
}

function homeScreen() {
  const s = settings();
  const start = !live('season').length
    ? card(h('b', {}, 'Start here, step 1'), h('p', {}, 'Add your season.'), button('＋ Add Season', () => go('#/season/new'), 'primary'))
    : !live('field').length
      ? card(h('b', {}, 'Start here, step 2'), h('p', {}, 'Add your first field.'), button('＋ Add Field', () => go('#/field/new'), 'primary'))
      : null;
  return [
    title(s.farmName),
    status(),
    start,
    h('div', { class: 'tiles' },
      tile('＋', 'Add Cost', '#/cost/new'),
      tile('💵', 'Add Sale', '#/soon/sale', true),
      tile('🗺️', 'My Fields', '#/fields'),
      tile('👥', 'Workers', '#/soon/workers', true),
      tile('📦', 'Stock', '#/soon/stock', true),
      tile('📔', 'Diary', '#/soon/diary', true),
      tile('📊', 'Reports', '#/soon/reports', true),
      tile('☁️', 'Backup', '#/backup')),
    button('☰ More', () => go('#/more'))
  ];
}

function soonScreen(key) {
  const [name, stage] = SOON[key] || ['This part', 'a later'];
  return [backButton('#/'), title(name), card(h('p', {}, `This part is not built yet. It comes in Stage ${stage}.`))];
}

function moreScreen() {
  return [
    backButton('#/'), title('More'),
    button('📋 All Costs and Search', () => go('#/costs'), 'row'),
    button('📅 Seasons', () => go('#/seasons'), 'row'),
    button('⚙️ Settings', () => go('#/settings'), 'row'),
    button('❓ Help', () => { location.href = './guide.html'; }, 'row'),
    Object.entries(SOON).filter(([k]) => ['money', 'land', 'seeds', 'reminders', 'budget'].includes(k))
      .map(([k, [name]]) => button(`⏳ ${name} (coming soon)`, () => go(`#/soon/${k}`), 'row later'))
  ];
}

async function remove(record, what, backTo, blockedReason) {
  if (blockedReason) { await ask(blockedReason, 'OK'); return; }
  if (!await ask(`Delete ${what}? This cannot be undone.`, '🗑 Yes, delete', true)) return;
  await save({ ...record, deleted: true });
  toast('Deleted');
  if (location.hash === backTo) render(); else go(backTo);
}

const costsUsing = test => live('cost').filter(test).length;

function fieldsScreen() {
  return [
    backButton('#/'), title('My Fields'),
    searchList(live('field').sort(byName), f => `${f.name} ${f.location} ${f.soil} ${f.water}`, f => card(
      h('h2', {}, f.name),
      h('p', {}, [f.location, f.acres ? `${f.acres} acres` : ''].filter(Boolean).join(' · ')),
      h('p', {}, [f.soil && `Soil: ${f.soil}`, f.water && `Water: ${f.water}`].filter(Boolean).join(' · ')),
      h('div', { class: 'actions' },
        button('📂 Open', () => go(`#/field/${f.id}`)),
        button('✎ Edit', () => go(`#/field/${f.id}/edit`)),
        button('🗑 Delete', () => {
          const n = costsUsing(c => costForFieldExists(c, f.id));
          remove(f, `the field "${f.name}"`, '#/fields', n && `"${f.name}" has ${n} cost record(s). Delete or move those costs first.`);
        }))
    ), 'Search fields'),
    button('＋ Add Field', () => go('#/field/new'), 'primary'),
    button('📅 Seasons', () => go('#/seasons'))
  ];
}
const costForFieldExists = (c, id) => (c.splits || []).some(s => s.fieldId === id);

function fieldScreen(id) {
  const f = byId(id);
  if (!f) return fieldsScreen();
  const costs = live('cost').filter(c => costForFieldExists(c, id));
  const seasons = live('season').filter(s => costs.some(c => c.seasonId === s.id));
  return [
    backButton('#/fields'), title(f.name),
    card(h('p', {}, `Location: ${f.location || '-'}`), h('p', {}, `Size: ${f.acres ?? '-'} acres`),
      h('p', {}, `Soil: ${f.soil || '-'}`), h('p', {}, `Water: ${f.water || '-'}`)),
    card(h('h2', {}, 'Costs for this field'),
      seasons.length ? seasons.map(s => h('p', { class: 'line' }, h('span', {}, s.name),
        h('b', {}, cash(costs.filter(c => c.seasonId === s.id).reduce((a, c) => a + costForField(c, id), 0)))))
        : h('p', {}, 'No costs yet.')),
    button('➕ Add Cost to this Field', () => go(`#/cost/new/${id}`), 'primary')
  ];
}

function fieldForm(id) {
  const f = id ? byId(id) : {};
  if (!f) return fieldsScreen();
  const name = input(f.name, { placeholder: 'e.g. Swamp field' });
  const place = input(f.location);
  const acres = numberInput(f.acres);
  const soil = select([['', 'Choose...'], ...['Clay', 'Loam', 'Sandy loam', 'Black swamp soil', 'Sandy', 'Other', 'Not sure'].map(x => [x, x])], f.soil || '');
  const water = select([['', 'Choose...'], ...['Rain fed', 'Swamp', 'River or stream', 'Irrigation scheme', 'Pump', 'Well or borehole', 'Other'].map(x => [x, x])], f.water || '');
  return [
    backButton('#/fields'), title(id ? 'Edit Field' : 'Add Field'),
    form(async () => {
      const size = readNumber(acres, 'Size in acres', true);
      if (size <= 0) throw new Error('Size in acres must be more than 0.');
      await save({ ...f, id: id || db.newId(), type: 'field', name: need(name, 'Field name'), location: place.value.trim(), acres: size, soil: soil.value, water: water.value });
      toast('Field saved');
      go('#/fields');
    }, '✓ Save Field',
      field('Field name', name), field('Location', place), field('Size in acres', acres),
      field('Soil type', soil), field('Water source', water))
  ];
}

function seasonsScreen() {
  const seasons = live('season').sort((a, b) => (b.start || '').localeCompare(a.start || ''));
  return [
    backButton('#/'), title('Seasons'),
    searchList(seasons, s => s.name, s => card(
      h('h2', {}, s.name),
      h('p', {}, `${niceDate(s.start) || '?'} to ${niceDate(s.end) || 'still going'}`),
      h('p', {}, `Costs: ${cash(live('cost').filter(c => c.seasonId === s.id).reduce((a, c) => a + c.total, 0))}`),
      h('div', { class: 'actions' },
        button('✎ Edit', () => go(`#/season/${s.id}/edit`)),
        button('🗑 Delete', () => {
          const n = costsUsing(c => c.seasonId === s.id);
          remove(s, `the season "${s.name}"`, '#/seasons', n && `"${s.name}" has ${n} cost record(s). Delete or move those costs first.`);
        }))
    ), 'Search seasons'),
    button('＋ Add Season', () => go('#/season/new'), 'primary')
  ];
}

function seasonForm(id) {
  const s = id ? byId(id) : {};
  if (!s) return seasonsScreen();
  const name = input(s.name, { placeholder: 'e.g. First season 2027' });
  const start = h('input', { type: 'date', value: s.start ?? today() });
  const end = h('input', { type: 'date', value: s.end ?? '' });
  return [
    backButton('#/seasons'), title(id ? 'Edit Season' : 'Add Season'),
    form(async () => {
      if (start.value && end.value && end.value < start.value) throw new Error('The end date is before the start date.');
      await save({ ...s, id: id || db.newId(), type: 'season', name: need(name, 'Season name'), start: start.value, end: end.value });
      toast('Season saved');
      go(live('field').length ? '#/seasons' : '#/');
    }, '✓ Save Season',
      field('Season name', name), field('Start date', start), field('End date (can be empty)', end))
  ];
}

function costForm(id, presetField) {
  const c = id ? byId(id) : {};
  if (!c) return costsScreen();
  const s = settings();
  const seasons = live('season').sort((a, b) => (b.start || '').localeCompare(a.start || ''));
  const fields = live('field').sort(byName);
  if (!seasons.length || !fields.length) {
    return [backButton('#/'), title('Add Cost'),
      card(h('p', {}, 'First add a season and a field. Every cost belongs to them.'),
        !seasons.length ? button('＋ Add Season', () => go('#/season/new'), 'primary') : button('＋ Add Field', () => go('#/field/new'), 'primary'))];
  }
  const shared = id ? c.splitMode !== 'one' : false;
  const withCurrent = (list, v) => (v && !list.includes(v) ? [...list, v] : list);

  const date = h('input', { type: 'date', value: c.date || today() });
  const season = select(seasons.map(x => [x.id, x.name]), c.seasonId || meta.lastSeason || seasons[0].id);
  if (!season.value) season.value = seasons[0].id;
  const where = select([...fields.map(f => [f.id, f.name]), ...(fields.length > 1 ? [['shared', 'Shared between fields']] : [])],
    shared ? 'shared' : (c.splits?.[0]?.fieldId || presetField || fields[0].id));
  if (!where.value) where.value = fields[0].id;
  const kind = select([['', 'Choose...'], ...withCurrent(s.costTypes, c.costType).map(x => [x, x])], c.costType || '');
  const qty = numberInput(c.quantity, { placeholder: 'Empty = one payment' });
  const unit = select([['', '-'], ...withCurrent(s.units, c.unit).map(x => [x, x])], c.unit || '');
  const price = numberInput(c.unitPrice, { placeholder: 'Type price' });
  const paid = numberInput(c.paid, {});
  const payee = input(c.payee, { placeholder: 'Can be empty' });
  const wait = numberInput(c.waitDays, { placeholder: 'Sprays and chemicals' });
  const note = input(c.note, { placeholder: 'Can be empty' });
  const totalLine = h('div', { class: 'total', 'aria-live': 'polite' });

  // Split between fields
  const mode = select([['acres', 'By size in acres'], ['equal', 'Equal parts'], ['custom', 'I type each amount']],
    shared ? c.splitMode : 'acres');
  const rows = fields.map(f => ({
    f,
    tick: h('input', { type: 'checkbox', checked: shared ? costForFieldExists(c, f.id) : true }),
    amount: numberInput(shared && costForFieldExists(c, f.id) ? costForField(c, f.id) : '', { 'aria-label': `Amount for ${f.name}` }),
    show: h('b', {})
  }));
  const splitBox = h('fieldset', {}, h('legend', {}, 'Share this cost'),
    field('How to share', mode),
    rows.map(r => h('div', { class: 'split' }, h('label', { class: 'tick' }, r.tick, h('span', {}, r.f.name)), r.amount, r.show)));

  let paidTouched = Boolean(id) && c.paid !== c.total;
  const total = () => {
    const q = parseNumber(qty.value);
    const p = parseNumber(price.value);
    return Number.isNaN(q) || Number.isNaN(p) ? NaN : costTotal(q, p);
  };
  const update = () => {
    const t = total();
    totalLine.textContent = Number.isNaN(t) ? 'Total: check the numbers' : `Total: ${cash(t)}`;
    if (!paidTouched) paid.value = Number.isNaN(t) || !price.value ? '' : String(t);
    splitBox.hidden = where.value !== 'shared';
    const chosen = rows.filter(r => r.tick.checked);
    const parts = splitAmount(Number.isNaN(t) ? 0 : t, chosen.map(r => r.f), mode.value);
    for (const r of rows) {
      const custom = mode.value === 'custom';
      r.amount.hidden = !custom || !r.tick.checked;
      r.show.hidden = custom || !r.tick.checked;
      r.show.textContent = cash(parts.find(p => p.fieldId === r.f.id)?.amount || 0);
    }
  };
  paid.addEventListener('input', () => { paidTouched = true; });
  [qty, price, where, mode, ...rows.map(r => r.tick)].forEach(el => {
    el.addEventListener('input', update);
    el.addEventListener('change', update);
  });
  update();

  return [
    backButton(id ? '#/costs' : '#/'), title(id ? 'Edit Cost' : 'Add Cost'),
    form(async () => {
      const t = (readNumber(qty, 'Quantity'), readNumber(price, 'Price per unit', true), total());
      if (!date.value) throw new Error('Please fill in: Date.');
      const costType = need(kind, 'Cost type');
      if (t <= 0) throw new Error('The total must be more than 0.');
      const paidNow = readNumber(paid, 'Paid now') ?? 0;
      if (paidNow > t) throw new Error('Paid now is more than the total.');

      let splits, splitMode;
      if (where.value !== 'shared') {
        splitMode = 'one';
        splits = [{ fieldId: where.value, amount: t }];
      } else {
        const chosen = rows.filter(r => r.tick.checked);
        if (!chosen.length) throw new Error('Tick at least one field.');
        splitMode = mode.value;
        if (splitMode === 'custom') {
          splits = chosen.map(r => ({ fieldId: r.f.id, amount: readNumber(r.amount, r.f.name, true) }));
          const sum = round2(splits.reduce((a, x) => a + x.amount, 0));
          if (sum !== t) throw new Error(`The field amounts add up to ${cash(sum)}, but the total is ${cash(t)}.`);
        } else splits = splitAmount(t, chosen.map(r => r.f), splitMode);
      }

      await save({
        ...c, id: id || db.newId(), type: 'cost', date: date.value, seasonId: season.value, splitMode, splits, costType,
        quantity: parseNumber(qty.value), unit: unit.value, unitPrice: parseNumber(price.value), total: t, paid: paidNow,
        payee: payee.value.trim(), waitDays: readNumber(wait, 'Waiting days'), note: note.value.trim()
      });
      await db.setMeta('lastSeason', season.value);
      meta.lastSeason = season.value;
      toast(`Cost saved: ${cash(t)}`);
      go('#/costs');
    }, '✓ Save Cost',
      field('Date', date), field('Season', season), field('Field', where), splitBox,
      field('Cost type', kind),
      h('div', { class: 'two' }, field('Quantity', qty), field('Unit', unit)),
      field(`Price per unit (${s.currency})`, price),
      totalLine,
      field('Paid now (change it if you still owe)', paid),
      field('Paid to / owed to', payee),
      field('Days to wait before harvest', wait),
      field('Note', note))
  ];
}

function costsScreen() {
  const costs = live('cost').sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
  const seasonName = c => byId(c.seasonId)?.name || 'No season';
  const fieldNames = c => (c.splits || []).map(s => byId(s.fieldId)?.name || 'Removed field').join(', ');
  return [
    backButton('#/'), title('All Costs'),
    searchList(costs,
      c => `${c.costType} ${c.note} ${c.payee} ${seasonName(c)} ${fieldNames(c)} ${niceDate(c.date)}`,
      c => card(
        h('p', { class: 'line' }, h('b', {}, c.costType), h('b', {}, cash(c.total))),
        h('p', {}, `${niceDate(c.date)} · ${seasonName(c)}`),
        h('p', {}, `Field: ${fieldNames(c)}`),
        c.quantity !== null ? h('p', {}, `${c.quantity} ${c.unit} × ${cash(c.unitPrice)}`) : null,
        owedOn(c) ? h('p', { class: 'owe' }, `You still owe ${cash(owedOn(c))}${c.payee ? ` to ${c.payee}` : ''}`) : null,
        c.waitDays ? h('p', {}, `Wait ${c.waitDays} days before harvest`) : null,
        c.note ? h('p', {}, c.note) : null,
        h('div', { class: 'actions' },
          button('✎ Edit', () => go(`#/cost/${c.id}/edit`)),
          button('🗑 Delete', () => remove(c, `the ${c.costType} cost of ${cash(c.total)}`, '#/costs')))
      ),
      'Search costs',
      found => [h('div', {}, `Total: ${cash(found.reduce((a, c) => a + c.total, 0))}`),
        h('div', { class: 'owe' }, `Still owed: ${cash(found.reduce((a, c) => a + owedOn(c), 0))}`)]),
    button('➕ Add Cost', () => go('#/cost/new'), 'primary')
  ];
}

async function writeSettings(change) {
  await save({ ...settings(), ...change });
}

function listEditor(key, heading, addLabel) {
  const items = settings()[key];
  const box = input('', { 'aria-label': addLabel, placeholder: addLabel });
  const add = async () => {
    const v = box.value.trim();
    if (!v) return;
    if (items.some(x => x.toLowerCase() === v.toLowerCase())) { toast('That is already in the list'); return; }
    await writeSettings({ [key]: [...items, v] });
    toast(`Added: ${v}`);
    render();
  };
  return card(h('h2', {}, heading), box, button(`＋ ${addLabel}`, add, 'primary'),
    h('details', {}, h('summary', {}, `Show all (${items.length})`),
      items.map(x => h('div', { class: 'item' }, h('span', {}, x), button('✖ Remove', async () => {
        if (!await ask(`Remove "${x}" from the list? Old records keep it.`, 'Yes, remove', true)) return;
        await writeSettings({ [key]: settings()[key].filter(y => y !== x) });
        render();
      })))));
}

function settingsScreen() {
  const s = settings();
  const farm = input(s.farmName);
  const place = input(s.farmLocation);
  const currency = input(s.currency, { maxlength: 6 });
  return [
    backButton('#/more'), title('Settings'),
    form(async () => {
      await writeSettings({ farmName: need(farm, 'Farm name'), farmLocation: place.value.trim(), currency: need(currency, 'Currency') });
      toast('Settings saved');
    }, '✓ Save Settings',
      field('Farm name', farm), field('Farm location', place), field('Currency', currency),
      h('p', {}, 'Changing the currency changes the label only. Amounts are not converted.')),
    listEditor('costTypes', 'My cost types', 'Add cost type'),
    listEditor('units', 'My units', 'Add unit'),
    h('p', { class: 'small' }, `App version ${APP_VERSION}`)
  ];
}

async function downloadData() {
  const data = makeBackup(await db.allRecords());
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }));
  const stamp = new Date().toTimeString().slice(0, 5).replace(':', '');
  const link = h('a', { href: url, download: `rice-farm-backup-${today()}-${stamp}.json` });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  meta.fileBackupAt = Date.now();
  await db.setMeta('fileBackupAt', meta.fileBackupAt);
  render();
  toast('Backup file is in your Downloads folder');
}

async function restoreFile(file) {
  try {
    const data = readBackup(await file.text());
    const n = countRecords(data.records);
    if (!await ask(`This file has ${n.season} season(s), ${n.field} field(s) and ${n.cost} cost(s). Add them to this phone? Nothing already here will be removed.`, '⬆ Yes, restore')) return;
    const writes = mergeRecords(await db.allRecords(), data.records);
    await db.putMany(writes);
    records = await db.allRecords();
    meta.changedAt = Date.now();
    await db.setMeta('changedAt', meta.changedAt);
    await readBackupState();
    queueSync(0);
    render();
    toast(writes.length ? 'Your records are restored' : 'Everything in this file is already here');
  } catch (err) {
    await ask(err.message || 'Could not restore this file.', 'OK');
  }
}

function backupScreen() {
  const picker = h('input', { type: 'file', accept: '.json,application/json', hidden: true, id: 'restore-file' });
  picker.addEventListener('change', async () => {
    if (picker.files[0]) await restoreFile(picker.files[0]);
    picker.value = '';
  });
  const n = countRecords(records);
  const safe = h('p', {}, '');
  navigator.storage?.persisted?.().then(yes => {
    safe.textContent = yes ? 'Phone storage is protected from automatic clean-up.' : 'Tip: install the app so the phone is less likely to clear its data.';
  });
  const account = !cloud.isSetUp()
    ? card(h('p', {}, 'Google backup is not set up yet. Open Help, part G.'), button('❓ Open Help', () => { location.href = './guide.html#cloud'; }))
    : !backup.ready
      ? card(h('p', {}, 'Google backup could not start. Close the app and open it again.'))
      : user
        ? card(h('p', {}, `Signed in as ${user.email}`), button('☁ Back Up Now', sync, 'primary'), button('Sign Out', signOut))
        : button('Sign in with Google', signIn, 'primary');
  return [
    backButton('#/'), title('Backup'), status(), account,
    card(h('p', {}, `On this phone: ${n.season} season(s), ${n.field} field(s), ${n.cost} cost(s).`), safe,
      meta.fileBackupAt ? h('p', {}, `Last file download: ${niceTime(meta.fileBackupAt)}`) : null),
    button('⬇ Download My Data', downloadData),
    button('⬆ Restore from File', () => picker.click()), picker,
    button('🔒 PIN Lock', () => go('#/pin'))
  ];
}

// ---------- moving between screens ----------

function screenFor(hash) {
  const [a = '', b, c] = hash.replace(/^#\/?/, '').split('/');
  if (a === '') return homeScreen();
  if (a === 'fields') return fieldsScreen();
  if (a === 'field') return b === 'new' ? fieldForm() : c === 'edit' ? fieldForm(b) : fieldScreen(b);
  if (a === 'seasons') return seasonsScreen();
  if (a === 'season') return b === 'new' ? seasonForm() : seasonForm(b);
  if (a === 'costs') return costsScreen();
  if (a === 'cost') return b === 'new' ? costForm(null, c) : costForm(b);
  if (a === 'backup') return backupScreen();
  if (a === 'pin') return pinScreen();
  if (a === 'more') return moreScreen();
  if (a === 'settings') return settingsScreen();
  if (a === 'soon') return soonScreen(b);
  return homeScreen();
}

function render() {
  document.querySelectorAll('dialog').forEach(d => d.remove());
  main.replaceChildren(...[locked ? lockScreen() : screenFor(location.hash)].flat(Infinity).filter(Boolean));
}

// ---------- install and updates ----------

function banner(text, label, action) {
  const bar = document.getElementById('banner');
  bar.replaceChildren(h('span', {}, text), button(label, action, 'primary'), button('Later', () => { bar.hidden = true; }));
  bar.hidden = false;
}

window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  banner('Put this app on your home screen.', '📲 Install App', async () => {
    document.getElementById('banner').hidden = true;
    await e.prompt();
  });
});

async function startServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  let wanted = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (wanted) location.reload(); });
  const reg = await navigator.serviceWorker.register('./sw.js');
  const offer = worker => banner('A new version is ready. Your records stay.', '🔄 Update Now', () => {
    wanted = true;
    worker.postMessage('update');
  });
  if (reg.waiting && navigator.serviceWorker.controller) offer(reg.waiting);
  reg.addEventListener('updatefound', () => {
    const worker = reg.installing;
    worker.addEventListener('statechange', () => {
      if (worker.state === 'installed' && navigator.serviceWorker.controller) offer(worker);
    });
  });
}

async function start() {
  try {
    records = await db.allRecords();
    for (const key of ['changedAt', 'fileBackupAt', 'lastSeason', 'owner', 'pin', 'pinFails', 'pinWaitUntil']) meta[key] = await db.getMeta(key);
  } catch {
    main.textContent = 'This browser cannot save records. Open the app in Chrome, not in a private (Incognito) tab.';
    return;
  }
  locked = Boolean(meta.pin);
  window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });
  window.addEventListener('online', () => queueSync(0));
  let hiddenAt = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
    if (meta.pin && hiddenAt && Date.now() - hiddenAt > 60000) { locked = true; render(); }
    queueSync();
  });
  setInterval(() => { if (backup.pending || backup.error) queueSync(0); }, 300000);
  render();
  if (cloud.isSetUp()) {
    cloud.init(onUser).then(() => { backup.ready = true; queueSync(0); refresh(0); })
      .catch(err => { backup.error = cloud.explain(err); });
  }
  navigator.storage?.persist?.();
  startServiceWorker().catch(() => {});
}

start();
