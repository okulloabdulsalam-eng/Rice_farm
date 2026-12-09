// All report arithmetic. No screen code here.
import { round2, splitAmount, costForField, balanceOn, paidOn, workerBalance } from './logic.js';

const sum = (list, of) => round2(list.reduce((a, x) => a + (of(x) || 0), 0));
const divide = (a, b) => (b > 0 ? round2(a / b) : null);

// The season a loan's interest belongs to: the one chosen, or the one running on that date.
export function loanSeason(loan, seasons) {
  if (loan.seasonId && seasons.some(s => s.id === loan.seasonId)) return loan.seasonId;
  return seasons
    .filter(s => s.start && s.start <= loan.date && (!s.end || loan.date <= s.end))
    .sort((a, b) => b.start.localeCompare(a.start))[0]?.id || '';
}

// Every cost from every part of the app, in one shape.
export function spending(live) {
  const seasons = live('season');
  const fields = live('field');
  const row = (r, kind, amountSplits, total, seasonId = r.seasonId) => ({ seasonId, kind, total, splits: amountSplits });
  return [
    ...live('cost').map(c => row(c, c.costType, c.splits, c.total)),
    ...live('work').map(w => row(w, w.task, w.splits, sum(w.splits || [], s => s.amount))),
    ...live('land').map(l => row(l, 'Land rent', l.splits, l.total)),
    ...live('loan').filter(l => l.total > l.amount).map(l => {
      const interest = round2(l.total - l.amount);
      return row(l, 'Loan interest', splitAmount(interest, fields, 'acres'), interest, loanSeason(l, seasons));
    })
  ].filter(r => r.total > 0);
}

// seasonId or fieldId empty means "all".
export function farmReport(live, { seasonId = '', fieldId = '' } = {}) {
  const inSeason = r => !seasonId || r.seasonId === seasonId;
  const inField = r => !fieldId || (r.splits || []).some(s => s.fieldId === fieldId);
  const share = r => (fieldId ? costForField(r, fieldId) : r.total);

  const costs = spending(live).filter(r => inSeason(r) && inField(r));
  const sales = live('sale').filter(r => inSeason(r) && inField(r));
  const harvests = live('harvest').filter(r => inSeason(r) && inField(r));
  const plantings = live('planting').filter(r => inSeason(r) && inField(r));
  const cost = sum(costs, share);
  const income = sum(sales, share);

  const byType = {};
  for (const r of costs) byType[r.kind] = round2((byType[r.kind] || 0) + share(r));

  // Money actually received so far, in the same proportion as the sale belongs here.
  const payments = live('payment');
  const received = sum(sales, s => (s.total ? paidOn(s, payments) * (share(s) / s.total) : 0));

  // Acres: each field counts once for every season it was used.
  const acresOf = id => Number(live('field').find(f => f.id === id)?.acres) || 0;
  const used = records => {
    const pairs = new Set();
    for (const r of records) {
      for (const s of r.splits || []) if (!fieldId || s.fieldId === fieldId) pairs.add(`${r.seasonId}|${s.fieldId}`);
    }
    return sum([...pairs], p => acresOf(p.split('|')[1]));
  };
  const acres = used([...costs, ...sales, ...harvests, ...plantings]);
  const harvestedAcres = used(harvests);
  const kg = sum(harvests, h => h.kg);
  const bags = sum(harvests, h => h.bags);

  // Rice that cannot be sold because it pays workers or the landlord.
  const workerRice = sum(live('work').filter(w => inSeason(w) && inField(w)),
    w => (w.riceKg || 0) * (fieldId ? 1 / w.splits.length : 1));
  const landIds = new Set(live('land').filter(l => inSeason(l) && inField(l)).map(l => l.id));
  const landRice = sum(payments.filter(p => landIds.has(p.refId)), p => p.riceKg);
  const riceOut = round2(workerRice + landRice);
  const sellable = round2(Math.max(0, kg - riceOut));

  const milled = live('milling').filter(inSeason);
  const millRate = sum(milled, m => m.paddyKg) ? sum(milled, m => m.riceKg) / sum(milled, m => m.paddyKg) : 0;

  return {
    cost, income, profit: round2(income - cost), received, byType, acres, harvestedAcres, kg, bags, riceOut, sellable,
    costPerAcre: divide(cost, acres),
    yieldPerAcre: divide(kg, harvestedAcres),
    costPerKg: divide(cost, kg),
    breakEven: divide(cost, sellable),
    breakEvenMilled: millRate ? divide(cost, sellable * millRate) : null,
    profitPerAcre: divide(round2(income - cost), acres)
  };
}

// A variety is only compared where it was the only one in that field and season.
export function varietyReport(live) {
  const places = new Map();
  for (const p of live('planting')) {
    const key = `${p.seasonId}|${p.splits?.[0]?.fieldId}`;
    if (!places.has(key)) places.set(key, []);
    places.get(key).push(p);
  }
  let mixed = 0;
  const rows = live('seed').map(seed => {
    const total = { name: seed.name, cost: 0, income: 0, kg: 0, acres: 0, harvestedAcres: 0, germination: [] };
    for (const [key, list] of places) {
      if (!list.some(p => p.seedId === seed.id)) continue;
      total.germination.push(...list.filter(p => p.seedId === seed.id && p.germination !== null && p.germination !== undefined).map(p => p.germination));
      if (list.some(p => p.seedId !== seed.id)) continue;
      const [seasonId, fieldId] = key.split('|');
      const r = farmReport(live, { seasonId, fieldId });
      for (const k of ['cost', 'income', 'kg', 'acres', 'harvestedAcres']) total[k] = round2(total[k] + r[k]);
    }
    return {
      name: seed.name, cost: total.cost, income: total.income, profit: round2(total.income - total.cost), kg: total.kg,
      costPerAcre: divide(total.cost, total.acres), yieldPerAcre: divide(total.kg, total.harvestedAcres),
      germination: total.germination.length ? round2(sum(total.germination, x => x) / total.germination.length) : null
    };
  });
  for (const list of places.values()) if (new Set(list.map(p => p.seedId)).size > 1) mixed += 1;
  return { rows, mixed };
}

export function budgetReport(live, seasonId) {
  const actual = farmReport(live, { seasonId }).byType;
  const planned = {};
  for (const b of live('budget').filter(b => b.seasonId === seasonId)) planned[b.costType] = b;
  const rows = [...new Set([...Object.keys(planned), ...Object.keys(actual)])].sort().map(type => ({
    type, record: planned[type] || null, budget: planned[type]?.amount || 0, actual: actual[type] || 0
  }));
  return { rows, budget: sum(rows, r => r.budget), actual: sum(rows, r => r.actual) };
}

export function owedReport(live) {
  const payments = live('payment');
  const open = (type, who) => live(type).map(r => ({ who: who(r), amount: balanceOn(r, payments) })).filter(x => x.amount > 0);
  const iOwe = [
    ...open('cost', c => `${c.payee || 'Supplier not named'} (${c.costType})`),
    ...open('land', l => `${l.landlord} (land rent)`),
    ...open('loan', l => `${l.lender} (loan)`),
    ...live('worker').map(w => ({
      who: `${w.name} (worker)`,
      amount: Math.max(0, workerBalance(w.id, live('work'), payments.filter(p => p.refId === w.id)).money)
    })).filter(x => x.amount > 0)
  ];
  const toMe = open('sale', s => `${s.buyer || 'Buyer'} (${s.product})`);
  return { iOwe, toMe, iOweTotal: sum(iOwe, x => x.amount), toMeTotal: sum(toMe, x => x.amount) };
}

// CSV that opens in Excel. Text starting with = + - @ is made harmless.
export function toCsv(rows) {
  const cell = v => {
    if (v === null || v === undefined) return '';
    if (typeof v === 'number') return String(v);
    let t = String(v);
    if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
    return /[",\n\r]/.test(t) ? `"${t.replaceAll('"', '""')}"` : t;
  };
  return `﻿${rows.map(r => r.map(cell).join(',')).join('\r\n')}\r\n`;
}

export function allRecordRows(live) {
  const name = id => live('season').find(s => s.id === id)?.name || '';
  const fields = r => (r.splits || []).map(s => live('field').find(f => f.id === s.fieldId)?.name || '').join('; ');
  const person = id => ['worker', 'sale', 'cost', 'land', 'loan'].flatMap(live).find(x => x.id === id);
  const payments = live('payment');
  const head = ['Record', 'Date', 'Season', 'Field', 'Item', 'Person', 'Quantity', 'Unit', 'Price', 'Total', 'Paid', 'Balance', 'Money', 'Note'];
  const row = (kind, r, o = {}) => [
    kind, o.date ?? r.date, name(r.seasonId), o.field ?? fields(r), o.item, o.person, o.qty, o.unit, o.price,
    o.total, o.paid, o.balance, o.method, o.note ?? r.note
  ];
  const trade = (r, extra) => ({ ...extra, total: r.total, paid: paidOn(r, payments), balance: balanceOn(r, payments) });
  const body = [
    ...live('cost').map(c => row('Cost', c, trade(c, { item: c.costType, person: c.payee, qty: c.quantity, unit: c.unit, price: c.unitPrice, method: c.method }))),
    ...live('sale').map(s => row('Sale', s, trade(s, { item: s.product, person: s.buyer, qty: s.quantity, unit: s.unit, price: s.unitPrice, method: s.method }))),
    ...live('work').map(w => row('Work', w, {
      item: w.task, person: person(w.workerId)?.name, qty: w.payType === 'rice' ? w.riceKg : w.quantity,
      unit: { day: 'days', job: 'jobs', rice: 'kg rice', family: 'family days' }[w.payType], price: w.rate, total: sum(w.splits || [], s => s.amount)
    })),
    ...live('land').map(l => row('Land', l, trade(l, { date: l.start, item: l.tenure, person: l.landlord }))),
    ...live('loan').map(l => row('Loan', l, trade(l, { item: `Received ${l.amount}`, person: l.lender, method: l.method }))),
    ...payments.map(p => {
      const r = person(p.refId);
      return row('Payment', p, {
        item: p.kind, person: r?.name || r?.buyer || r?.payee || r?.landlord || r?.lender || r?.costType,
        qty: p.riceKg || '', unit: p.riceKg ? 'kg rice' : '', total: p.amount, method: p.method
      });
    }),
    ...live('move').map(m => row('Money moved', m, { item: `${m.from || 'Outside'} to ${m.to || 'Outside'}`, total: m.amount })),
    ...live('planting').map(p => row('Planting', p, { item: live('seed').find(s => s.id === p.seedId)?.name, qty: p.kg, unit: 'kg' })),
    ...live('harvest').map(h => row('Harvest', h, { item: 'Paddy', qty: h.kg, unit: 'kg' })),
    ...live('milling').map(m => row('Milling', m, { item: `Milled rice ${m.riceKg} kg, bran ${m.branKg || 0}, husks ${m.huskKg || 0}`, qty: m.paddyKg, unit: 'kg paddy' })),
    ...live('riceuse').map(u => row('Rice', u, { item: `${u.reason}: ${u.product}`, qty: u.kg, unit: 'kg' })),
    ...live('stockin').map(u => row('Input added', u, { item: u.item, qty: u.qty, unit: u.unit })),
    ...live('stockuse').map(u => row('Input used', u, { item: u.item, qty: u.qty, unit: u.unit })),
    ...live('diary').map(d => row('Diary', d, { item: [d.kind, d.stage, d.rainMm ? `${d.rainMm} mm` : '', d.ph ? `pH ${d.ph}` : ''].filter(Boolean).join(', ') }))
  ].sort((a, b) => String(a[1] || '').localeCompare(String(b[1] || '')));
  return [head, ...body];
}
