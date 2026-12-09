// Screens and buttons.
import * as db from './db.js';
import * as cloud from './cloud.js';
import { syncOnce, pendingRecords, stateKey } from './sync.js';
import { makePin, checkPin } from './lock.js';
import { makeScreens } from './trade.js';
import { makeStockScreens } from './stock.js';
import { makeDiaryScreens } from './diary.js';
import { makeReportScreens } from './reports.js';
import {
  APP_VERSION, DEFAULT_SETTINGS, today, parseNumber, money, round2, costTotal,
  splitAmount, costForField, balanceOn, makeBackup, readBackup, mergeRecords, countRecords, countText, METHODS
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

const anyRecord = id => records.find(r => r.id === id);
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
  if (route === 'backup' || (received && ['', 'fields', 'seasons', 'costs', 'more', 'sales', 'workers', 'land', 'money', 'iowe', 'owed', 'seeds', 'stock', 'stocklog', 'diary', 'reminders', 'reports', 'compare', 'owing'].includes(route))) render();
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

// Remembers that the PIN was typed, until the app is fully closed.
const UNLOCKED = 'rice-farm-unlocked';
const wasUnlocked = () => { try { return sessionStorage.getItem(UNLOCKED) === meta.pin?.salt; } catch { return false; } };
const rememberUnlocked = () => { try { sessionStorage.setItem(UNLOCKED, meta.pin.salt); } catch { /* ask again next time */ } };
const forgetUnlocked = () => { try { sessionStorage.removeItem(UNLOCKED); } catch { /* nothing saved */ } };

function lockNow() {
  forgetUnlocked();
  locked = true;
  render();
}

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
  if (meta.pin) rememberUnlocked();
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
      rememberUnlocked();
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

function tile(icon, label, path) {
  return h('button', { class: 'tile', type: 'button', onclick: () => go(path) },
    h('span', { class: 'icon', 'aria-hidden': 'true' }, icon), h('span', {}, label));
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
    diary.nextJobCard(),
    h('div', { class: 'tiles' },
      tile('＋', 'Add Cost', '#/cost/new'),
      tile('💵', 'Add Sale', '#/sale/new'),
      tile('🗺️', 'My Fields', '#/fields'),
      tile('👥', 'Workers', '#/workers'),
      tile('📦', 'Stock', '#/stock'),
      tile('📔', 'Diary', '#/note/new'),
      tile('📊', 'Reports', '#/reports'),
      tile('☁️', 'Backup', '#/backup')),
    button('☰ More', () => go('#/more'))
  ];
}

function moreScreen() {
  return [
    backButton('#/'), title('More'),
    button('📋 All Costs and Search', () => go('#/costs'), 'row'),
    button('🧾 All Sales and Receipts', () => go('#/sales'), 'row'),
    button('💰 Money, Loans and Debts', () => go('#/money'), 'row'),
    button('🌍 Land and Rent', () => go('#/land'), 'row'),
    button('🌱 Seeds and Planting', () => go('#/seeds'), 'row'),
    button('⏰ Reminders', () => go('#/reminders'), 'row'),
    button('📅 Seasons', () => go('#/seasons'), 'row'),
    button('⚙️ Settings', () => go('#/settings'), 'row'),
    button('❓ Help', () => { location.href = './guide.html'; }, 'row'),
    button('🎯 Season Budget', () => go('#/budget'), 'row')
  ];
}

async function remove(record, what, backTo, blockedReason) {
  if (record.type === 'seed' && live('planting').some(p => p.seedId === record.id)) {
    blockedReason = 'This variety is in your planting records. Delete those first.';
  }
  if (blockedReason) { await ask(blockedReason, 'OK'); return; }
  const linked = [
    ...live('payment').filter(p => p.refId === record.id),
    ...live('photo').filter(p => p.diaryId === record.id),
    ...live('reminder').filter(r => r.plantingId === record.id && !r.done),
    ...live('budget').filter(b => b.seasonId === record.id)
  ];
  const also = linked.length
    ? ` Its linked ${[...new Set(linked.map(l => `${l.type}(s)`))].join(' and ')} (${linked.length}) will be deleted too.` : '';
  if (!await ask(`Delete ${what}?${also} This cannot be undone.`, '🗑 Yes, delete', true)) return;
  await save(...[record, ...linked].map(r => ({ ...r, deleted: true })));
  toast('Deleted');
  if (location.hash === backTo) render(); else go(backTo);
}

const SPENDING = ['cost', 'work', 'land'];
const using = test => [...SPENDING, 'sale', 'planting', 'harvest', 'milling', 'riceuse', 'stockuse', 'diary'].flatMap(live).filter(test).length;
// What one record is worth as a cost (rice paid to workers counts at the value you typed).
const spent = r => (r.splits || []).reduce((a, s) => a + s.amount, 0);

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
          const n = using(c => costForFieldExists(c, f.id));
          remove(f, `the field "${f.name}"`, '#/fields', n && `"${f.name}" has ${n} record(s). Delete or move those first.`);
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
  const costs = SPENDING.flatMap(live).filter(c => costForFieldExists(c, id));
  const sales = live('sale').filter(c => costForFieldExists(c, id));
  const seasons = live('season').filter(s => [...costs, ...sales].some(c => c.seasonId === s.id));
  const sumFor = (list, s) => cash(list.filter(c => c.seasonId === s.id).reduce((a, c) => a + costForField(c, id), 0));
  return [
    backButton('#/fields'), title(f.name),
    card(h('p', {}, `Location: ${f.location || '-'}`), h('p', {}, `Size: ${f.acres ?? '-'} acres`),
      h('p', {}, `Soil: ${f.soil || '-'}`), h('p', {}, `Water: ${f.water || '-'}`)),
    card(h('h2', {}, 'Money for this field'),
      seasons.length ? seasons.map(s => [h('b', {}, s.name),
        h('p', { class: 'line' }, h('span', {}, 'Costs, work and rent'), h('b', {}, sumFor(costs, s))),
        h('p', { class: 'line' }, h('span', {}, 'Sales'), h('b', {}, sumFor(sales, s)))])
        : h('p', {}, 'Nothing recorded yet.')),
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
      h('p', {}, `Costs: ${cash(SPENDING.flatMap(live).filter(c => c.seasonId === s.id).reduce((a, c) => a + spent(c), 0))}`),
      h('p', {}, `Sales: ${cash(live('sale').filter(c => c.seasonId === s.id).reduce((a, c) => a + c.total, 0))}`),
      h('div', { class: 'actions' },
        button('✎ Edit', () => go(`#/season/${s.id}/edit`)),
        button('🗑 Delete', () => {
          const n = using(c => c.seasonId === s.id);
          remove(s, `the season "${s.name}"`, '#/seasons', n && `"${s.name}" has ${n} record(s). Delete or move those first.`);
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

function seasonSelect(current) {
  const seasons = live('season').sort((a, b) => (b.start || '').localeCompare(a.start || ''));
  const el = select(seasons.map(x => [x.id, x.name]), current || meta.lastSeason || seasons[0]?.id);
  if (!el.value && seasons[0]) el.value = seasons[0].id;
  el.addEventListener('change', () => { meta.lastSeason = el.value; db.setMeta('lastSeason', el.value); });
  return el;
}

function needSetup(heading) {
  const noSeason = !live('season').length;
  if (!noSeason && live('field').length) return null;
  return [backButton('#/'), title(heading),
    card(h('p', {}, 'First add a season and a field.'),
      noSeason ? button('＋ Add Season', () => go('#/season/new'), 'primary') : button('＋ Add Field', () => go('#/field/new'), 'primary'))];
}

// Choose one field, or share between fields.
function fieldPicker(record, presetField, thing) {
  const fields = live('field').sort(byName);
  const shared = Boolean(record) && record.splitMode !== 'one';
  const where = select([...fields.map(f => [f.id, f.name]), ...(fields.length > 1 ? [['shared', 'Shared between fields']] : [])],
    shared ? 'shared' : (record?.splits?.[0]?.fieldId || presetField || fields[0].id));
  if (!where.value) where.value = fields[0].id;
  const mode = select([['acres', 'By size in acres'], ['equal', 'Equal parts'], ['custom', 'I type each amount']],
    shared ? record.splitMode : 'acres');
  const rows = fields.map(f => ({
    f,
    tick: h('input', { type: 'checkbox', checked: shared ? costForFieldExists(record, f.id) : true }),
    amount: numberInput(shared && costForFieldExists(record, f.id) ? costForField(record, f.id) : '', { 'aria-label': `Amount for ${f.name}` }),
    show: h('b', {})
  }));
  const splitBox = h('fieldset', {}, h('legend', {}, thing === 'use' ? 'Which fields?' : `Share this ${thing}`),
    field('How to share', mode),
    rows.map(r => h('div', { class: 'split' }, h('label', { class: 'tick' }, r.tick, h('span', {}, r.f.name)), r.amount, r.show)));

  return {
    parts: [field('Field', where), splitBox],
    fieldIds: () => (where.value === 'shared' ? rows.filter(r => r.tick.checked).map(r => r.f.id) : [where.value]),
    listen(fn) {
      [where, mode, ...rows.map(r => r.tick)].forEach(el => el.addEventListener('change', fn));
    },
    update(total) {
      splitBox.hidden = where.value !== 'shared';
      if (thing === 'use') {
        mode.parentElement.hidden = true;
        for (const r of rows) r.amount.hidden = r.show.hidden = true;
        return;
      }
      const parts = splitAmount(total, rows.filter(r => r.tick.checked).map(r => r.f), mode.value);
      for (const r of rows) {
        const custom = mode.value === 'custom';
        r.amount.hidden = !custom || !r.tick.checked;
        r.show.hidden = custom || !r.tick.checked;
        r.show.textContent = cash(parts.find(p => p.fieldId === r.f.id)?.amount || 0);
      }
    },
    read(total) {
      if (where.value !== 'shared') return { splitMode: 'one', splits: [{ fieldId: where.value, amount: total }] };
      const chosen = rows.filter(r => r.tick.checked);
      if (!chosen.length) throw new Error('Tick at least one field.');
      if (thing === 'use') return { splitMode: 'equal', splits: chosen.map(r => ({ fieldId: r.f.id, amount: 0 })) };
      if (mode.value !== 'custom') return { splitMode: mode.value, splits: splitAmount(total, chosen.map(r => r.f), mode.value) };
      const splits = chosen.map(r => ({ fieldId: r.f.id, amount: readNumber(r.amount, r.f.name, true) }));
      const sum = round2(splits.reduce((a, x) => a + x.amount, 0));
      if (sum !== total) throw new Error(`The field amounts add up to ${cash(sum)}, but the total is ${cash(total)}.`);
      return { splitMode: 'custom', splits };
    }
  };
}

const STOCK_TYPES = ['Seed', 'Fertilizer', 'Manure', 'Herbicide', 'Pesticide', 'Fungicide', 'Fuel', 'Bags', 'Tarpaulins'];

function costForm(id, presetField) {
  const forStock = presetField === 'stock';
  const c = id ? byId(id) : {};
  if (!c) return costsScreen();
  const s = settings();
  const blocked = needSetup(id ? 'Edit Cost' : 'Add Cost');
  if (blocked) return blocked;
  const withCurrent = (list, v) => (v && !list.includes(v) ? [...list, v] : list);
  const later = id ? live('payment').filter(p => p.refId === id).reduce((a, p) => a + p.amount, 0) : 0;

  const date = h('input', { type: 'date', value: c.date || today() });
  const season = seasonSelect(c.seasonId);
  const picker = fieldPicker(id ? c : null, forStock ? null : presetField, 'cost');
  const kind = select([['', 'Choose...'], ...withCurrent(s.costTypes, c.costType).map(x => [x, x])], c.costType || '');
  const qty = numberInput(c.quantity, { placeholder: 'Empty = one payment' });
  const unit = select([['', '-'], ...withCurrent(s.units, c.unit).map(x => [x, x])], c.unit || '');
  const price = numberInput(c.unitPrice, { placeholder: 'Type price' });
  const paid = numberInput(c.paid, {});
  const method = select(METHODS.map(m => [m, m]), c.method || METHODS[0]);
  const payee = input(c.payee, { placeholder: 'Can be empty' });
  const wait = numberInput(c.waitDays, { placeholder: 'Sprays and chemicals' });
  const note = input(c.note, { placeholder: 'Can be empty' });
  const totalLine = h('div', { class: 'total', 'aria-live': 'polite' });
  const toStock = h('input', { type: 'checkbox', checked: Boolean(c.stockItem) || forStock });
  const stockName = input(c.stockItem, { placeholder: 'e.g. Urea' });
  const stockTick = h('label', { class: 'tick' }, toStock, h('span', {}, 'Add to input stock'));
  const stockRow = field('Item name in stock', stockName);
  const showStock = () => { stockRow.hidden = !toStock.checked; };
  toStock.addEventListener('change', showStock);
  kind.addEventListener('change', () => {
    if (!id) toStock.checked = forStock || STOCK_TYPES.includes(kind.value);
    if (!stockName.value && STOCK_TYPES.includes(kind.value)) stockName.placeholder = kind.value;
    showStock();
  });
  showStock();

  let paidTouched = Boolean(id) && c.paid !== c.total;
  const total = () => {
    const q = parseNumber(qty.value);
    const p = parseNumber(price.value);
    return Number.isNaN(q) || Number.isNaN(p) ? NaN : costTotal(q, p);
  };
  const update = () => {
    const t = total();
    totalLine.textContent = Number.isNaN(t) ? 'Total: check the numbers' : `Total: ${cash(t)}${later ? ` (already paid later: ${cash(later)})` : ''}`;
    if (!paidTouched) paid.value = Number.isNaN(t) || !price.value ? '' : String(round2(Math.max(0, t - later)));
    picker.update(Number.isNaN(t) ? 0 : t);
  };
  paid.addEventListener('input', () => { paidTouched = true; });
  [qty, price].forEach(el => el.addEventListener('input', update));
  picker.listen(update);
  update();

  return [
    backButton(id ? '#/costs' : '#/'), title(id ? 'Edit Cost' : 'Add Cost'),
    form(async () => {
      const t = (readNumber(qty, 'Quantity'), readNumber(price, 'Price per unit', true), total());
      if (!date.value) throw new Error('Please fill in: Date.');
      const costType = need(kind, 'Cost type');
      if (t <= 0) throw new Error('The total must be more than 0.');
      const paidNow = readNumber(paid, 'Paid now') ?? 0;
      if (round2(paidNow + later) > t) throw new Error('Money paid is more than the total.');
      const bought = parseNumber(qty.value);
      // A single payment with no quantity cannot go into stock.
      if (toStock.checked && (forStock || stockName.value.trim()) && !(bought > 0 && unit.value)) {
        throw new Error('To add to stock, fill in Quantity and Unit.');
      }
      const stockItem = toStock.checked && bought > 0 && unit.value ? stockName.value.trim() || costType : '';
      await save({
        ...c, id: id || db.newId(), type: 'cost', stockItem, date: date.value, seasonId: season.value, ...picker.read(t), costType,
        quantity: parseNumber(qty.value), unit: unit.value, unitPrice: parseNumber(price.value), total: t, paid: paidNow,
        method: method.value, payee: payee.value.trim(), waitDays: readNumber(wait, 'Waiting days'), note: note.value.trim()
      });
      toast(`Cost saved: ${cash(t)}`);
      go(forStock ? '#/stock' : '#/costs');
    }, '✓ Save Cost',
      field('Date', date), field('Season', season), picker.parts,
      field('Cost type', kind),
      h('div', { class: 'two' }, field('Quantity', qty), field('Unit', unit)),
      field(`Price per unit (${s.currency})`, price),
      totalLine, stockTick, stockRow,
      field('Paid now (change it if you still owe)', paid),
      field('How paid', method),
      field('Paid to / owed to', payee),
      field('Days to wait before harvest', wait),
      field('Note', note))
  ];
}

const owedOn = c => balanceOn(c, live('payment'));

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
          owedOn(c) || live('payment').some(p => p.refId === c.id) ? button('💰 Payments', () => go(`#/pay/cost/${c.id}`)) : null,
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
  const data = makeBackup(await db.withData(await db.allRecords()));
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
    if (!await ask(`This file has ${countText(n)}. Add them to this phone? Nothing already here will be removed.`, '⬆ Yes, restore')) return;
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
    card(h('p', {}, `On this phone: ${countText(n)}.`), safe,
      n.photo ? h('p', {}, `Photos use about ${Math.max(1, Math.round(live('photo').reduce((a, p) => a + (p.bytes || 0), 0) / 1e6))} MB of the 1,000 MB free cloud space.`) : null,
      meta.fileBackupAt ? h('p', {}, `Last file download: ${niceTime(meta.fileBackupAt)}`) : null),
    button('⬇ Download My Data', downloadData),
    button('⬆ Restore from File', () => picker.click()), picker,
    button('🔒 PIN Lock', () => go('#/pin')),
    meta.pin ? button('🔐 Lock Now', lockNow) : null
  ];
}

// ---------- moving between screens ----------

const trade = makeScreens({
  h, db, save, toast, ask, go, cash, niceDate, live, byId, settings, byName, remove,
  button, backButton, title, card, input, numberInput, select, field, form, readNumber, need,
  searchList, fieldPicker, seasonSelect, needSetup
});
const diary = makeDiaryScreens({
  h, db, save, toast, ask, go, cash, niceDate, live, byId, anyRecord, settings, byName, remove, render: () => render(),
  button, backButton, title, card, input, numberInput, select, field, form, readNumber, need,
  searchList, seasonSelect, needSetup
});
const reports = makeReportScreens({
  h, db, save, toast, go, cash, live, byId, settings, byName, remove, render: () => render(),
  button, backButton, title, card, numberInput, select, field, form, readNumber, need
});
const stock = makeStockScreens({
  remindersFor: p => diary.remindersFor(p),
  h, db, save, toast, ask, go, cash, niceDate, live, byId, settings, byName, remove,
  button, backButton, title, card, input, numberInput, select, field, form, readNumber, need,
  searchList, fieldPicker, seasonSelect, needSetup
});

function screenFor(hash) {
  const [a = '', b, c] = hash.replace(/^#\/?/, '').split('/');
  if (a === '') return homeScreen();
  if (a === 'fields') return fieldsScreen();
  if (a === 'field') return b === 'new' ? fieldForm() : c === 'edit' ? fieldForm(b) : fieldScreen(b);
  if (a === 'seasons') return seasonsScreen();
  if (a === 'season') return b === 'new' ? seasonForm() : seasonForm(b);
  if (a === 'costs') return costsScreen();
  if (a === 'cost') return b === 'new' ? costForm(null, c) : costForm(b);
  if (a === 'sales') return trade.salesScreen();
  if (a === 'sale') return b === 'new' ? trade.saleForm() : trade.saleForm(b);
  if (a === 'receipt') return trade.receiptScreen(b);
  if (a === 'pay') return trade.payScreen(b, c);
  if (a === 'workers') return trade.workersScreen();
  if (a === 'worker') return trade.workerScreen(b);
  if (a === 'workerform') return trade.workerForm(b === 'new' ? null : b);
  if (a === 'work') return b === 'new' ? trade.workForm(null, c) : trade.workForm(b);
  if (a === 'land') return trade.landScreen();
  if (a === 'landform') return trade.landForm(b === 'new' ? null : b);
  if (a === 'money') return trade.moneyScreen();
  if (a === 'iowe') return trade.iOweScreen();
  if (a === 'owed') return trade.owedScreen();
  if (a === 'loanform') return trade.loanForm(b === 'new' ? null : b);
  if (a === 'move') return trade.moveScreen();
  const pick = b === 'new' ? null : b;
  if (a === 'seeds') return stock.seedsScreen();
  if (a === 'seed') return stock.seedForm(pick);
  if (a === 'planting') return stock.plantingForm(pick);
  if (a === 'stock') return stock.stockScreen();
  if (a === 'stocklog') return stock.stockLog();
  if (a === 'harvest') return stock.harvestForm(pick);
  if (a === 'milling') return stock.millingForm(pick);
  if (a === 'riceuse') return stock.riceUseForm(pick, false);
  if (a === 'riceadd') return stock.riceUseForm(pick, true);
  if (a === 'stockin') return stock.stockInForm(pick);
  if (a === 'stockuse') return stock.stockUseForm(pick);
  if (a === 'diary') return diary.diaryList();
  if (a === 'note') return diary.diaryForm(pick);
  if (a === 'reminders') return diary.remindersScreen();
  if (a === 'reminder') return diary.reminderForm(pick);
  if (a === 'rules') return diary.rulesScreen();
  if (a === 'reports') return reports.reportsScreen();
  if (a === 'budget') return reports.budgetScreen();
  if (a === 'compare') return reports.compareScreen();
  if (a === 'owing') return reports.owingScreen();
  if (a === 'backup') return backupScreen();
  if (a === 'pin') return pinScreen();
  if (a === 'more') return moreScreen();
  if (a === 'settings') return settingsScreen();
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
  locked = Boolean(meta.pin) && !wasUnlocked();
  window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });
  window.addEventListener('online', () => queueSync(0));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') queueSync();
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
