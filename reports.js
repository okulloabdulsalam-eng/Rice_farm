// Stage 6 screens: reports, budget, comparisons, charts and exports.
import { today } from './logic.js';
import { farmReport, varietyReport, budgetReport, owedReport, toCsv, allRecordRows } from './report-sums.js';

export function makeReportScreens(ui) {
  const {
    h, db, save, toast, go, cash, live, byId, settings, byName, remove, render,
    button, backButton, title, card, numberInput, select, field, form, readNumber, need
  } = ui;

  const chosen = { season: null, field: '', compare: 'Seasons', budget: '' };
  const seasons = () => live('season').sort((a, b) => (b.start || '').localeCompare(a.start || ''));
  const line = (left, right, cls) => h('p', { class: `line ${cls || ''}` }, h('span', {}, left), h('b', {}, right));
  const money = v => (v === null ? 'Not enough records' : cash(v));
  const kilos = v => (v === null ? 'Not enough records' : `${v.toLocaleString('en-US')} kg`);
  const profitWord = n => (n < 0 ? 'Loss' : 'Profit');

  // Simple bar chart. The number is always written beside the name.
  function chart(heading, items, format) {
    const list = items.filter(i => i.value !== null && i.value !== 0);
    if (!list.length) return null;
    const max = Math.max(...list.map(i => Math.abs(i.value)));
    return card(h('h2', {}, heading), list.map(i => {
      const bar = h('div', { class: `bar ${i.value < 0 ? 'minus' : ''} ${i.alt ? 'alt' : ''}` });
      bar.style.width = `${Math.max(1, (Math.abs(i.value) / max) * 100)}%`;
      return h('div', { class: 'barrow' }, line(i.label, format(i.value)), bar);
    }));
  }

  function download(name, rows) {
    const url = URL.createObjectURL(new Blob([toCsv(rows)], { type: 'text/csv;charset=utf-8' }));
    const link = h('a', { href: url, download: `${name}-${today()}.csv` });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    toast('File saved in Downloads. Open it with Excel or Google Sheets.');
  }

  const exportButtons = (name, rows) => [
    button('🖨 Save PDF', () => window.print()),
    button('📊 Save Excel/CSV', () => download(name, rows()))
  ];

  const printHead = what => h('p', { class: 'printonly' }, `${settings().farmName} · ${what} · ${today()}`);

  function figures(r) {
    return [
      ['Money spent (investment)', cash(r.cost)], ['Sales (income)', cash(r.income)], [profitWord(r.profit), cash(Math.abs(r.profit))],
      ['Money received so far', cash(r.received)], ['Acres', String(r.acres)], ['Cost per acre', money(r.costPerAcre)],
      ['Paddy harvested', `${r.kg.toLocaleString('en-US')} kg${r.bags ? ` (${r.bags} bags)` : ''}`],
      ['Yield per acre', kilos(r.yieldPerAcre)], ['Cost per kg of paddy', money(r.costPerKg)],
      ['Break-even price per kg paddy', money(r.breakEven)],
      ...(r.breakEvenMilled !== null ? [['Break-even price per kg milled', money(r.breakEvenMilled)]] : [])
    ];
  }

  function reportsScreen() {
    if (chosen.season === null || (chosen.season && !byId(chosen.season))) chosen.season = seasons()[0]?.id || '';
    if (chosen.field && !byId(chosen.field)) chosen.field = '';
    const season = select([['', 'All seasons'], ...seasons().map(s => [s.id, s.name])], chosen.season);
    const where = select([['', 'All fields'], ...live('field').sort(byName).map(f => [f.id, f.name])], chosen.field);
    season.addEventListener('change', () => { chosen.season = season.value; render(); });
    where.addEventListener('change', () => { chosen.field = where.value; render(); });
    const r = farmReport(live, { seasonId: chosen.season, fieldId: chosen.field });
    const what = `${byId(chosen.season)?.name || 'All seasons'} · ${byId(chosen.field)?.name || 'All fields'}`;
    const types = Object.entries(r.byType).sort((a, b) => b[1] - a[1]);
    return [
      backButton('#/'), title('Reports'), printHead(what),
      h('div', { class: 'two noprint' }, field('Season', season), field('Field', where)),
      card(h('h2', { class: r.profit < 0 ? 'owe' : '' }, `${profitWord(r.profit)}: ${cash(Math.abs(r.profit))}`),
        figures(r).map(([a, b]) => line(a, b))),
      r.riceOut ? h('p', {}, `Break-even leaves out ${r.riceOut} kg of rice used to pay workers or the landlord.`) : null,
      h('p', { class: 'small' }, 'Costs include workers, land rent and loan interest. Rice not yet sold is not counted as income.'),
      chart('Spent and earned', [{ label: 'Spent', value: r.cost, alt: true }, { label: 'Earned', value: r.income }], cash),
      chart('Where the money went', types.map(([label, value]) => ({ label, value })), cash),
      button('💰 Budget and Actual', () => go('#/budget')),
      button('🤝 Who Owes Money', () => go('#/owing')),
      button('⚖️ Compare', () => go('#/compare')),
      exportButtons('farm-report', () => [['Report', what], ['Currency', settings().currency], [],
        ...figures(r), [], ['Cost type', 'Amount'], ...types]),
      button('🗂 Save All Records (CSV)', () => download('farm-all-records', allRecordRows(live)))
    ];
  }

  function budgetScreen() {
    const list = seasons();
    if (!list.length) return [backButton('#/reports'), title('Budget'), card(h('p', {}, 'First add a season.'))];
    if (!byId(chosen.budget)) chosen.budget = list[0].id;
    const season = select(list.map(s => [s.id, s.name]), chosen.budget);
    season.addEventListener('change', () => { chosen.budget = season.value; render(); });
    const r = budgetReport(live, chosen.budget);
    const kind = select([['', 'Choose...'], ...settings().costTypes.map(t => [t, t])], '');
    const amount = numberInput('', { placeholder: 'Your plan' });
    const existing = () => r.rows.find(x => x.type === kind.value)?.record;
    kind.addEventListener('change', () => { amount.value = existing()?.amount ?? ''; });
    const over = (budget, actual) => (budget && actual > budget ? `Over by ${cash(actual - budget)}` : budget ? `Left: ${cash(budget - actual)}` : 'No budget set');
    return [
      backButton('#/reports'), title('Budget and Actual'), printHead(byId(chosen.budget).name),
      h('div', { class: 'noprint' }, field('Season', season)),
      card(line('Total budget', cash(r.budget)), line('Total spent', cash(r.actual)),
        h('p', { class: r.budget && r.actual > r.budget ? 'owe' : '' }, over(r.budget, r.actual))),
      r.rows.map(row => card(
        h('b', {}, row.type), line('Budget', cash(row.budget)), line('Spent', cash(row.actual)),
        h('p', { class: row.budget && row.actual > row.budget ? 'owe' : '' }, over(row.budget, row.actual)),
        row.record ? button('🗑 Delete Budget', () => remove(row.record, `the budget for ${row.type}`, '#/budget')) : null)),
      chart('Budget (light) and spent (dark)', r.rows.flatMap(row => [
        { label: `${row.type}: budget`, value: row.budget, alt: true }, { label: `${row.type}: spent`, value: row.actual }]), cash),
      h('div', { class: 'noprint' }, h('h2', {}, 'Set a budget'),
        form(async () => {
          const type = need(kind, 'Cost type');
          const value = readNumber(amount, 'Budget', true);
          await save({ id: `budget-${chosen.budget}-${type}`, type: 'budget', seasonId: chosen.budget, costType: type, amount: value, deleted: false });
          toast('Budget saved');
          render();
        }, '✓ Save Budget', field('Cost type', kind), field(`Budget (${settings().currency})`, amount))),
      exportButtons('farm-budget', () => [['Season', byId(chosen.budget).name], ['Cost type', 'Budget', 'Spent', 'Left'],
        ...r.rows.map(x => [x.type, x.budget, x.actual, x.budget - x.actual]), ['Total', r.budget, r.actual, r.budget - r.actual]])
    ];
  }

  function compareScreen() {
    const how = select(['Seasons', 'Fields', 'Seed varieties'].map(x => [x, x]), chosen.compare);
    how.addEventListener('change', () => { chosen.compare = how.value; render(); });
    let rows;
    let note = null;
    if (chosen.compare === 'Seasons') {
      rows = seasons().reverse().map(s => ({ name: s.name, ...farmReport(live, { seasonId: s.id }) }));
    } else if (chosen.compare === 'Fields') {
      rows = live('field').sort(byName).map(f => ({ name: f.name, ...farmReport(live, { fieldId: f.id }) }));
      note = 'Fields are compared over all seasons.';
    } else {
      const v = varietyReport(live);
      rows = v.rows;
      note = `A variety is counted only where it was the one variety in that field and season.${v.mixed ? ` ${v.mixed} mixed planting(s) are left out.` : ''}`;
    }
    const columns = [
      ['Spent', 'cost', cash], ['Earned', 'income', cash], ['Profit or loss', 'profit', cash], ['Paddy', 'kg', kilos],
      ['Cost per acre', 'costPerAcre', money], ['Yield per acre', 'yieldPerAcre', kilos],
      ...(chosen.compare === 'Seed varieties' ? [['Germination', 'germination', v => (v === null ? 'Not noted' : `${v}%`)]]
        : [['Break-even per kg', 'breakEven', money]])
    ];
    const bars = (heading, key, format) => chart(heading, rows.map(r => ({ label: r.name, value: r[key] })), format);
    return [
      backButton('#/reports'), title('Compare'), printHead(`Compare ${chosen.compare}`),
      h('div', { class: 'noprint' }, field('Compare', how)),
      note ? h('p', {}, note) : null,
      rows.length ? rows.map(r => card(h('h2', {}, r.name), columns.map(([label, key, format]) => line(label, format(r[key])))))
        : h('p', {}, 'Nothing to compare yet.'),
      bars('Profit or loss (red is loss)', 'profit', cash),
      bars('Yield per acre', 'yieldPerAcre', kilos),
      bars('Cost per acre', 'costPerAcre', money),
      exportButtons('farm-compare', () => [['Name', ...columns.map(c => c[0])], ...rows.map(r => [r.name, ...columns.map(c => r[c[1]])])])
    ];
  }

  function owingScreen() {
    const r = owedReport(live);
    const block = (heading, list, total) => card(h('h2', {}, `${heading}: ${cash(total)}`),
      list.length ? list.map(x => line(x.who, cash(x.amount))) : h('p', {}, 'Nothing.'));
    return [
      backButton('#/reports'), title('Who Owes Money'), printHead('Money owed'),
      block('I owe', r.iOwe, r.iOweTotal), block('Owed to me', r.toMe, r.toMeTotal),
      button('📤 Pay What I Owe', () => go('#/iowe')),
      button('📥 Receive Money', () => go('#/owed')),
      exportButtons('farm-debts', () => [['Side', 'Who', 'Amount'],
        ...r.iOwe.map(x => ['I owe', x.who, x.amount]), ...r.toMe.map(x => ['Owed to me', x.who, x.amount])])
    ];
  }

  return { reportsScreen, budgetScreen, compareScreen, owingScreen };
}
