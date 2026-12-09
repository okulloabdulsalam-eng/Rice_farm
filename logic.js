// Calculations and backup rules. No screen code here.

export const APP_VERSION = '6.1.0';

export const DEFAULT_SETTINGS = {
  id: 'settings',
  type: 'settings',
  farmName: 'My Rice Farm',
  farmLocation: '',
  currency: 'UGX',
  costTypes: [
    'Land rent', 'Seed', 'Slashing', 'Clearing', 'Digging', 'Ploughing (hand)',
    'Ploughing (ox)', 'Ploughing (tractor)', 'Harrowing', 'Levelling', 'Bunds',
    'Water channels', 'Nursery', 'Uprooting', 'Transplanting', 'Direct sowing',
    'Gap filling', 'Weeding', 'Fertilizer', 'Manure', 'Herbicide', 'Pesticide',
    'Fungicide', 'Irrigation', 'Water fees', 'Fuel', 'Bird scaring', 'Cutting',
    'Threshing', 'Winnowing', 'Drying', 'Tarpaulins', 'Bags', 'Loading',
    'Offloading', 'Storage', 'Milling', 'Transport', 'Tools', 'Equipment hire',
    'Repairs', "Workers' meals", 'Airtime', 'Mobile money charges', 'Permits',
    'Market fees', 'Cooperative fees', 'Insurance', 'Loan interest', 'Other'
  ],
  units: ['kg', 'bags', 'litres', 'acres', 'days', 'people', 'trips', 'pieces', 'job']
};

// Today in the phone's own time zone.
export function today(now = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

// Accepts "20,000" or "1.5". Empty gives null. Bad text gives NaN.
export function parseNumber(text) {
  const clean = String(text ?? '').replace(/[,\s]/g, '');
  if (clean === '') return null;
  return /^(\d+\.?\d*|\.\d+)$/.test(clean) ? Number(clean) : NaN;
}

export const round2 = n => Math.round((n + Number.EPSILON) * 100) / 100;

export function money(amount, currency) {
  return `${currency} ${round2(amount || 0).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

export const costTotal = (quantity, unitPrice) => round2((quantity ?? 1) * (unitPrice ?? 0));

// Share one amount between fields. The parts always add up to the total.
export function splitAmount(total, fields, mode) {
  if (!fields.length) return [];
  let weights = fields.map(f => (mode === 'acres' ? Number(f.acres) || 0 : 1));
  if (weights.reduce((a, b) => a + b, 0) === 0) weights = fields.map(() => 1);
  const sum = weights.reduce((a, b) => a + b, 0);
  const step = Number.isInteger(total) ? 1 : 100;
  const units = Math.round(total * step);
  const exact = weights.map(w => (units * w) / sum);
  const parts = exact.map(Math.floor);
  let left = units - parts.reduce((a, b) => a + b, 0);
  exact.map((x, i) => [x - parts[i], i])
    .sort((a, b) => b[0] - a[0])
    .forEach(([, i]) => { if (left > 0) { parts[i] += 1; left -= 1; } });
  return fields.map((f, i) => ({ fieldId: f.id, amount: parts[i] / step }));
}

// How much of a cost belongs to one field.
export const costForField = (cost, fieldId) =>
  (cost.splits || []).filter(s => s.fieldId === fieldId).reduce((a, s) => a + s.amount, 0);

export const owedOn = cost => round2(Math.max(0, (cost.total || 0) - (cost.paid || 0)));

export const METHODS = ['Cash', 'Mobile money'];

// Money paid: what was paid at the start plus later payments.
export const paidOn = (record, payments = []) =>
  round2((record.paid || 0) + payments.filter(p => p.refId === record.id && !p.deleted).reduce((a, p) => a + (p.amount || 0), 0));
export const balanceOn = (record, payments) => round2(Math.max(0, (record.total || 0) - paidOn(record, payments)));

// money > 0: you owe the worker. money < 0: the worker has an advance.
export function workerBalance(workerId, work, payments) {
  const jobs = work.filter(w => w.workerId === workerId && !w.deleted);
  const paidList = payments.filter(p => p.refId === workerId && !p.deleted);
  const total = (list, key) => round2(list.reduce((a, x) => a + (x[key] || 0), 0));
  const earned = total(jobs, 'total');
  const paid = total(paidList, 'amount');
  return { earned, paid, money: round2(earned - paid), rice: round2(Math.max(0, total(jobs, 'riceKg') - total(paidList, 'riceKg'))) };
}

// How much should be in cash and in mobile money.
export function moneyBalances(live) {
  const out = Object.fromEntries(METHODS.map(m => [m, 0]));
  const add = (method, amount) => {
    const key = method || METHODS[0];
    if (key in out) out[key] = round2(out[key] + amount);
  };
  live('sale').forEach(s => add(s.method, s.paid || 0));
  live('cost').forEach(c => add(c.method, -(c.paid || 0)));
  live('land').forEach(l => add(l.method, -(l.paid || 0)));
  live('loan').forEach(l => add(l.method, l.amount || 0));
  live('payment').forEach(p => add(p.method, (p.kind === 'sale' ? 1 : -1) * (p.amount || 0)));
  live('move').forEach(m => {
    if (m.from) add(m.from, -m.amount);
    if (m.to) add(m.to, m.amount);
  });
  return out;
}

export const RICE = ['Paddy', 'Milled rice', 'Bran', 'Husks'];

export const itemKey = (item, unit) => `${String(item).trim().toLowerCase()}|${unit}`;

// Kilograms in a sale, or null when it cannot be known.
export function saleKg(sale) {
  if (sale.unit === 'kg') return sale.quantity;
  if (sale.unit === 'bags' && sale.bagKg) return round2(sale.quantity * sale.bagKg);
  return null;
}

// Rice in store = harvest and milling, less sales, use and rice paid out.
export function riceStock(live) {
  const kg = Object.fromEntries(RICE.map(p => [p, 0]));
  let uncounted = 0;
  const add = (product, n) => { if (product in kg) kg[product] = round2(kg[product] + (n || 0)); };
  live('harvest').forEach(h => add('Paddy', h.kg));
  live('milling').forEach(m => {
    add('Paddy', -m.paddyKg);
    add('Milled rice', m.riceKg);
    add('Bran', m.branKg);
    add('Husks', m.huskKg);
  });
  live('riceuse').forEach(u => add(u.product, u.reason === 'Already in store' ? u.kg : -u.kg));
  live('sale').forEach(s => {
    const product = s.product === 'Seed' ? 'Paddy' : s.product;
    if (!(product in kg)) return;
    const n = saleKg(s);
    if (n === null) uncounted += 1; else add(product, -n);
  });
  live('payment').forEach(p => add(p.riceProduct || 'Paddy', -(p.riceKg || 0)));
  return { kg, uncounted };
}

// Inputs: bought (costs), added or saved, less used and planted.
export function inputStock(live) {
  const items = new Map();
  const add = (item, unit, n, side) => {
    if (!item || !n) return;
    const key = itemKey(item, unit);
    const row = items.get(key) || { key, item: item.trim(), unit, in: 0, out: 0, left: 0 };
    row[side] = round2(row[side] + n);
    row.left = round2(row.in - row.out);
    items.set(key, row);
  };
  live('cost').forEach(c => add(c.stockItem, c.unit, c.quantity, 'in'));
  live('stockin').forEach(r => add(r.item, r.unit, r.qty, 'in'));
  live('riceuse').forEach(r => add(r.item, r.unit, r.kg, 'in'));
  live('stockuse').forEach(r => add(r.item, r.unit, r.qty, 'out'));
  live('planting').forEach(r => add(r.item, r.unit, r.kg, 'out'));
  return [...items.values()].sort((a, b) => a.item.localeCompare(b.item));
}

export function addDays(iso, days) {
  const [y, m, d] = iso.split('-').map(Number);
  return today(new Date(y, m - 1, d + days));
}

// Sprays whose waiting period is not finished on the harvest date.
export function harvestWarnings(costs, seasonId, fieldIds, date) {
  if (!date) return [];
  return costs
    .filter(c => c.waitDays > 0 && c.seasonId === seasonId && (c.splits || []).some(s => fieldIds.includes(s.fieldId)))
    .map(c => ({ ...c, safe: addDays(c.date, c.waitDays) }))
    .filter(c => c.date <= date && date < c.safe);
}

// Starting examples only. The farmer can change every number.
export const DEFAULT_RULES = [
  { key: 'weed1', title: 'First weeding', days: 21 },
  { key: 'fert1', title: 'First fertilizer', days: 21 },
  { key: 'spray', title: 'Check pests and spray if needed', days: 30 },
  { key: 'weed2', title: 'Second weeding', days: 42 },
  { key: 'fert2', title: 'Second fertilizer', days: 45 }
];

export function reminderPlan(planting, seed, rules, todayIso) {
  const make = (key, title, date) => ({
    id: `rem-${planting.id}-${key}`, type: 'reminder', plantingId: planting.id, title, date,
    fieldId: planting.splits?.[0]?.fieldId || '', done: false, edited: false, note: ''
  });
  const out = rules.filter(r => r.days !== null && r.days !== undefined)
    .map(r => make(r.key, r.title, addDays(planting.date, r.days)));
  if (planting.date > todayIso) out.push(make('plant', planting.method, planting.date));
  if (seed?.days) out.push(make('harvest', 'Harvest', addDays(planting.nurseryDate || planting.date, seed.days)));
  return out;
}

export const dueList = reminders => reminders.filter(r => !r.done && !r.deleted).sort((a, b) => a.date.localeCompare(b.date));

const compact = iso => iso.replaceAll('-', '');

export function calendarLink(reminder) {
  const q = new URLSearchParams({
    action: 'TEMPLATE', text: reminder.title,
    dates: `${compact(reminder.date)}/${compact(addDays(reminder.date, 1))}`, details: reminder.note || 'Rice farm job'
  });
  return `https://calendar.google.com/calendar/render?${q}`;
}

export function icsFile(reminders, now = new Date()) {
  const clean = t => String(t).replace(/\\/g, '\\\\').replace(/([,;])/g, '\\$1').replace(/\r?\n/g, '\\n');
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const events = reminders.flatMap(r => [
    'BEGIN:VEVENT', `UID:${r.id}@rice-farm`, `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${compact(r.date)}`, `DTEND;VALUE=DATE:${compact(addDays(r.date, 1))}`,
    `SUMMARY:${clean(r.title)}`,
    'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${clean(r.title)}`, 'TRIGGER:PT7H', 'END:VALARM',
    'END:VEVENT'
  ]);
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Rice Farm//EN', ...events, 'END:VCALENDAR', ''].join('\r\n');
}

const KNOWN_TYPES = ['field', 'season', 'cost', 'sale', 'worker', 'work', 'land', 'loan', 'payment', 'move',
  'seed', 'planting', 'harvest', 'milling', 'riceuse', 'stockin', 'stockuse', 'diary', 'photo', 'reminder', 'budget'];

export function makeBackup(records, now = new Date()) {
  return { app: 'rice-farm', format: 1, appVersion: APP_VERSION, savedAt: now.toISOString(), records };
}

export function readBackup(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('This file is not a Rice Farm backup.'); }
  if (!data || data.app !== 'rice-farm' || !Array.isArray(data.records)) {
    throw new Error('This file is not a Rice Farm backup.');
  }
  const good = data.records.every(r => r && typeof r.id === 'string' && typeof r.type === 'string');
  if (!good) throw new Error('This backup file is damaged.');
  return data;
}

// Decide what to write when restoring. Restoring never removes a record.
export function mergeRecords(current, incoming, now = Date.now()) {
  const byId = new Map(current.map(r => [r.id, r]));
  const writes = [];
  for (const rec of incoming) {
    const mine = byId.get(rec.id);
    if (!mine) { writes.push(rec); continue; }
    if (rec.deleted && !mine.deleted) continue;
    if (mine.deleted && !rec.deleted) { writes.push({ ...rec, updatedAt: now }); continue; }
    const newer = (rec.updatedAt || 0) > (mine.updatedAt || 0);
    if (rec.type === 'settings') {
      const [main, other] = newer ? [rec, mine] : [mine, rec];
      writes.push({
        ...main,
        costTypes: [...new Set([...(main.costTypes || []), ...(other.costTypes || [])])],
        units: [...new Set([...(main.units || []), ...(other.units || [])])],
        updatedAt: now
      });
    } else if (newer) writes.push(rec);
  }
  return writes;
}

export function countRecords(records) {
  const out = Object.fromEntries(KNOWN_TYPES.map(t => [t, 0]));
  for (const r of records) if (!r.deleted && r.type in out) out[r.type] += 1;
  return out;
}

export const countText = n => `${n.season} season(s), ${n.field} field(s), ${n.cost} cost(s), ${n.sale} sale(s), ${n.worker} worker(s), ${n.harvest} harvest(s), ${n.diary} diary note(s), ${n.photo} photo(s)`;
