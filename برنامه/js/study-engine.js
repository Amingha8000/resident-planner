// Pure calculations. The UI commits a proposal only after the user previews it.
(function () {
  'use strict';
  const DEFAULTS = {
    daily_target_hours: 8, chapter_minutes: 90, review_minutes: 20,
    chapter_limit: 3, review_limit: 12, rest_days: '6', target_date: ''
  };
  const limits = {
    daily_target_hours: [0.5, 24], chapter_minutes: [10, 600], review_minutes: [5, 180],
    chapter_limit: [1, 20], review_limit: [1, 100]
  };
  const completed = row => row.status === 'تکمیل‌شده';
  const positive = n => Number.isFinite(+n) && +n > 0 ? +n : 0;
  const accuracy = row => {
    if (row.accuracy_recorded === false) return null;
    const n = row.test_accuracy;
    return positive(row.test_count) && n != null && n !== '' && Number.isFinite(+n) && +n >= 0 && +n <= 100 ? +n : null;
  };
  function performance(rows) {
    let minutes = 0, tests = 0, scored = 0, points = 0;
    for (const row of rows) {
      minutes += positive(row.study_minutes);
      tests += positive(row.test_count);
      const pct = accuracy(row);
      if (pct !== null) {
        scored += +row.test_count;
        points += pct * row.test_count;
      }
    }
    return { minutes, tests, scored, accuracy: scored ? points / scored : null };
  }

  function create(curriculum, calendar, getReviews) {
    const { days, dateIndexMap: index, endDateKey } = calendar;
    const valid = date => typeof date === 'string' && Number.isInteger(index[date]);
    const day = date => days[index[date]];
    const today = () => valid(calendar.realTodayJalali) ? calendar.realTodayJalali :
      (calendar.realTodayJalali < calendar.startDateKey ? calendar.startDateKey : endDateKey);

    function preferences(settings = {}) {
      const result = { ...DEFAULTS };
      for (const [key, [min, max]] of Object.entries(limits)) {
        const value = Number(settings[key]);
        if (value >= min && value <= max && Number.isInteger(value * (key === 'daily_target_hours' ? 2 : 1))) {
          result[key] = value;
        }
      }
      if (typeof settings.rest_days === 'string' && /^[0-6]*$/.test(settings.rest_days) && new Set(settings.rest_days).size < 7) {
        result.rest_days = settings.rest_days;
      }
      result.target_date = valid(settings.target_date) ? settings.target_date : endDateKey;
      return result;
    }

    function estimate(chapter, settings) {
      // A 12-subchapter chapter is the reference. Keep very small and large estimates bounded.
      const size = chapter?.subchapters.length ?? 12;
      const ratio = Math.min(2.5, Math.max(0.5, Math.sqrt(size / 12)));
      return Math.max(5, Math.round(settings.chapter_minutes * ratio / 5) * 5);
    }

    function overdue(rows, reference) {
      if (reference > today()) reference = today();
      const result = [];
      rows.forEach(row => getReviews(row).forEach((rv, idx) => {
        if (rv.done || !valid(rv.date) || rv.date >= reference) return;
        const original = valid(rv.original_date) && rv.original_date < rv.date ? rv.original_date : rv.date;
        result.push({ row, rv, idx, original, daysLate: index[reference] - index[original], accuracy: accuracy(row) });
      }));
      return result.sort((a, b) => b.daysLate - a.daysLate ||
        (a.accuracy ?? 101) - (b.accuracy ?? 101) || a.rv.date.localeCompare(b.rv.date));
    }

    function coverage(rows) {
      const planned = new Set(), done = new Set();
      for (const r of rows) {
        if (!Object.hasOwn(curriculum.chapterMap, r.chapter_key)) continue;
        planned.add(r.chapter_key);
        if (completed(r)) done.add(r.chapter_key);
      }
      return { planned: planned.size, done: done.size };
    }

    function workload(rows, settings) {
      const result = days.map(d => ({
        ...d, rest: settings.rest_days.includes(String(d.persianWeekdayCol)),
        studies: 0, reviews: 0, unfinished: 0, pendingReviews: 0, overEstimate: 0, minutes: 0, occupied: new Set(), pendingStudy: 0, pendingReview: 0
      }));
      rows.forEach(row => {
        const slot = result[index[row.study_date]];
        if (slot) {
          const spent = positive(row.study_minutes);
          const predicted = estimate(curriculum.chapterMap[row.chapter_key], settings);
          slot.studies++;
          slot.occupied.add(row.chapter_key);
          const reserved = completed(row) && spent > 0 ? spent : Math.max(spent, predicted);
          slot.minutes += reserved;
          if (!completed(row)) {
            slot.unfinished++;
            if (spent >= predicted) slot.overEstimate++;
            slot.pendingStudy += Math.max(0, predicted - spent);
          }
        }
        getReviews(row).forEach(rv => {
          const due = result[index[rv.date]];
          if (!due) return;
          due.reviews++;
          due.occupied.add(row.chapter_key);
          due.minutes += settings.review_minutes;
          if (!rv.done) {
            due.pendingReviews++;
            due.pendingReview += settings.review_minutes;
          }
        });
      });
      return result;
    }

    // Keep the initial spread when possible. A blocked review may still fit by swapping
    // chapters between days. Each edge represents one chapter on one eligible day.
    function recover(queue, available, capacity, result, reserveReview, reviewMinutes) {
      const byDay = available.map(() => new Set());
      const assigned = new Map();
      const spare = capacity.slice();
      const quotas = [];
      let room = capacity.reduce((sum, n) => sum + n, 0), allocated = 0;
      capacity.forEach((cap, i) => {
        room -= cap;
        const goal = Math.ceil((i + 1) * queue.length / capacity.length);
        const quota = Math.min(cap, Math.max(goal, queue.length - room) - allocated);
        quotas.push(quota);
        allocated += quota;
      });

      // Breadth-first augmenting paths preserve every earlier accepted review.
      // Moving a booking is the last resort, after trying unused days directly.
      function place(key) {
        const previous = new Map([[key, null]]);
        const seen = new Set();
        const keys = [key];
        for (let k = 0; k < keys.length; k++) {
          const chapter = keys[k];
          for (let i = 0; i < available.length; i++) {
            if (seen.has(i) ||
                available[i].occupied.has(chapter) || byDay[i].has(chapter)) continue;
            seen.add(i);
            if (spare[i]) {
              spare[i]--;
              let current = chapter, dayIndex = i;
              while (true) {
                byDay[dayIndex].add(current);
                const step = previous.get(current);
                if (!step) return true;
                byDay[step.from].delete(current);
                current = step.parent;
                dayIndex = step.from;
              }
            }
            for (const occupant of byDay[i]) {
              if (previous.has(occupant)) continue;
              previous.set(occupant, { parent: chapter, from: i });
              keys.push(occupant);
            }
          }
        }
        return false;
      }

      for (const task of queue) {
        const key = task.row.chapter_key;
        // A legacy review may have been entered before its chapter was studied.
        if (task.row.study_date && (!available.length || task.row.study_date >= available[0].dateKey)) continue;
        const preferred = available.findIndex((slot, i) => byDay[i].size < quotas[i] &&
          !slot.occupied.has(key) && !byDay[i].has(key));
        if (preferred >= 0) {
          byDay[preferred].add(key);
          spare[preferred]--;
        } else if (!place(key)) continue;
        if (!assigned.has(key)) assigned.set(key, []);
        assigned.get(key).push(task);
      }
      // Map each chapter's reviews to its final dates in original priority order.
      byDay.forEach((keys, i) => {
        for (const key of keys) {
          const task = assigned.get(key).shift();
          reserveReview(available[i], key);
          result.items.push({ ...task, date: available[i].dateKey, minutes: reviewMinutes });
        }
      });
      result.remaining = result.selected - result.items.length;
      return result;
    }

    function plan(rows, settings, options, fillEarly = false) {
      const p = preferences(settings);
      const { start, mode, horizon, reference, intervals = [], books = [], selected } = options;
      if (!valid(start) || !valid(reference) || start < reference || start < today() || start > p.target_date ||
          !Number.isInteger(horizon) || horizon < 1 || !['study', 'recover'].includes(mode)) {
        throw new RangeError('بازهٔ برنامه را بررسی کنید. شروع نباید پیش از روز مبنا یا پس از تاریخ هدف باشد.');
      }
      const minutes = p.daily_target_hours * 60;
      const slots = workload(rows, p);
      const last = index[p.target_date];
      const range = slots.slice(index[start], Math.min(last + 1, index[start] + horizon));
      const active = range.filter(s => !s.rest);
      const result = { range, active: active.length, items: [], remaining: 0, reviewCount: 0, shifted: 0,
        skipped: 0, afterRange: 0, selected: 0, minutes, mode };
      const canReview = slot => !slot.rest && slot.reviews < p.review_limit && slot.minutes + p.review_minutes <= minutes;
      const reserveReview = (slot, key) => {
        slot.occupied.add(key);
        slot.minutes += p.review_minutes;
        slot.reviews++;
      };

      if (mode === 'recover') {
        const queue = overdue(rows, reference).filter((_, i) => !selected || selected.has(i));
        result.selected = queue.length;
        const available = active.filter(canReview);
        const capacity = available.map(s => Math.min(p.review_limit - s.reviews,
          Math.floor((minutes - s.minutes) / p.review_minutes)));
        return recover(queue, available, capacity, result, reserveReview, p.review_minutes);
      }

      const planned = new Set(rows.map(r => r.chapter_key));
      const queues = curriculum.books.filter(b => books.includes(b.id)).map(book => {
        const history = rows.filter(r => r.book_id === book.id);
        const stats = performance(history);
        // Weight low accuracy more when it is supported by a larger test sample.
        const weakness = stats.scored ? (100 - stats.accuracy) / 100 * stats.scored / (stats.scored + 20) : 0;
        const chapters = book.chapters.filter(ch => !planned.has(ch.key));
        result.selected += chapters.length;
        return { book, chapters, assigned: 0, weight: 1 + weakness, accuracy: stats.accuracy };
      });
      const offsets = [...new Set(intervals.filter(n => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
      // Prefer finishing in time for the final review. If the early days fill up,
      // later days are still usable and any unscheduled reviews are reported.
      const available = active.filter(s => s.studies < p.chapter_limit && s.minutes < minutes);
      const reviewBuffer = offsets.at(-1) || 0;
      const preferredDays = available.filter(s => s.index + reviewBuffer <= last).length || available.length;
      let previousBook;
      available.forEach((slot, i) => {
        const target = Math.min(result.selected, Math.ceil((i + 1) * result.selected / preferredDays));
        const quota = fillEarly ? p.chapter_limit : target - result.items.length;
        for (let n = 0; n < quota && slot.studies < p.chapter_limit; n++) {
          const candidates = queues.filter(q => q.chapters.length &&
            estimate(q.chapters[0], p) + slot.minutes <= minutes);
          const score = q => (1 + q.assigned) / q.weight + (q.book.id === previousBook ? 0.45 : 0);
          candidates.sort((a, b) => score(a) - score(b));
          if (!candidates.length) break;
          const q = candidates[0];
          const chapter = q.chapters.shift();
          q.assigned++;
          previousBook = q.book.id;
          const cost = estimate(chapter, p);
          slot.studies++;
          slot.minutes += cost;
          slot.occupied.add(chapter.key);
          const reviews = [];
          let lastReview = slot.index;
          for (const offset of offsets) {
            const preferred = slot.index + offset;
            let cursor = Math.max(lastReview + 1, preferred);
            while (cursor <= last && !canReview(slots[cursor])) cursor++;
            if (cursor > last) { result.skipped++; continue; }
            if (cursor !== preferred) result.shifted++;
            if (cursor > range[range.length - 1].index) result.afterRange++;
            reserveReview(slots[cursor], chapter.key);
            reviews.push(cursor - slot.index);
            result.reviewCount++;
            lastReview = cursor;
          }
          result.items.push({ date: slot.dateKey, chapter, minutes: cost, reviews, accuracy: q.accuracy });
        }
      });
      result.remaining = result.selected - result.items.length;
      // A nominally free day may have too little time left for the next chapter.
      // Retry with earlier dates only when spreading missed chapters or reviews.
      if (!fillEarly && (result.remaining || result.skipped)) {
        const earlier = plan(rows, p, options, true);
        if (earlier.remaining < result.remaining ||
            (earlier.remaining === result.remaining && earlier.skipped < result.skipped)) return earlier;
      }
      return result;
    }

    function missedStudies(rows) {
      const reference = today();
      return rows.filter(r => valid(r.study_date) && r.study_date < reference && !completed(r))
        .sort((a, b) => a.study_date.localeCompare(b.study_date));
    }

    function dashboard(rows, settings, span) {
      const reference = today();
      const p = preferences(settings);
      const now = index[reference];
      const windowDays = days.slice(Math.max(0, now - span + 1), now + 1);
      const first = windowDays[0].dateKey;
      const history = rows.filter(r => r.study_date >= first && r.study_date <= reference);
      const all = coverage(rows);
      const late = overdue(rows, reference);
      const books = curriculum.books.map(book => {
        const list = rows.filter(r => r.book_id === book.id);
        return { book, ...coverage(list), ...performance(list), overdue: late.filter(t => t.row.book_id === book.id).length };
      });
      const due = rows.flatMap(getReviews).filter(r => r.date >= first && r.date <= reference);
      const future = workload(rows, p).slice(now, now + 7);
      const left = index[p.target_date] - now;
      const remaining = curriculum.totalChapters - all.done;
      const workingDays = days.slice(now, index[p.target_date] + 1)
        .filter(d => !p.rest_days.includes(String(d.persianWeekdayCol))).length;
      const pastStudies = missedStudies(rows);
      return { ...all, reference, left, remaining, books, late, future, settings: p, workingDays, pastStudies,
        pace: left >= 0 ? Math.min(remaining, Math.ceil(remaining * 7 / (left + 1))) : null,
        studies: rows.filter(r => r.study_date === reference && !completed(r)).length,
        reviews: due.filter(rv => !rv.done && rv.date === reference).length,
        metrics: { ...performance(history), due: due.length, reviewed: due.filter(r => r.done).length },
        trend: windowDays.map(d => ({ ...d, ...performance(history.filter(r => r.study_date === d.dateKey)) }))
      };
    }

    return { today, day, preferences, estimate, overdue, coverage, workload, plan, dashboard, missedStudies };
  }
  globalThis.StudyEngine = { create, defaults: DEFAULTS, limits, performance };
})();
