// Stage 3 screens: sales, payments, receipts, workers, land, loans and money.
import { today, parseNumber, round2, costTotal, balanceOn, paidOn, workerBalance, moneyBalances, METHODS, RICE } from './logic.js';

export function makeScreens(ui) {
  const {
    h, db, save, toast, ask, go, cash, niceDate, live, byId, settings, byName, remove,
    button, backButton, title, card, input, numberInput, select, field, form, readNumber, need,
    searchList, fieldPicker, seasonSelect, needSetup
  } = ui;

  const payments = () => live('payment');
  const owing = r => balanceOn(r, payments());
  const sum = (list, of) => round2(list.reduce((a, x) => a + (of(x) || 0), 0));
  const newestFirst = (a, b) => (b.date || '').localeCompare(a.date || '') || b.createdAt - a.createdAt;
  const methodSelect = value => select(METHODS.map(m => [m, m]), value || METHODS[0]);
  const dateBox = value => h('input', { type: 'date', value: value || today() });
  const needDate = el => { if (!el.value) throw new Error('Please fill in: Date.'); return el.value; };
  const seasonName = r => byId(r.seasonId)?.name || 'No season';
  const fieldNames = r => (r.splits || []).map(s => byId(s.fieldId)?.name || 'Removed field').join(', ');
  const actions = (...buttons) => h('div', { class: 'actions' }, ...buttons);
  const line = (left, right, cls) => h('p', { class: `line ${cls || ''}` }, h('span', {}, left), h('b', {}, right));
  const phoneLine = r => (r.phone ? h('p', {}, h('a', { href: `tel:${r.phone.replace(/[^\d+]/g, '')}` }, `📞 ${r.phone}`)) : null);
  const withCurrent = (list, v) => (v && !list.includes(v) ? [...list, v] : list);

  // ---------- sales ----------

  function saleForm(id) {
    const s = id ? byId(id) : {};
    if (!s) return salesScreen();
    const blocked = needSetup(id ? 'Edit Sale' : 'Add Sale');
    if (blocked) return blocked;
    const later = id ? sum(payments().filter(p => p.refId === id), p => p.amount) : 0;
    const date = dateBox(s.date);
    const season = seasonSelect(s.seasonId);
    const picker = fieldPicker(id ? s : null, null, 'sale');
    const product = select(withCurrent(['Paddy', 'Milled rice', 'Bran', 'Husks', 'Seed', 'Other'], s.product).map(x => [x, x]), s.product || 'Milled rice');
    const buyer = input(s.buyer, { placeholder: 'Name' });
    const phone = input(s.phone, { inputmode: 'tel' });
    const qty = numberInput(s.quantity);
    const unit = select(withCurrent(settings().units, s.unit).map(x => [x, x]), s.unit || 'kg');
    const bagKg = numberInput(s.bagKg, { placeholder: 'If you know it' });
    const bagRow = field('Kg in one bag', bagKg);
    const price = numberInput(s.unitPrice, { placeholder: 'Type price' });
    const paid = numberInput(s.paid);
    const method = methodSelect(s.method);
    const note = input(s.note, { placeholder: 'Can be empty' });
    const totalLine = h('div', { class: 'total', 'aria-live': 'polite' });

    let touched = Boolean(id);
    const total = () => {
      const q = parseNumber(qty.value);
      const p = parseNumber(price.value);
      return q === null || p === null || Number.isNaN(q) || Number.isNaN(p) ? 0 : costTotal(q, p);
    };
    const update = () => {
      const t = total();
      totalLine.textContent = `Total: ${cash(t)}${later ? ` (already paid later: ${cash(later)})` : ''}`;
      bagRow.hidden = unit.value !== 'bags';
      if (!touched) paid.value = t ? String(t) : '';
      picker.update(t);
    };
    paid.addEventListener('input', () => { touched = true; });
    [qty, price, unit].forEach(el => el.addEventListener('input', update));
    unit.addEventListener('change', update);
    picker.listen(update);
    update();

    return [
      backButton(id ? '#/sales' : '#/'), title(id ? 'Edit Sale' : 'Add Sale'),
      form(async () => {
        const q = readNumber(qty, 'Quantity', true);
        const p = readNumber(price, 'Price per unit', true);
        const t = costTotal(q, p);
        if (t <= 0) throw new Error('The total must be more than 0.');
        const now = readNumber(paid, 'Paid now') ?? 0;
        if (round2(now + later) > t) throw new Error('Money paid is more than the total.');
        const name = buyer.value.trim();
        if (now + later < t && !name) throw new Error('Type the buyer name, because money is still owed.');
        const record = {
          ...s, id: id || db.newId(), type: 'sale', date: needDate(date), seasonId: season.value, ...picker.read(t),
          product: product.value, buyer: name, phone: phone.value.trim(), quantity: q, unit: unit.value,
          bagKg: unit.value === 'bags' ? readNumber(bagKg, 'Kg in one bag') : null,
          unitPrice: p, total: t, paid: now, method: method.value, note: note.value.trim()
        };
        await save(record);
        toast(`Sale saved: ${cash(t)}`);
        go('#/sales');
      }, '✓ Save Sale',
        field('Date', date), field('Season', season), picker.parts, field('What was sold', product),
        field('Buyer name', buyer), field('Buyer phone', phone),
        h('div', { class: 'two' }, field('Quantity', qty), field('Unit', unit)), bagRow,
        field(`Price per unit (${settings().currency})`, price), totalLine,
        field('Paid now (change it if they owe you)', paid), field('How paid', method), field('Note', note))
    ];
  }

  function saleCard(s) {
    const due = owing(s);
    return card(
      line(`${s.product} · ${s.buyer || 'No name'}`, cash(s.total)),
      h('p', {}, `${niceDate(s.date)} · ${seasonName(s)} · ${fieldNames(s)}`),
      h('p', {}, `${s.quantity} ${s.unit} × ${cash(s.unitPrice)}`),
      phoneLine(s),
      due ? h('p', { class: 'owe' }, `Owes you ${cash(due)}`) : h('p', {}, '✓ Paid in full'),
      actions(
        button('🧾 Receipt', () => go(`#/receipt/${s.id}`)),
        due || payments().some(p => p.refId === s.id) ? button('💰 Payments', () => go(`#/pay/sale/${s.id}`)) : null,
        button('✎ Edit', () => go(`#/sale/${s.id}/edit`)),
        button('🗑 Delete', () => remove(s, `the sale of ${cash(s.total)}`, '#/sales')))
    );
  }

  function salesScreen() {
    return [
      backButton('#/'), title('All Sales'),
      searchList(live('sale').sort(newestFirst),
        s => `${s.product} ${s.buyer} ${s.phone} ${s.note} ${seasonName(s)} ${fieldNames(s)} ${niceDate(s.date)}`,
        saleCard, 'Search sales',
        found => [h('div', {}, `Total sales: ${cash(sum(found, s => s.total))}`),
          h('div', { class: 'owe' }, `Owed to you: ${cash(sum(found, owing))}`)]),
      button('💵 Add Sale', () => go('#/sale/new'), 'primary')
    ];
  }

  function receiptScreen(id) {
    const s = byId(id);
    if (!s) return salesScreen();
    const f = settings();
    const number = `R-${s.date.replaceAll('-', '').slice(2)}-${s.id.slice(-4).toUpperCase()}`;
    const rows = [
      ['Receipt number', number], ['Date', niceDate(s.date)], ['Buyer', s.buyer || '-'], ['Phone', s.phone || '-'],
      ['Item', s.product], ['Quantity', `${s.quantity} ${s.unit}`], ['Price per unit', cash(s.unitPrice)],
      ['Total', cash(s.total)], ['Paid', cash(paidOn(s, payments()))], ['Balance', cash(owing(s))]
    ];
    const text = [f.farmName, f.farmLocation, 'SALES RECEIPT', ...rows.map(([a, b]) => `${a}: ${b}`)].filter(Boolean).join('\n');
    return [
      backButton('#/sales'),
      h('div', { class: 'receipt card' },
        h('h1', {}, f.farmName), f.farmLocation ? h('p', {}, f.farmLocation) : null, h('h2', {}, 'Sales Receipt'),
        rows.map(([a, b]) => line(a, b))),
      button('📤 Send Receipt', async () => {
        try {
          if (navigator.share) await navigator.share({ title: `Receipt ${number}`, text });
          else { await navigator.clipboard.writeText(text); toast('Receipt copied. Paste it in a message.'); }
        } catch (err) {
          if (err.name !== 'AbortError') toast('Could not send. Use Print or Save PDF.');
        }
      }, 'primary'),
      button('🖨 Print or Save PDF', () => window.print())
    ];
  }

  // ---------- payments (for sales, costs, land, loans, workers) ----------

  const PAY = {
    sale: { heading: 'Payments from Buyer', save: '✓ Save Money Received', back: () => '#/sales', who: r => r.buyer || 'Buyer' },
    cost: { heading: 'Pay Supplier', save: '✓ Save Payment', back: () => '#/costs', who: r => r.payee || r.costType },
    land: { heading: 'Pay Landlord', save: '✓ Save Payment', back: () => '#/land', who: r => r.landlord || 'Landlord', rice: true },
    loan: { heading: 'Repay Loan', save: '✓ Save Repayment', back: () => '#/money', who: r => r.lender },
    worker: { heading: 'Pay Worker', save: '✓ Save Payment', back: r => `#/worker/${r.id}`, who: r => r.name, rice: true }
  };

  function payScreen(kind, id) {
    const setup = PAY[kind];
    const r = byId(id);
    if (!setup || !r) return moneyScreen();
    const mine = payments().filter(p => p.refId === id).sort(newestFirst);
    const worker = kind === 'worker' ? workerBalance(r.id, live('work'), mine) : null;
    const due = worker ? worker.money : owing(r);
    const date = dateBox();
    const amount = numberInput(due > 0 ? due : '');
    const method = methodSelect();
    const rice = numberInput('', { placeholder: 'Empty if none' });
    const note = input('', { placeholder: worker ? 'e.g. advance for school fees' : 'Can be empty' });
    const which = select(RICE.slice(0, 2).map(p => [p, p]), 'Paddy');
    return [
      backButton(setup.back(r)), title(setup.heading),
      card(h('h2', {}, setup.who(r)),
        worker && due < 0 ? line('Advance not yet worked off', cash(-due)) : line('Balance', cash(due), due ? 'owe' : ''),
        worker && worker.rice ? line('Rice still to give', `${worker.rice} kg`) : null,
        kind === 'land' && r.sharePct ? h('p', {}, `Harvest share agreed: ${r.sharePct}%`) : null),
      form(async () => {
        const money = readNumber(amount, 'Amount') ?? 0;
        const kg = setup.rice ? readNumber(rice, 'Rice given') ?? 0 : 0;
        if (money <= 0 && kg <= 0) throw new Error(setup.rice ? 'Type an amount of money or rice.' : 'Type an amount.');
        if (!worker && money > due) throw new Error(`The balance is only ${cash(due)}.`);
        await save({ id: db.newId(), type: 'payment', kind, refId: id, date: needDate(date), amount: money, method: method.value, riceKg: kg, riceProduct: kg ? which.value : '', note: note.value.trim() });
        toast('Payment saved');
        go(setup.back(r));
      }, setup.save,
        field('Date', date), field(`Money (${settings().currency})`, amount), field('Cash or mobile money', method),
        setup.rice ? [field('Rice given (kg)', rice), field('Which rice', which)] : null, field('Note', note)),
      mine.length ? card(h('h2', {}, 'Earlier payments'), mine.map(p => h('div', { class: 'item' },
        h('span', {}, `${niceDate(p.date)}: ${[p.amount ? `${cash(p.amount)} (${p.method})` : '', p.riceKg ? `${p.riceKg} kg rice` : ''].filter(Boolean).join(' + ')}${p.note ? `, ${p.note}` : ''}`),
        button('🗑 Delete', () => remove(p, 'this payment', `#/pay/${kind}/${id}`))))) : null
    ];
  }

  // ---------- workers ----------

  const PAY_TYPES = [['day', 'Money per day'], ['job', 'Money per job'], ['rice', 'Paid in rice'], ['family', 'Family work (no pay)']];
  const balanceOf = w => workerBalance(w.id, live('work'), payments().filter(p => p.refId === w.id));

  function workersScreen() {
    const workers = live('worker').sort(byName);
    const owed = sum(workers, w => Math.max(0, balanceOf(w).money));
    return [
      backButton('#/'), title('Workers'),
      h('div', { class: 'total' }, `You owe workers: ${cash(owed)}`),
      searchList(workers, w => `${w.name} ${w.phone} ${w.task}`, w => {
        const b = balanceOf(w);
        return card(h('h2', {}, w.name),
          h('p', {}, [w.family ? 'Family' : '', w.task].filter(Boolean).join(' · ')), phoneLine(w),
          b.money < 0 ? h('p', {}, `Advance: ${cash(-b.money)}`) : h('p', { class: b.money ? 'owe' : '' }, `Owed: ${cash(b.money)}`),
          b.rice ? h('p', { class: 'owe' }, `Rice to give: ${b.rice} kg`) : null,
          actions(button('📂 Open', () => go(`#/worker/${w.id}`)), button('💰 Pay', () => go(`#/pay/worker/${w.id}`))));
      }, 'Search by name'),
      button('✓ Record Work Done', () => go('#/work/new'), 'primary'),
      button('＋ Add Worker', () => go('#/workerform/new'))
    ];
  }

  function workerScreen(id) {
    const w = byId(id);
    if (!w) return workersScreen();
    const b = balanceOf(w);
    const jobs = live('work').filter(x => x.workerId === id).sort(newestFirst);
    const days = sum(jobs.filter(x => x.payType === 'day' || x.payType === 'family'), x => x.quantity);
    return [
      backButton('#/workers'), title(w.name),
      card(phoneLine(w), line('Earned', cash(b.earned)), line('Paid (with advances)', cash(b.paid)),
        b.money < 0 ? line('Advance not yet worked off', cash(-b.money)) : line('You owe', cash(b.money), b.money ? 'owe' : ''),
        b.rice ? line('Rice to give', `${b.rice} kg`, 'owe') : null,
        days ? line('Days recorded', String(days)) : null),
      button('✓ Record Work', () => go(`#/work/new/${id}`), 'primary'),
      button('💰 Pay or Advance', () => go(`#/pay/worker/${id}`)),
      actions(
        button('✎ Edit Worker', () => go(`#/workerform/${id}`)),
        button('🗑 Delete Worker', () => remove(w, `the worker "${w.name}"`, '#/workers',
          jobs.length && `"${w.name}" has ${jobs.length} work record(s). Delete those first.`))),
      h('h2', {}, 'Work done'),
      jobs.length ? jobs.map(x => card(
        line(x.task, x.payType === 'rice' ? `${x.riceKg} kg rice` : x.payType === 'family' ? 'Family' : cash(x.total)),
        h('p', {}, `${niceDate(x.date)} · ${fieldNames(x)}`),
        actions(button('✎ Edit', () => go(`#/work/${x.id}/edit`)),
          button('🗑 Delete', () => remove(x, 'this work record', `#/worker/${id}`))))) : h('p', {}, 'No work recorded yet.')
    ];
  }

  function workerForm(id) {
    const w = id ? byId(id) : {};
    if (!w) return workersScreen();
    const name = input(w.name);
    const phone = input(w.phone, { inputmode: 'tel' });
    const family = select([['no', 'Hired worker'], ['yes', 'Family member']], w.family ? 'yes' : 'no');
    const task = select([['', 'Choose...'], ...withCurrent(settings().costTypes, w.task).map(x => [x, x])], w.task || '');
    const payType = select(PAY_TYPES, w.payType || 'day');
    const rate = numberInput(w.rate, { placeholder: 'Can be empty' });
    return [
      backButton(id ? `#/worker/${id}` : '#/workers'), title(id ? 'Edit Worker' : 'Add Worker'),
      form(async () => {
        const record = {
          ...w, id: id || db.newId(), type: 'worker', name: need(name, 'Name'), phone: phone.value.trim(),
          family: family.value === 'yes', task: task.value, payType: payType.value, rate: readNumber(rate, 'Rate')
        };
        await save(record);
        toast('Worker saved');
        go(`#/worker/${record.id}`);
      }, '✓ Save Worker',
        field('Name', name), field('Phone', phone), field('Who is this?', family), field('Usual task', task),
        field('How is pay counted?', payType), field(`Usual rate (${settings().currency})`, rate))
    ];
  }

  function workForm(id, workerId) {
    const x = id ? byId(id) : {};
    if (!x) return workersScreen();
    const blocked = needSetup('Record Work');
    if (blocked) return blocked;
    const workers = live('worker').sort(byName);
    if (!workers.length) {
      return [backButton('#/workers'), title('Record Work'),
        card(h('p', {}, 'First add a worker.'), button('＋ Add Worker', () => go('#/workerform/new'), 'primary'))];
    }
    const who = select(workers.map(w => [w.id, w.name]), x.workerId || workerId || workers[0].id);
    const chosen = () => byId(who.value) || workers[0];
    const date = dateBox(x.date);
    const season = seasonSelect(x.seasonId);
    const picker = fieldPicker(id ? x : null, null, 'work');
    const task = select([['', 'Choose...'], ...withCurrent(settings().costTypes, x.task).map(t => [t, t])], x.task || chosen().task || '');
    const payType = select(PAY_TYPES, x.payType || (chosen().family ? 'family' : chosen().payType) || 'day');
    const qty = numberInput(x.quantity ?? 1);
    const rate = numberInput(x.rate ?? chosen().rate);
    const riceKg = numberInput(x.riceKg || '');
    const riceValue = numberInput(x.riceValue || '', { placeholder: 'Can be empty' });
    const note = input(x.note, { placeholder: 'Can be empty' });
    const qtyRow = field('How many days or jobs', qty);
    const rateRow = field(`Rate for one (${settings().currency})`, rate);
    const riceRow = field('Rice agreed (kg)', riceKg);
    const valueRow = field(`Money value of that rice (${settings().currency})`, riceValue);
    const totalLine = h('div', { class: 'total', 'aria-live': 'polite' });
    const isMoney = () => payType.value === 'day' || payType.value === 'job';
    const value = () => {
      const n = isMoney() ? costTotal(parseNumber(qty.value) ?? 0, parseNumber(rate.value) ?? 0)
        : payType.value === 'rice' ? parseNumber(riceValue.value) ?? 0 : 0;
      return Number.isNaN(n) ? 0 : n;
    };
    const update = () => {
      rateRow.hidden = !isMoney();
      riceRow.hidden = valueRow.hidden = payType.value !== 'rice';
      totalLine.textContent = payType.value === 'family' ? 'Family work: no money owed' : `Value of this work: ${cash(value())}`;
      picker.update(value());
    };
    [qty, rate, riceValue, payType].forEach(el => { el.addEventListener('input', update); el.addEventListener('change', update); });
    who.addEventListener('change', () => {
      const w = chosen();
      task.value = w.task || '';
      payType.value = w.family ? 'family' : w.payType || 'day';
      rate.value = w.rate ?? '';
      update();
    });
    picker.listen(update);
    update();

    return [
      backButton(x.workerId || workerId ? `#/worker/${x.workerId || workerId}` : '#/workers'), title(id ? 'Edit Work' : 'Record Work'),
      form(async () => {
        const type = payType.value;
        const q = readNumber(qty, 'How many days or jobs', true);
        const r = isMoney() ? readNumber(rate, 'Rate', true) : null;
        const kg = type === 'rice' ? readNumber(riceKg, 'Rice agreed (kg)', true) : 0;
        const worth = type === 'rice' ? readNumber(riceValue, 'Value of rice') ?? 0 : 0;
        const total = isMoney() ? costTotal(q, r) : 0;
        if (isMoney() && total <= 0) throw new Error('The pay must be more than 0.');
        await save({
          ...x, id: id || db.newId(), type: 'work', workerId: who.value, date: needDate(date), seasonId: season.value,
          ...picker.read(isMoney() ? total : worth), task: need(task, 'Task'), payType: type, quantity: q, rate: r,
          total, riceKg: kg, riceValue: worth, note: note.value.trim()
        });
        toast('Work saved');
        go(`#/worker/${who.value}`);
      }, '✓ Save Work',
        h('p', {}, 'Do not add the same pay again under Add Cost.'),
        field('Worker', who), field('Date', date), field('Season', season), picker.parts, field('Task', task),
        field('How is pay counted?', payType), qtyRow, rateRow, riceRow, valueRow, totalLine, field('Note', note))
    ];
  }

  // ---------- land ----------

  const TENURE = [['owned', 'My own land'], ['leased', 'Leased (rented)'], ['share', 'Sharecropped']];

  function landScreen() {
    const given = l => sum(payments().filter(p => p.refId === l.id), p => p.riceKg);
    return [
      backButton('#/more'), title('Land and Rent'),
      searchList(live('land').sort((a, b) => b.createdAt - a.createdAt),
        l => `${byId(l.fieldId)?.name} ${l.landlord} ${seasonName(l)}`,
        l => card(
          h('h2', {}, byId(l.fieldId)?.name || 'Removed field'),
          h('p', {}, `${TENURE.find(t => t[0] === l.tenure)?.[1]} · ${seasonName(l)}`),
          l.landlord ? h('p', {}, `Landlord: ${l.landlord}`) : null, phoneLine(l),
          l.start || l.end ? h('p', {}, `${niceDate(l.start) || '?'} to ${niceDate(l.end) || '?'}`) : null,
          l.total ? [line('Price', cash(l.total)), line('Paid', cash(paidOn(l, payments()))), line('Balance', cash(owing(l)), owing(l) ? 'owe' : '')] : null,
          l.tenure === 'share' ? h('p', {}, `Share of harvest: ${l.sharePct ?? '?'}% · Given so far: ${given(l)} kg`) : null,
          actions(
            l.tenure !== 'owned' ? button('💰 Pay', () => go(`#/pay/land/${l.id}`)) : null,
            button('✎ Edit', () => go(`#/landform/${l.id}`)),
            button('🗑 Delete', () => remove(l, 'this land record', '#/land')))),
        'Search land'),
      button('＋ Add Land Record', () => go('#/landform/new'), 'primary')
    ];
  }

  function landForm(id) {
    const l = id ? byId(id) : {};
    if (!l) return landScreen();
    const blocked = needSetup('Land');
    if (blocked) return blocked;
    const later = id ? sum(payments().filter(p => p.refId === id), p => p.amount) : 0;
    const fields = live('field').sort(byName);
    const where = select(fields.map(f => [f.id, f.name]), l.fieldId || fields[0].id);
    const season = seasonSelect(l.seasonId);
    const tenure = select(TENURE, l.tenure || 'leased');
    const landlord = input(l.landlord);
    const phone = input(l.phone, { inputmode: 'tel' });
    const price = numberInput(l.total || '', { placeholder: 'Type price' });
    const paid = numberInput(l.paid || '', { placeholder: 'Empty = nothing yet' });
    const method = methodSelect(l.method);
    const share = numberInput(l.sharePct, { placeholder: 'e.g. part out of 100' });
    const start = h('input', { type: 'date', value: l.start || '' });
    const end = h('input', { type: 'date', value: l.end || '' });
    const rows = {
      landlord: field('Landlord name', landlord), phone: field('Landlord phone', phone),
      price: field(`Rent price (${settings().currency})`, price), paid: field('Paid when agreed', paid),
      method: field('How paid', method), share: field('Share of harvest to give (%)', share)
    };
    const update = () => {
      const t = tenure.value;
      rows.landlord.hidden = rows.phone.hidden = t === 'owned';
      rows.price.hidden = rows.paid.hidden = rows.method.hidden = t === 'owned';
      rows.share.hidden = t !== 'share';
    };
    tenure.addEventListener('change', update);
    update();
    return [
      backButton('#/land'), title(id ? 'Edit Land' : 'Add Land'),
      form(async () => {
        const t = tenure.value;
        const total = t === 'owned' ? 0 : readNumber(price, 'Rent price', t === 'leased') ?? 0;
        const now = t === 'owned' ? 0 : readNumber(paid, 'Paid') ?? 0;
        if (round2(now + later) > total) throw new Error('Money paid is more than the price.');
        const pct = t === 'share' ? readNumber(share, 'Share of harvest', true) : null;
        if (pct > 100) throw new Error('The share cannot be more than 100%.');
        await save({
          ...l, id: id || db.newId(), type: 'land', fieldId: where.value, seasonId: season.value, tenure: t,
          landlord: t === 'owned' ? '' : need(landlord, 'Landlord name'), phone: phone.value.trim(),
          total, paid: now, method: method.value, sharePct: pct, start: start.value, end: end.value,
          splitMode: 'one', splits: [{ fieldId: where.value, amount: total }]
        });
        toast('Land saved');
        go('#/land');
      }, '✓ Save Land',
        h('p', {}, 'Rent saved here is counted as a cost. Do not add it again under Add Cost.'),
        field('Field', where), field('Season', season), field('Type of land', tenure),
        rows.landlord, rows.phone, rows.price, rows.paid, rows.method, rows.share,
        field('Period starts', start), field('Period ends', end))
    ];
  }

  // ---------- money, loans, debts ----------

  function debts() {
    const costs = live('cost').filter(c => owing(c) > 0);
    const land = live('land').filter(l => owing(l) > 0);
    const loans = live('loan').filter(l => owing(l) > 0);
    const workers = live('worker').filter(w => balanceOf(w).money > 0 || balanceOf(w).rice > 0);
    return {
      costs, land, loans, workers, sales: live('sale').filter(s => owing(s) > 0),
      total: round2(sum([...costs, ...land, ...loans], owing) + sum(workers, w => Math.max(0, balanceOf(w).money)))
    };
  }

  function moneyScreen() {
    const d = debts();
    const bal = moneyBalances(live);
    return [
      backButton('#/more'), title('Money'),
      card(METHODS.map(m => line(m, cash(bal[m]), bal[m] < 0 ? 'owe' : '')),
        h('p', { class: 'small' }, 'To start, use "Move or Add Money" to enter what you have now.')),
      button(`📤 I Owe: ${cash(d.total)}`, () => go('#/iowe'), 'row'),
      button(`📥 Owed to Me: ${cash(sum(d.sales, owing))}`, () => go('#/owed'), 'row'),
      button('＋ Add Loan', () => go('#/loanform/new'), 'primary'),
      button('🔁 Move or Add Money', () => go('#/move')),
      h('h2', {}, 'Loans'),
      live('loan').length ? live('loan').sort(newestFirst).map(l => card(
        line(l.lender, cash(l.total)),
        h('p', {}, `Received ${cash(l.amount)} on ${niceDate(l.date)}${l.due ? ` · Pay by ${niceDate(l.due)}` : ''}`),
        h('p', { class: owing(l) ? 'owe' : '' }, owing(l) ? `Still to repay ${cash(owing(l))}` : '✓ Repaid'),
        actions(button('💰 Repay', () => go(`#/pay/loan/${l.id}`)), button('✎ Edit', () => go(`#/loanform/${l.id}`)),
          button('🗑 Delete', () => remove(l, `the loan from ${l.lender}`, '#/money'))))) : h('p', {}, 'No loans.')
    ];
  }

  function iOweScreen() {
    const d = debts();
    const row = (who, what, amount, to) => card(line(who, amount), h('p', {}, what), button('💰 Pay', () => go(to)));
    const all = [
      ...d.costs.map(c => row(c.payee || 'Supplier not named', `${c.costType}, ${niceDate(c.date)}`, cash(owing(c)), `#/pay/cost/${c.id}`)),
      ...d.workers.map(w => {
        const b = balanceOf(w);
        return row(w.name, 'Worker', [b.money > 0 ? cash(b.money) : '', b.rice > 0 ? `${b.rice} kg rice` : ''].filter(Boolean).join(' + '), `#/pay/worker/${w.id}`);
      }),
      ...d.land.map(l => row(l.landlord, `Land rent, ${byId(l.fieldId)?.name || ''}`, cash(owing(l)), `#/pay/land/${l.id}`)),
      ...d.loans.map(l => row(l.lender, 'Loan', cash(owing(l)), `#/pay/loan/${l.id}`))
    ];
    return [backButton('#/money'), title('I Owe'), h('div', { class: 'total owe' }, `Total: ${cash(d.total)}`),
      all.length ? all : h('p', {}, 'You owe nothing.')];
  }

  function owedScreen() {
    const d = debts();
    return [backButton('#/money'), title('Owed to Me'), h('div', { class: 'total' }, `Total: ${cash(sum(d.sales, owing))}`),
      d.sales.length ? d.sales.sort(newestFirst).map(s => card(
        line(s.buyer || 'Buyer', cash(owing(s))), h('p', {}, `${s.product}, ${niceDate(s.date)}`), phoneLine(s),
        button('💰 Receive Payment', () => go(`#/pay/sale/${s.id}`)))) : h('p', {}, 'Nobody owes you.')];
  }

  function loanForm(id) {
    const l = id ? byId(id) : {};
    if (!l) return moneyScreen();
    const repaid = id ? sum(payments().filter(p => p.refId === id), p => p.amount) : 0;
    const date = dateBox(l.date);
    const lender = input(l.lender, { placeholder: 'Person, SACCO or bank' });
    const phone = input(l.phone, { inputmode: 'tel' });
    const amount = numberInput(l.amount);
    const total = numberInput(l.total, { placeholder: 'With interest' });
    const due = h('input', { type: 'date', value: l.due || '' });
    const method = methodSelect(l.method);
    const season = select([['', 'By the date received'], ...live('season').map(s => [s.id, s.name])], l.seasonId || '');
    return [
      backButton('#/money'), title(id ? 'Edit Loan' : 'Add Loan'),
      form(async () => {
        const got = readNumber(amount, 'Money received', true);
        const back = readNumber(total, 'Total to repay') ?? got;
        if (back < got) throw new Error('Total to repay is less than the money received.');
        if (back < repaid) throw new Error(`You already repaid ${cash(repaid)}.`);
        await save({
          ...l, id: id || db.newId(), type: 'loan', date: needDate(date), lender: need(lender, 'Lender'),
          phone: phone.value.trim(), amount: got, total: back, paid: 0, due: due.value, method: method.value, seasonId: season.value
        });
        toast('Loan saved');
        go('#/money');
      }, '✓ Save Loan',
        field('Date received', date), field('Lender', lender), field('Lender phone', phone),
        field(`Money received (${settings().currency})`, amount), field('Total to repay', total),
        field('Pay back by', due), field('Received as', method), field('Count the interest in season', season))
    ];
  }

  function moveScreen() {
    const places = [['', 'Outside the farm'], ...METHODS.map(m => [m, m])];
    const date = dateBox();
    const from = select(places, '');
    const to = select(places, METHODS[0]);
    const amount = numberInput('');
    const note = input('', { placeholder: 'e.g. money I started with' });
    const moves = live('move').sort(newestFirst);
    const label = v => v || 'Outside';
    return [
      backButton('#/money'), title('Move or Add Money'),
      form(async () => {
        const n = readNumber(amount, 'Amount', true);
        if (n <= 0) throw new Error('The amount must be more than 0.');
        if (from.value === to.value) throw new Error('"From" and "To" are the same.');
        await save({ id: db.newId(), type: 'move', date: needDate(date), from: from.value, to: to.value, amount: n, note: note.value.trim() });
        toast('Saved');
        go('#/money');
      }, '✓ Save', field('Date', date), field('From', from), field('To', to), field(`Amount (${settings().currency})`, amount), field('Note', note)),
      moves.length ? card(h('h2', {}, 'Earlier'), moves.map(m => h('div', { class: 'item' },
        h('span', {}, `${niceDate(m.date)}: ${cash(m.amount)}, ${label(m.from)} → ${label(m.to)}${m.note ? `, ${m.note}` : ''}`),
        button('🗑 Delete', () => remove(m, 'this money record', '#/move'))))) : null
    ];
  }

  return {
    saleForm, salesScreen, receiptScreen, payScreen, workersScreen, workerScreen, workerForm, workForm,
    landScreen, landForm, moneyScreen, iOweScreen, owedScreen, loanForm, moveScreen
  };
}
