// Stage 5 screens: farm diary, photos and reminders.
import { today, round2, addDays, icsFile, calendarLink, reminderPlan, dueList, balanceOn, DEFAULT_RULES } from './logic.js';

const KINDS = ['Crop growth', 'Rain', 'Pests', 'Diseases', 'Flood', 'Drought', 'Bird damage', 'Soil test', 'Other'];
const STAGES = ['Nursery', 'Seedling', 'Tillering', 'Stem growth', 'Panicle forming', 'Flowering', 'Grain filling', 'Ripening', 'Harvested'];

// Make a photo small before saving it.
async function shrink(file) {
  const picture = await createImageBitmap(file);
  let side = 1100;
  let quality = 0.75;
  for (let i = 0; ; i += 1) {
    const scale = Math.min(1, side / Math.max(picture.width, picture.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(picture.width * scale);
    canvas.height = Math.round(picture.height * scale);
    canvas.getContext('2d').drawImage(picture, 0, 0, canvas.width, canvas.height);
    const data = canvas.toDataURL('image/jpeg', quality);
    if (data.length <= 150000 || i >= 8) return data;
    side = Math.round(side * 0.85);
    quality = Math.max(0.5, quality - 0.05);
  }
}

export function makeDiaryScreens(ui) {
  const {
    h, db, save, toast, ask, go, cash, niceDate, live, byId, settings, byName, remove, render,
    button, backButton, title, card, input, numberInput, select, field, form, readNumber, need,
    searchList, seasonSelect, needSetup
  } = ui;

  const dateBox = value => h('input', { type: 'date', value: value ?? today() });
  const needDate = el => { if (!el.value) throw new Error('Please fill in: Date.'); return el.value; };
  const newestFirst = (a, b) => (b.date || '').localeCompare(a.date || '') || b.createdAt - a.createdAt;
  const fieldName = id => byId(id)?.name || '';
  const actions = (...b) => h('div', { class: 'actions' }, ...b);
  const options = list => list.map(x => [x, x]);

  function picture(data, alt) {
    return h('img', { class: 'photo', alt, src: data });
  }

  function thumbnail(photo) {
    const img = picture('', 'Farm photo');
    db.photoData(photo.id).then(data => { if (data) img.src = data; });
    return h('button', {
      class: 'thumb', type: 'button', 'aria-label': 'Open photo',
      onclick: async () => {
        const data = await db.photoData(photo.id);
        const box = h('dialog', {}, picture(data, 'Farm photo'),
          button('✖ Close', () => { box.close(); box.remove(); }),
          button('🗑 Delete Photo', () => { box.close(); box.remove(); remove(photo, 'this photo', '#/diary'); }, 'danger'));
        box.addEventListener('cancel', () => box.remove());
        document.body.append(box);
        box.showModal();
      }
    }, img);
  }

  // ---------- diary ----------

  function diaryForm(id) {
    const d = id ? byId(id) : {};
    if (!d) return diaryList();
    const blocked = needSetup('Farm Diary');
    if (blocked) return blocked;
    const fields = live('field').sort(byName);
    const date = dateBox(d.date);
    const season = seasonSelect(d.seasonId);
    const where = select(fields.map(f => [f.id, f.name]), d.splits?.[0]?.fieldId || fields[0].id);
    const kind = select(options(KINDS), d.kind || 'Crop growth');
    const stage = select([['', 'Not noted'], ...options(STAGES)], d.stage || '');
    const rain = numberInput(d.rainMm, { placeholder: 'If you measured it' });
    const ph = numberInput(d.ph, { placeholder: 'If tested' });
    const note = h('textarea', { rows: 3, value: d.note || '', placeholder: 'What did you see or do?' });
    const picker = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, id: 'photo-file' });
    const chosen = [];
    const preview = h('div', { class: 'thumbs' });
    const drawPreview = () => preview.replaceChildren(...chosen.map((data, i) => h('div', {},
      picture(data, 'New photo'), button('✖ Remove', () => { chosen.splice(i, 1); drawPreview(); }))));
    picker.addEventListener('change', async () => {
      for (const file of picker.files) {
        try { chosen.push(await shrink(file)); }
        catch { await ask('That photo could not be opened.', 'OK'); }
      }
      picker.value = '';
      drawPreview();
    });
    const rainRow = field('Rain (mm)', rain);
    const phRow = field('Soil pH', ph);
    const update = () => { rainRow.hidden = kind.value !== 'Rain'; phRow.hidden = kind.value !== 'Soil test'; };
    kind.addEventListener('change', update);
    update();

    return [
      backButton(id ? '#/diary' : '#/'), title(id ? 'Edit Note' : 'Farm Diary'),
      form(async () => {
        const mm = kind.value === 'Rain' ? readNumber(rain, 'Rain') : null;
        const record = {
          ...d, id: id || db.newId(), type: 'diary', date: needDate(date), seasonId: season.value,
          splitMode: 'one', splits: [{ fieldId: where.value, amount: 0 }], kind: kind.value, stage: stage.value,
          rainMm: mm, ph: kind.value === 'Soil test' ? readNumber(ph, 'Soil pH') : null, note: note.value.trim()
        };
        const photos = chosen.map(data => ({ id: db.newId(), type: 'photo', diaryId: record.id, bytes: data.length, data }));
        try { await save(record, ...photos); }
        catch { throw new Error('Could not save. The phone may be full.'); }
        toast('Note saved');
        go('#/diary');
      }, '✓ Save Note',
        field('Date', date), field('Season', season), field('Field', where), field('What did you see?', kind),
        field('Growth stage', stage), rainRow, phRow, field('Note', note),
        h('div', {}, button('📷 Add Photo', () => picker.click()), picker, preview)),
      id ? null : button('📖 See Past Notes', () => go('#/diary'))
    ];
  }

  function diaryList() {
    const notes = live('diary').sort(newestFirst);
    const photos = live('photo');
    return [
      backButton('#/'), title('Past Notes'),
      searchList(notes,
        d => `${d.kind} ${d.stage} ${d.note} ${fieldName(d.splits?.[0]?.fieldId)} ${niceDate(d.date)}`,
        d => card(
          h('b', {}, `${d.kind} · ${niceDate(d.date)}`),
          h('p', {}, [fieldName(d.splits?.[0]?.fieldId), byId(d.seasonId)?.name, d.stage].filter(Boolean).join(' · ')),
          d.rainMm !== null && d.rainMm !== undefined ? h('p', {}, `Rain: ${d.rainMm} mm`) : null,
          d.ph !== null && d.ph !== undefined ? h('p', {}, `Soil pH: ${d.ph}`) : null,
          d.note ? h('p', {}, d.note) : null,
          h('div', { class: 'thumbs' }, photos.filter(p => p.diaryId === d.id).map(thumbnail)),
          actions(button('✎ Edit', () => go(`#/note/${d.id}`)), button('🗑 Delete', () => remove(d, 'this note', '#/diary')))),
        'Search notes',
        found => {
          const rain = round2(found.reduce((a, d) => a + (d.rainMm || 0), 0));
          return rain ? [h('div', {}, `Rain in these notes: ${rain} mm`)] : [];
        }),
      button('📔 New Note', () => go('#/note/new'), 'primary')
    ];
  }

  // ---------- reminders ----------

  const rules = () => settings().reminderRules || DEFAULT_RULES;

  // Create or move the reminders that come from a planting date.
  async function remindersFor(planting) {
    const plan = reminderPlan(planting, byId(planting.seedId), rules(), today());
    const changes = [];
    for (const item of plan) {
      // Look at all records, so a reminder you deleted does not come back.
      const old = await ui.anyRecord(item.id);
      if (!old) changes.push(item);
      else if (!old.deleted && !old.edited && !old.done && (old.date !== item.date || old.title !== item.title)) {
        changes.push({ ...old, ...item });
      }
    }
    const wanted = new Set(plan.map(p => p.id));
    for (const r of live('reminder')) {
      if (r.plantingId === planting.id && !wanted.has(r.id) && !r.edited && !r.done) changes.push({ ...r, deleted: true });
    }
    if (changes.length) await save(...changes);
    return changes.length;
  }

  const paymentsDue = () => live('loan')
    .filter(l => l.due && balanceOn(l, live('payment')) > 0)
    .map(l => ({ id: `loan-${l.id}`, title: `Repay ${l.lender}: ${cash(balanceOn(l, live('payment')))}`, date: l.due, loanId: l.id }));

  const upcoming = () => dueList([...live('reminder'), ...paymentsDue()]);

  const when = date => {
    if (date < today()) return `LATE: was due ${niceDate(date)}`;
    if (date === today()) return 'Due TODAY';
    return `Due ${niceDate(date)}`;
  };

  function nextJobCard() {
    const next = upcoming()[0];
    if (!next) return null;
    return h('button', { class: `status ${next.date <= today() ? '' : 'plain'}`, type: 'button', onclick: () => go('#/reminders') },
      h('b', {}, `⏰ Next job: ${next.title}${next.fieldId ? `, ${fieldName(next.fieldId)}` : ''}`),
      h('span', {}, when(next.date)));
  }

  function download(name, text) {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/calendar' }));
    const link = h('a', { href: url, download: name });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  function remindersScreen() {
    const open = upcoming();
    const done = live('reminder').filter(r => r.done).sort(newestFirst);
    const label = r => [r.title, fieldName(r.fieldId)].filter(Boolean).join(', ');
    return [
      backButton('#/more'), title('Reminders'),
      card(h('p', {}, 'Reminders show when you open the app. For an alarm, add them to your phone calendar.')),
      button('＋ Add Reminder', () => go('#/reminder/new'), 'primary'),
      button('🌱 Make from Planting Dates', async () => {
        if (!live('planting').length) { await ask('First record a planting (More, Seeds and Planting).', 'OK'); return; }
        let n = 0;
        for (const p of live('planting')) n += await remindersFor(p);
        toast(n ? `${n} reminder(s) updated` : 'Reminders are already up to date');
        render();
      }),
      button('🔢 Change Reminder Days', () => go('#/rules')),
      open.length ? button('📅 Save Calendar File', () => download('rice-farm-reminders.ics',
        icsFile(open.map(r => ({ ...r, title: label(r) }))))) : null,
      open.length ? open.map(r => card(
        h('b', {}, label(r)), h('p', { class: r.date <= today() ? 'owe' : '' }, when(r.date)),
        r.note ? h('p', {}, r.note) : null,
        h('a', { class: 'btn', href: calendarLink({ ...r, title: label(r) }), target: '_blank', rel: 'noopener' }, '📅 Add to Google Calendar'),
        r.loanId
          ? button('💰 Repay', () => go(`#/pay/loan/${r.loanId}`))
          : actions(
            button('✓ Done', async () => { await save({ ...r, done: true }); render(); }),
            button('✎ Edit', () => go(`#/reminder/${r.id}`)),
            button('🗑 Delete', () => remove(r, `the reminder "${r.title}"`, '#/reminders'))))) : h('p', {}, 'No jobs waiting.'),
      done.length ? h('details', {}, h('summary', {}, `Done (${done.length})`), done.map(r => h('div', { class: 'item' },
        h('span', {}, `${label(r)} · ${niceDate(r.date)}`),
        button('↩ Not done', async () => { await save({ ...r, done: false }); render(); })))) : null
    ];
  }

  function reminderForm(id) {
    const r = id ? byId(id) : {};
    if (!r) return remindersScreen();
    const what = input(r.title, { placeholder: 'e.g. Spray, pay landlord' });
    const date = dateBox(r.date);
    const where = select([['', 'Whole farm'], ...live('field').sort(byName).map(f => [f.id, f.name])], r.fieldId || '');
    const note = input(r.note, { placeholder: 'Can be empty' });
    return [
      backButton('#/reminders'), title(id ? 'Edit Reminder' : 'Add Reminder'),
      form(async () => {
        await save({ ...r, id: id || db.newId(), type: 'reminder', title: need(what, 'What to do'), date: needDate(date), fieldId: where.value, note: note.value.trim(), done: Boolean(r.done), edited: true });
        toast('Reminder saved');
        go('#/reminders');
      }, '✓ Save Reminder', field('What to do', what), field('Date', date), field('Field', where), field('Note', note))
    ];
  }

  function rulesScreen() {
    const current = rules();
    const boxes = current.map(rule => ({ rule, box: numberInput(rule.days, { placeholder: 'Empty = no reminder' }) }));
    return [
      backButton('#/reminders'), title('Reminder Days'),
      card(h('p', {}, 'Days after the planting date. These are starting examples only. Ask your extension officer what suits your rice.'),
        h('p', {}, 'The harvest date comes from "Days to maturity" of the seed variety, counted from nursery sowing (or planting).')),
      form(async () => {
        const next = boxes.map(({ rule, box }) => ({ ...rule, days: readNumber(box, rule.title) }));
        await save({ ...settings(), reminderRules: next });
        for (const p of live('planting')) await remindersFor(p);
        toast('Reminder days saved');
        go('#/reminders');
      }, '✓ Save Days', boxes.map(({ rule, box }) => field(rule.title, box)))
    ];
  }

  return { diaryForm, diaryList, remindersScreen, reminderForm, rulesScreen, remindersFor, nextJobCard };
}
