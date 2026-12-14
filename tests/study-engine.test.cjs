const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const scope = { window: {} };
vm.createContext(scope);
for (const name of ['curriculum-part1', 'curriculum-part2', 'curriculum-engine', 'study-engine']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../برنامه/js', name + '.js'), 'utf8'), scope);
}
const { APP_CURRICULUM: curriculum, STUDY_CALENDAR: calendar } = scope.window;
const start = '1405/09/23';
const date = delta => calendar.days[calendar.dateIndexMap[start] + delta].dateKey;
calendar.realTodayJalali = start;
const engine = scope.StudyEngine.create(curriculum, calendar, r => r.reviews || []);
const study = { start, reference: start, horizon: 14, mode: 'study', books: ['psych', 'card'], intervals: [1,3,7,21,60] };
const recover = { ...study, mode: 'recover', horizon: 7 };
const row = (key, extra = {}) => ({ chapter_key: key, book_id: curriculum.chapterMap[key].bookId, study_date: date(-10), ...extra });
const rv = (offset, done = false) => ({ date: date(offset), done });

test('coverage counts chapters once while accuracy weights scored tests and accepts zero', () => {
  const rows = [
    row('card_ch_1', { status: 'تکمیل‌شده', test_count: 10, test_accuracy: 90, study_date: date(-1) }),
    row('card_ch_1', { test_count: 20, test_accuracy: 0, study_date: start }),
    row('psych_ch_2', { test_count: 20, test_accuracy: 0, accuracy_recorded: false, study_date: start }),
    row('opht_ch_2', { study_minutes: 50, study_date: date(1) })
  ];
  const d = engine.dashboard(rows, {}, 7);
  assert.equal(d.done, 1);
  assert.equal(d.planned, 3);
  assert.equal(d.metrics.tests, 50);
  assert.equal(d.metrics.scored, 30);
  assert.equal(d.metrics.accuracy, 30);
  assert.equal(d.metrics.minutes, 0);
  assert.equal(engine.dashboard([], {}, 7).metrics.accuracy, null);
});

test('plan balances weaker books, never repeats a chapter, and respects existing capacity', () => {
  const rows = [row('psych_ch_1', { test_count: 100, test_accuracy: 92 }),
    row('card_ch_1', { test_count: 100, test_accuracy: 40 }),
    row('opht_ch_1', { study_date: start, study_minutes: 240, status: 'تکمیل‌شده' })];
  const result = engine.plan(rows, { daily_target_hours: 4, chapter_limit: 2, review_limit: 3 }, study);
  assert.equal(result.items[0].chapter.key, 'card_ch_2');
  assert.ok(result.items.every(x => x.date > start && x.chapter.numberInt > 1));
  assert.equal(new Set(result.items.map(x => x.chapter.key)).size, result.items.length);
  for (const slot of result.range) {
    assert.ok(slot.minutes <= 240 && slot.studies <= 2 && slot.reviews <= 3);
    if (slot.isFriday) assert.equal(slot.minutes, 0);
  }
  assert.ok(result.remaining > 0);
  assert.ok(result.afterRange > 0);
});

test('goal truncates the horizon, never stacks reviews on the last day, preserves interval order', () => {
  const p = engine.plan([], {target_date: date(5)}, { ...study, intervals: [4,1,1,30] });
  assert.equal(p.range.length, 6);
  assert.ok(p.skipped > 0);
  assert.ok(p.shifted > 0);
  for (const item of p.items) {
    const offsets = Array.from(item.reviews);
    assert.deepEqual(offsets, [...new Set(offsets)].sort((a,b) => a-b));
    for (const off of offsets) {
      const d = calendar.days[calendar.dateIndexMap[item.date] + off];
      assert.ok(d.dateKey <= date(5) && !d.isFriday);
    }
  }
  assert.throws(() => engine.plan([], {}, { ...study, start: date(-1) }));
});

test('backlog sorts by original due date and then accuracy without moving future or completed reviews', () => {
  const rows = [
    row('card_ch_1', { reviews: [rv(-5), rv(-4), rv(0), rv(-9, true)], test_count: 20, test_accuracy: 90 }),
    row('psych_ch_1', { reviews: [rv(-5), rv(1)], test_count: 20, test_accuracy: 50 }),
    row('uro_ch_1', { reviews: [{...rv(-1), original_date: date(-7)}] })
  ];
  const before = JSON.stringify(rows);
  const list = engine.overdue(rows, start);
  assert.deepEqual(Array.from(list, t => t.row.book_id), ['uro','psych','card','card']);
  const result = engine.plan(rows, { review_limit: 2 }, { ...recover, selected: new Set([0,2,3]) });
  assert.equal(result.selected, 3);
  assert.equal(result.remaining, 0);
  assert.equal(result.items[0].date, start);
  assert.equal(result.items.filter(x => x.row.book_id === 'card' && x.date === start).length, 0);
  assert.equal(result.items.filter(x => x.row.book_id === 'psych').length, 0);
  assert.equal(new Set(result.items.map(t => t.date)).size, 3);
  assert.equal(JSON.stringify(rows), before);
});

test('too many overdue reviews remain intact and visible instead of exceeding caps', () => {
  const rows = [row('psych_ch_1', { reviews:[rv(-5),rv(-4),rv(-3),rv(-2)] })];
  const p = engine.plan(rows, { review_minutes: 30, daily_target_hours: .5 }, { ...recover, horizon: 2 });
  assert.equal(p.items.length, 2);
  assert.equal(p.remaining, 2);
  assert.equal(engine.overdue(rows, start).length, 4);
  const blocked = engine.plan(rows, { rest_days: '23' }, { ...recover, horizon: 2 });
  assert.equal(blocked.items.length, 0);
});

test('full curriculum fits the long horizon and reserves all time in the actual calendar', () => {
  const p = engine.plan([], {}, { ...study, horizon: 546, books: curriculum.books.map(b => b.id) });
  assert.equal(p.items.length, 286);
  for (const slot of p.range) {
    assert.ok(slot.minutes <= 480);
    assert.ok(slot.studies <= 3 && slot.reviews <= 12);
    if (slot.isFriday) assert.equal(slot.minutes, 0);
  }
  assert.equal(p.skipped, 0);
  assert.equal(p.reviewCount, 286 * 5);
});

test('an occupied last slot does not waste an earlier opening in backlog recovery', () => {
  const rows = [row('psych_ch_2', { reviews: [rv(-5), rv(-4), rv(2), rv(3)] })];
  const p = engine.plan(rows, {}, { ...recover, horizon: 4 });
  assert.equal(p.remaining, 0);
  assert.deepEqual(Array.from(p.items, t => t.date), [start, date(1)]);
});

test('overdue dates never advance to the day a user happens to be browsing', () => {
  const rows = [row('card_ch_1', { reviews: [rv(-2), rv(0), rv(1)] })];
  const list = engine.overdue(rows, date(5));
  assert.equal(list.length, 1);
  assert.equal(list[0].daysLate, 2);
  assert.equal(engine.dashboard(rows, {}, 7).pastStudies.length, 1);
  assert.throws(() => engine.plan(rows, {}, { ...recover, start: date(-1), reference: date(-1) }));
});

test('place both overdue reviews by moving a flexible assignment off the only available day', () => {
  const rows = [
    row('opht_ch_1', { reviews: [rv(0, true)] }),
    row('card_ch_1', { reviews: [rv(-5)] }),
    row('uro_ch_1', { reviews: [rv(-1), rv(1)] })
  ];
  const p = engine.plan(rows, { review_limit: 2, review_minutes: 15, daily_target_hours: .5 }, { ...recover, horizon: 2 });
  assert.equal(p.remaining, 0);
  assert.deepEqual(Array.from(p.items, t => [t.row.book_id, t.date]), [['uro', start], ['card', date(1)]]);
  assert.ok(p.range.every(s => s.minutes === 30 && s.reviews === 2));
});

test('a later ten-minute opening does not waste an earlier day that could fit both chapters', () => {
  const small = { ...curriculum.books[0], chapters: curriculum.books[0].chapters.slice(0, 2) };
  const planner = scope.StudyEngine.create({ ...curriculum, books: [small] }, calendar, r => r.reviews || []);
  const rows = [row('uro_ch_1', { study_date: date(1), study_minutes: 470, status: 'تکمیل‌شده' })];
  const p = planner.plan(rows, {}, { ...study, books: [small.id], horizon: 2, intervals: [] });
  assert.deepEqual(Array.from(p.items, i => i.date), [start, start]);
  assert.equal(p.remaining, 0);
});

test('completed work with no duration reserves capacity but does not fabricate logged time', () => {
  const rows = [row('card_ch_1', { study_date: start, status: 'تکمیل‌شده' }),
    row('card_ch_2', { study_date: date(1), study_minutes: 400 })];
  const d = engine.dashboard(rows, {}, 7);
  assert.equal(d.metrics.minutes, 0);
  assert.equal(d.future[0].minutes, engine.estimate(curriculum.chapterMap.card_ch_1, d.settings));
  assert.equal(d.future[0].pendingStudy, 0);
  assert.equal(d.future[1].unfinished, 1);
  assert.equal(d.future[1].overEstimate, 1);
});

test('all 546 days, 286 unique chapters, subchapter numbers and the two resource maps agree', () => {
  assert.equal(calendar.days.length, 546);
  calendar.days.forEach((day, i) => {
    const ts = Date.parse(day.gregorian);
    assert.equal(ts, Date.UTC(2026, 10, 22) + i * 86400000);
    assert.equal((new Date(ts).getUTCDay() + 1) % 7, day.persianWeekdayCol);
    assert.equal(calendar.dateIndexMap[day.dateKey], i);
    assert.equal(day.jd, calendar.months.find(m => m.monthKey === day.monthKey).days.indexOf(day) + 1);
  });
  assert.equal(Object.keys(curriculum.chapterMap).length, 286);
  assert.equal(curriculum.totalSubchapters, 3947);
  const scope2 = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../برنامه/js/resources-manifest.js'), 'utf8'), scope2);
  const a = scope2.window.CHAPTER_HTML_MANIFEST.chapters;
  const b = JSON.parse(fs.readFileSync(path.join(__dirname, '../برنامه/manifest.json'), 'utf8')).chapters;
  const addresses = new Set();
  for (const [key, ch] of Object.entries(curriculum.chapterMap)) {
    assert.ok(ch.subchapters.length && a[key].mindmap && b[key].mindmap);
    ch.subchapters.forEach((s, i) => assert.equal(+scope.toEnglishDigits(s.number), i + 1));
    for (const [type, relative] of Object.entries(a[key])) {
      assert.equal(relative, '../' + b[key][type]);
      assert.ok(!addresses.has(relative));
      addresses.add(relative);
    }
  }
  assert.equal(addresses.size, 488);
});

test('recovery matches exhaustive allocation on short calendars with overlapping constraints', () => {
  // 3 days, 3 chapters, all combinations of an already booked review per chapter/day.
  const keys = ['card_ch_1', 'uro_ch_1', 'psych_ch_2'];
  for (let mask = 0; mask < 512; mask++) {
    const rows = keys.map((key, k) => row(key, { reviews: [
      rv(-5 + k), rv(-2 + (k % 2)),
      ...[0,1,2].filter(d => mask & (1 << (3*k+d))).map(d => rv(d))
    ] }));
    const slots = [0,1,2].map(d => keys.filter((_,k) => !(mask & (1 << (3*k+d)))));
    // At most one existing study/review of this chapter may be booked per day.
    const space = slots.map(s => Math.max(0, s.length - 1));
    function maximum(k) {
      if (k === keys.length) return 0;
      let best = 0;
      for (let subset = 0; subset < 7; subset++) {
        const picked = [0,1,2].filter(i => (subset & (1<<i)));
        if (!picked.every(i => space[i] && slots[i].includes(keys[k]))) continue;
        picked.forEach(i => space[i]--);
        best = Math.max(best, picked.length + maximum(k+1));
        picked.forEach(i => space[i]++);
      }
      return best;
    }
    const p = engine.plan(rows, { review_limit: 2 }, { ...recover, horizon: 3 });
    assert.equal(p.items.length, maximum(0), 'mask ' + mask);
    const unique = new Set();
    for (const item of p.items) {
      const combination = item.row.chapter_key + item.date;
      assert.ok(!unique.has(combination) && !item.row.reviews.some(r => r.date === item.date));
      unique.add(combination);
    }
  }
});
