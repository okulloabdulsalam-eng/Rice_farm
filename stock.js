// Stage 4 screens: seeds, planting, input stock, harvest and rice stock.
import { today, parseNumber, round2, riceStock, inputStock, itemKey, harvestWarnings, RICE } from './logic.js';

export function makeStockScreens(ui) {
  const {
    h, db, save, toast, ask, go, cash, niceDate, live, byId, settings, byName, remove,
    button, backButton, title, card, input, numberInput, select, field, form, readNumber, need,
    searchList, fieldPicker, seasonSelect, needSetup, remindersFor
  } = ui;

  const dateBox = value => h('input', { type: 'date', value: value ?? today() });
  const needDate = el => { if (!el.value) throw new Error('Please fill in: Date.'); return el.value; };
  const newestFirst = (a, b) => (b.date || '').localeCompare(a.date || '') || b.createdAt - a.createdAt;
  const seasonName = r => byId(r.seasonId)?.name || 'No season';
  const fieldNames = r => (r.splits || []).map(s => byId(s.fieldId)?.name || 'Removed field').join(', ');
  const line = (left, right, cls) => h('p', { class: `line ${cls || ''}` }, h('span', {}, left), h('b', {}, right));
  const actions = (...b) => h('div', { class: 'actions' }, ...b);
  const editDelete = (r, route, what, back) => actions(
    button('✎ Edit', () => go(`#/${route}/${r.id}`)),
    button('🗑 Delete', () => remove(r, what, back)));
  const options = list => list.map(x => [x, x]);
  const positive = (el, name) => {
    const n = readNumber(el, name, true);
    if (n <= 0) throw new Error(`${name} must be more than 0.`);
    return n;
  };
  // Take-away records may be edited, so do not count the one being edited.
  const without = id => type => live(type).filter(r => r.id !== id);
  const enough = async (have, want, what) => want <= have
    || ask(`The app shows only ${have} ${what} in stock. Save anyway?`, 'Yes, save');

  const oneField = record => {
    const fields = live('field').sort(byName);
    const el = select(fields.map(f => [f.id, f.name]), record?.splits?.[0]?.fieldId || fields[0].id);
    if (!el.value) el.value = fields[0].id;
    return el;
  };

  // A drop-down of the input stock items.
  function itemSelect(current, emptyLabel, exceptId) {
    const items = inputStock(without(exceptId));
    const key = current?.item ? itemKey(current.item, current.unit) : '';
    if (key && !items.some(i => i.key === key)) items.push({ key, item: current.item, unit: current.unit, left: 0 });
    const el = select([['', emptyLabel], ...items.map(i => [i.key, `${i.item} (${i.left} ${i.unit} left)`])], key);
    return { el, chosen: () => items.find(i => i.key === el.value) };
  }

  // ---------- seeds and planting ----------

  function seedsScreen() {
    const plantings = live('planting').sort(newestFirst);
    return [
      backButton('#/more'), title('Seeds and Planting'),
      button('🌱 Record Planting', () => go('#/planting/new'), 'primary'),
      button('＋ Add Seed Variety', () => go('#/seed/new')),
      h('h2', {}, 'My seed varieties'),
      searchList(live('seed').sort(byName), s => `${s.name} ${s.supplier}`, s => {
        const used = plantings.filter(p => p.seedId === s.id);
        return card(h('h2', {}, s.name),
          h('p', {}, [s.source === 'saved' ? 'Saved seed' : 'Bought seed', s.supplier].filter(Boolean).join(' · ')),
          s.pricePerKg ? h('p', {}, `Price per kg: ${cash(s.pricePerKg)}`) : null,
          s.days ? h('p', {}, `Days to maturity: ${s.days}`) : null,
          h('p', {}, used.length ? `Used ${used.length} time(s), ${round2(used.reduce((a, p) => a + (p.kg || 0), 0))} kg` : 'Not used yet'),
          editDelete(s, 'seed', `the variety "${s.name}"`, '#/seeds'));
      }, 'Search varieties'),
      h('h2', {}, 'Planting records'),
      plantings.length ? plantings.map(p => card(
        line(byId(p.seedId)?.name || 'Removed variety', p.kg ? `${p.kg} kg` : ''),
        h('p', {}, `${p.method} · ${niceDate(p.date)} · ${fieldNames(p)} · ${seasonName(p)}`),
        p.nurseryDate ? h('p', {}, `Nursery sown ${niceDate(p.nurseryDate)}`) : null,
        p.germination !== null && p.germination !== undefined ? h('p', {}, `Germination: ${p.germination}%`) : null,
        editDelete(p, 'planting', 'this planting record', '#/seeds'))) : h('p', {}, 'Nothing saved yet.')
    ];
  }

  // A variety that was used in planting cannot be deleted.
  function seedForm(id) {
    const s = id ? byId(id) : {};
    if (!s) return seedsScreen();
    const name = input(s.name, { placeholder: 'Variety name' });
    const source = select([['bought', 'Bought seed'], ['saved', 'Saved seed']], s.source || 'bought');
    const supplier = input(s.supplier, { placeholder: 'Can be empty' });
    const price = numberInput(s.pricePerKg, { placeholder: 'Can be empty' });
    const days = numberInput(s.days, { placeholder: 'Ask your supplier' });
    return [
      backButton('#/seeds'), title(id ? 'Edit Variety' : 'Add Seed Variety'),
      form(async () => {
        await save({
          ...s, id: id || db.newId(), type: 'seed', name: need(name, 'Variety'), source: source.value,
          supplier: supplier.value.trim(), pricePerKg: readNumber(price, 'Price per kg'), days: readNumber(days, 'Days to maturity')
        });
        toast('Variety saved');
        go('#/seeds');
      }, '✓ Save Variety',
        field('Variety', name), field('Saved or bought', source), field('Supplier', supplier),
        field(`Price per kg (${settings().currency})`, price), field('Days to maturity', days))
    ];
  }

  function plantingForm(id) {
    const p = id ? byId(id) : {};
    if (!p) return seedsScreen();
    const blocked = needSetup('Record Planting');
    if (blocked) return blocked;
    const seeds = live('seed').sort(byName);
    if (!seeds.length) {
      return [backButton('#/seeds'), title('Record Planting'),
        card(h('p', {}, 'First add the seed variety.'), button('＋ Add Seed Variety', () => go('#/seed/new'), 'primary'))];
    }
    const seed = select(seeds.map(s => [s.id, s.name]), p.seedId || seeds[0].id);
    const season = seasonSelect(p.seasonId);
    const where = oneField(p);
    const method = select(options(['Transplanting', 'Direct sowing']), p.method || 'Transplanting');
    const nursery = dateBox(p.nurseryDate || '');
    const date = dateBox(p.date);
    const kg = numberInput(p.kg);
    const from = itemSelect(p, 'Do not take from stock', id);
    const germ = numberInput(p.germination, { placeholder: 'Out of 100, if known' });
    const note = input(p.note, { placeholder: 'Can be empty' });
    const nurseryRow = field('Nursery sowing date', nursery);
    const update = () => { nurseryRow.hidden = method.value !== 'Transplanting'; };
    method.addEventListener('change', update);
    update();
    return [
      backButton('#/seeds'), title(id ? 'Edit Planting' : 'Record Planting'),
      form(async () => {
        const used = positive(kg, 'Seed used (kg)');
        const g = readNumber(germ, 'Germination');
        if (g > 100) throw new Error('Germination cannot be more than 100.');
        const item = from.chosen();
        if (item && item.unit !== 'kg') throw new Error('Choose a stock item counted in kg.');
        if (item && !await enough(item.left, used, 'kg')) return;
        const record = {
          ...p, id: id || db.newId(), type: 'planting', seedId: seed.value, seasonId: season.value, splitMode: 'one', splits: [{ fieldId: where.value, amount: 0 }],
          method: method.value, nurseryDate: method.value === 'Transplanting' ? nursery.value : '', date: needDate(date),
          kg: used, item: item?.item || '', unit: item?.unit || '', germination: g, note: note.value.trim()
        };
        await save(record);
        await remindersFor(record);
        toast('Planting and reminders saved');
        go('#/seeds');
      }, '✓ Save Planting',
        field('Seed variety', seed), field('Season', season), field('Field', where), field('How planted', method),
        nurseryRow, field('Planting date', date), field('Seed used (kg)', kg), field('Take seed from stock', from.el),
        field('Germination result (%)', germ), field('Note', note))
    ];
  }

  // ---------- stock overview ----------

  function stockScreen() {
    const rice = riceStock(live);
    const inputs = inputStock(live);
    const paddyBags = live('harvest').reduce((a, x) => a + (x.bags || 0), 0);
    return [
      backButton('#/'), title('Stock'),
      card(h('h2', {}, 'Rice in store'),
        RICE.map(p => line(p, `${rice.kg[p]} kg`, rice.kg[p] < 0 ? 'owe' : '')),
        paddyBags ? h('p', { class: 'small' }, `Bags harvested so far: ${paddyBags}`) : null,
        rice.uncounted ? h('p', { class: 'owe' }, `${rice.uncounted} sale(s) not counted. Edit them and use kg, or give the kg in one bag.`) : null),
      card(h('h2', {}, 'Farm inputs left'),
        inputs.length ? inputs.map(i => [line(i.item, `${i.left} ${i.unit}`, i.left < 0 ? 'owe' : ''),
          h('p', { class: 'small' }, `In: ${i.in} · Used: ${i.out}`)]) : h('p', {}, 'No inputs in stock yet.')),
      button('🌾 Add Harvest', () => go('#/harvest/new'), 'primary'),
      button('⚙️ Record Milling', () => go('#/milling/new')),
      button('📤 Record Rice Used or Lost', () => go('#/riceuse/new')),
      button('📥 Add Rice Already in Store', () => go('#/riceadd/new')),
      button('🛒 Add Input Bought', () => go('#/cost/new/stock')),
      button('🧴 Record Input Used', () => go('#/stockuse/new')),
      button('📦 Add Input You Already Have', () => go('#/stockin/new')),
      button('📋 Stock Records', () => go('#/stocklog'))
    ];
  }

  function stockLog() {
    const entry = (r, route, what, head, detail) => ({
      r, text: `${head} ${detail} ${seasonName(r)} ${niceDate(r.date)}`,
      draw: () => card(h('b', {}, head), h('p', {}, detail), h('p', {}, niceDate(r.date)), editDelete(r, route, what, '#/stocklog'))
    });
    const all = [
      ...live('harvest').map(r => entry(r, 'harvest', 'this harvest', `Harvest: ${r.kg} kg paddy`,
        [fieldNames(r), r.bags ? `${r.bags} bags` : '', r.moisture !== null ? `moisture ${r.moisture}%` : '', r.grade, seasonName(r)].filter(Boolean).join(' · '))),
      ...live('milling').map(r => entry(r, 'milling', 'this milling', `Milling: ${r.paddyKg} kg paddy`,
        [`${r.riceKg} kg rice`, r.grade, r.branKg ? `${r.branKg} kg bran` : '', r.huskKg ? `${r.huskKg} kg husks` : ''].filter(Boolean).join(' · '))),
      ...live('riceuse').map(r => entry(r, r.reason === 'Already in store' ? 'riceadd' : 'riceuse', 'this record',
        `${r.reason}: ${r.kg} kg ${r.product}`, r.note || seasonName(r))),
      ...live('stockuse').map(r => entry(r, 'stockuse', 'this record', `Used: ${r.qty} ${r.unit} ${r.item}`, `${fieldNames(r)} ${r.note}`)),
      ...live('stockin').map(r => entry(r, 'stockin', 'this record', `Added: ${r.qty} ${r.unit} ${r.item}`, r.note))
    ].sort((a, b) => newestFirst(a.r, b.r));
    return [
      backButton('#/stock'), title('Stock Records'),
      h('p', {}, 'Inputs you bought are under All Costs. Rice sold is under All Sales.'),
      searchList(all, e => e.text, e => e.draw(), 'Search stock records')
    ];
  }

  // ---------- harvest, milling, rice used ----------

  function harvestForm(id) {
    const x = id ? byId(id) : {};
    if (!x) return stockScreen();
    const blocked = needSetup('Add Harvest');
    if (blocked) return blocked;
    const date = dateBox(x.date);
    const season = seasonSelect(x.seasonId);
    const where = oneField(x);
    const bags = numberInput(x.bags);
    const bagKg = numberInput(x.bagKg);
    const kg = numberInput(x.kg, { placeholder: 'Bags × kg, or type it' });
    const moisture = numberInput(x.moisture, { placeholder: 'If measured' });
    const grade = input(x.grade, { placeholder: 'Can be empty' });
    const warning = h('p', { class: 'owe', role: 'alert' });
    const warnings = () => harvestWarnings(live('cost'), season.value, [where.value], date.value)
      .map(w => `${w.costType} on ${niceDate(w.date)}: wait until ${niceDate(w.safe)}.`);
    let typed = Boolean(id);
    const update = () => {
      const n = parseNumber(bags.value);
      const k = parseNumber(bagKg.value);
      if (!typed && n > 0 && k > 0) kg.value = String(round2(n * k));
      const list = warnings();
      warning.textContent = list.length ? `Waiting period not finished! ${list.join(' ')}` : '';
    };
    kg.addEventListener('input', () => { typed = true; });
    [bags, bagKg, date].forEach(el => el.addEventListener('input', update));
    [season, date, where].forEach(el => el.addEventListener('change', update));
    update();
    return [
      backButton(id ? '#/stocklog' : '#/stock'), title(id ? 'Edit Harvest' : 'Add Harvest'),
      form(async () => {
        const total = positive(kg, 'Paddy in kg');
        const wet = readNumber(moisture, 'Moisture');
        if (wet > 100) throw new Error('Moisture cannot be more than 100.');
        if (warnings().length && !await ask(`${warning.textContent} Save the harvest anyway?`, 'Yes, save')) return;
        await save({
          ...x, id: id || db.newId(), type: 'harvest', date: needDate(date), seasonId: season.value, splitMode: 'one', splits: [{ fieldId: where.value, amount: 0 }],
          bags: readNumber(bags, 'Bags'), bagKg: readNumber(bagKg, 'Kg in one bag'), kg: total, moisture: wet, grade: grade.value.trim()
        });
        toast('Harvest saved');
        go('#/stock');
      }, '✓ Save Harvest',
        h('p', {}, 'Make one record for each field, so fields can be compared.'),
        field('Date', date), field('Season', season), field('Field', where), warning,
        h('div', { class: 'two' }, field('Bags', bags), field('Kg in one bag', bagKg)),
        field('Paddy in kg', kg), field('Moisture (%)', moisture), field('Grade', grade))
    ];
  }

  function millingForm(id) {
    const x = id ? byId(id) : {};
    if (!x) return stockScreen();
    const blocked = needSetup('Record Milling');
    if (blocked) return blocked;
    const date = dateBox(x.date);
    const season = seasonSelect(x.seasonId);
    const paddy = numberInput(x.paddyKg);
    const rice = numberInput(x.riceKg);
    const grade = input(x.grade, { placeholder: 'Can be empty' });
    const bran = numberInput(x.branKg || '', { placeholder: 'If you kept it' });
    const husk = numberInput(x.huskKg || '', { placeholder: 'If you kept them' });
    return [
      backButton(id ? '#/stocklog' : '#/stock'), title(id ? 'Edit Milling' : 'Record Milling'),
      form(async () => {
        const input_ = positive(paddy, 'Paddy milled (kg)');
        const out = positive(rice, 'Milled rice (kg)');
        const b = readNumber(bran, 'Bran') ?? 0;
        const hk = readNumber(husk, 'Husks') ?? 0;
        if (round2(out + b + hk) > input_) throw new Error('Rice, bran and husks together are more than the paddy.');
        if (!await enough(riceStock(without(id)).kg.Paddy, input_, 'kg of paddy')) return;
        await save({
          ...x, id: id || db.newId(), type: 'milling', date: needDate(date), seasonId: season.value,
          paddyKg: input_, riceKg: out, grade: grade.value.trim(), branKg: b, huskKg: hk
        });
        toast('Milling saved');
        go('#/stock');
      }, '✓ Save Milling',
        h('p', {}, 'If you paid for milling, add it under Add Cost.'),
        field('Date', date), field('Season', season), field('Paddy milled (kg)', paddy), field('Milled rice (kg)', rice),
        field('Grade', grade), field('Bran (kg)', bran), field('Husks (kg)', husk))
    ];
  }

  function riceUseForm(id, adding) {
    const x = id ? byId(id) : {};
    if (!x) return stockScreen();
    const blocked = needSetup(adding ? 'Add Rice' : 'Rice Used or Lost');
    if (blocked) return blocked;
    const date = dateBox(x.date);
    const season = seasonSelect(x.seasonId);
    const product = select(options(RICE), x.product || 'Paddy');
    const reason = select(options(['Home use', 'Seed saved', 'Gift', 'Loss']), x.reason || 'Home use');
    const kg = numberInput(x.kg);
    const seedName = input(x.item, { placeholder: 'e.g. variety name' });
    const note = input(x.note, { placeholder: 'Can be empty' });
    const seedRow = field('Name for this seed in stock', seedName);
    const update = () => { seedRow.hidden = adding || reason.value !== 'Seed saved'; };
    reason.addEventListener('change', update);
    update();
    return [
      backButton(id ? '#/stocklog' : '#/stock'), title(adding ? 'Add Rice Already in Store' : 'Rice Used or Lost'),
      form(async () => {
        const n = positive(kg, 'Kg');
        const why = adding ? 'Already in store' : reason.value;
        if (!adding && !await enough(riceStock(without(id)).kg[product.value], n, `kg of ${product.value.toLowerCase()}`)) return;
        await save({
          ...x, id: id || db.newId(), type: 'riceuse', date: needDate(date), seasonId: season.value, product: product.value,
          reason: why, kg: n, item: why === 'Seed saved' ? need(seedName, 'Name for this seed') : '',
          unit: why === 'Seed saved' ? 'kg' : '', note: note.value.trim()
        });
        toast('Saved');
        go('#/stock');
      }, '✓ Save',
        adding ? null : h('p', {}, 'Rice sold goes under Add Sale. Rice paid to workers or landlords goes under Pay.'),
        field('Date', date), field('Season', season), field('Which rice', product),
        adding ? null : field('Used for', reason), field('Kg', kg), seedRow, field('Note', note))
    ];
  }

  // ---------- inputs ----------

  function stockInForm(id) {
    const x = id ? byId(id) : {};
    if (!x) return stockScreen();
    const date = dateBox(x.date);
    const item = input(x.item, { placeholder: 'e.g. Urea, seed name' });
    const qty = numberInput(x.qty);
    const unit = select(options(settings().units), x.unit || 'kg');
    const note = input(x.note, { placeholder: 'e.g. left from last season' });
    return [
      backButton(id ? '#/stocklog' : '#/stock'), title('Input You Already Have'),
      form(async () => {
        await save({ ...x, id: id || db.newId(), type: 'stockin', date: needDate(date), item: need(item, 'Item'), qty: positive(qty, 'Quantity'), unit: unit.value, note: note.value.trim() });
        toast('Added to stock');
        go('#/stock');
      }, '✓ Save',
        h('p', {}, 'For things you did not just buy. Bought inputs go under Add Input Bought.'),
        field('Date', date), field('Item', item), h('div', { class: 'two' }, field('Quantity', qty), field('Unit', unit)), field('Note', note))
    ];
  }

  function stockUseForm(id) {
    const x = id ? byId(id) : {};
    if (!x) return stockScreen();
    const blocked = needSetup('Record Input Used');
    if (blocked) return blocked;
    if (!inputStock(live).length) {
      return [backButton('#/stock'), title('Record Input Used'), card(h('p', {}, 'There is nothing in input stock yet.'))];
    }
    const from = itemSelect(x, 'Choose...', id);
    const date = dateBox(x.date);
    const season = seasonSelect(x.seasonId);
    const picker = fieldPicker(id ? x : null, null, 'use');
    const qty = numberInput(x.qty);
    const note = input(x.note, { placeholder: 'Can be empty' });
    picker.listen(() => picker.update(0));
    picker.update(0);
    return [
      backButton(id ? '#/stocklog' : '#/stock'), title(id ? 'Edit Input Used' : 'Record Input Used'),
      form(async () => {
        const item = from.chosen();
        if (!item) throw new Error('Please choose the item.');
        const n = positive(qty, 'Quantity used');
        if (!await enough(item.left, n, item.unit)) return;
        await save({ ...x, id: id || db.newId(), type: 'stockuse', date: needDate(date), seasonId: season.value, ...picker.read(0), item: item.item, unit: item.unit, qty: n, note: note.value.trim() });
        toast('Saved');
        go('#/stock');
      }, '✓ Save',
        h('p', {}, 'For seed used at planting, use Record Planting instead.'),
        field('Item', from.el), field('Quantity used', qty), field('Date', date), field('Season', season), picker.parts, field('Note', note))
    ];
  }

  return {
    seedsScreen, seedForm, plantingForm, stockScreen, stockLog, harvestForm, millingForm, riceUseForm, stockInForm, stockUseForm
  };
}
