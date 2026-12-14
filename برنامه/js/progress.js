'use strict';
// Dashboard and live scheduler. All persistent writes go through the application's storage layer.
globalThis.createProgressUI = function ({
  engine, curriculum, calendar, state, setupPair, fa, esc, getIntervals, savePlan, undoPlan,
  canUndo, goDay, goBook, showToast, switchView
}) {
  const $ = id => document.getElementById(id);
  const number = new Intl.NumberFormat('fa-IR', { maximumFractionDigits: 1 }).format;
  const pct = n => n == null ? '—' : number(n) + '٪';
  const mins = m => m < 60 ? number(m) + ' دقیقه' :
    number(Math.floor(m / 60)) + ' ساعت' + (m % 60 ? ' و ' + number(m % 60) + ' دقیقه' : '');
  const duration = m => m >= 60 && m % 60 ? `<bdi dir="ltr">${fa(Math.floor(m / 60))}:${fa(String(m % 60).padStart(2, '0'))}</bdi> ساعت` : mins(m);
  const outside = () => calendar.realTodayJalali !== engine.today();
  const week = ['شنبه', 'یکشنبه', 'دوشنبه', 'سه‌شنبه', 'چهارشنبه', 'پنجشنبه', 'جمعه'];
  const date = key => {
    const d = engine.day(key);
    return d ? d.jdFa + ' ' + d.monthName : '';
  };
  const full = key => date(key) + ' ' + fa(engine.day(key).jy);
  const icon = name => `<i class="fa-solid fa-${name}" aria-hidden="true"></i>`;
  const planButton = `<button class="sp-btn sp-main" data-smart="study">${icon('wand-magic-sparkles')} برنامه‌ریزی هوشمند</button>`;
  const undoButton = () => canUndo() ? `<button class="sp-btn" data-undo-plan>${icon('rotate-left')} لغو آخرین چینش</button>` : '';
  let span = 7, metric = 'minutes', bookSort = 'default', chart = null;

  function hero(d) {
    const total = curriculum.totalChapters;
    const percent = d.done * 100 / total;
    const pace = !d.remaining ? 'همهٔ فصل‌ها تکمیل شده‌اند' : d.left < 0 ? 'زمان هدف گذشته است' :
      !d.workingDays ? 'تا هدف روز مطالعه‌ای ندارید. تاریخ هدف یا روزهای استراحت را تغییر دهید.' :
      curriculum.totalChapters - d.planned > d.workingDays * d.settings.chapter_limit ?
        `${fa(d.workingDays)} روز مطالعه تا هدف دارید. سقف روزانه برای همهٔ فصل‌های بدون برنامه کافی نیست.` :
      d.left < 7 ? `${fa(d.remaining)} فصل تا پایان بازه` : `برای رسیدن به هدف، هفته‌ای ${fa(d.pace)} فصل کامل کنید.`;
    const fact = (n, label) => `<div><b>${fa(n)}</b><span>${label}</span></div>`;
    return `<section class="pr-hero">
      <div class="pr-ring">
        <svg viewBox="0 0 160 160" aria-hidden="true">
          <circle cx="80" cy="80" r="73" fill="none" stroke="#fff" opacity=".27" stroke-width="4" stroke-dasharray="1 6.64"/>
          <circle cx="80" cy="80" r="61" fill="none" stroke="#fff" opacity=".14" stroke-width="11"/>
          <circle cx="80" cy="80" r="61" pathLength="100" fill="none" stroke="#65e5c1" stroke-width="11"
            stroke-linecap="round" stroke-dasharray="${percent} 100" transform="rotate(-90 80 80)" opacity="${d.done ? 1 : 0}"/>
        </svg><div><b id="coveragePercent">${pct(percent)}</b><span>تکمیل کل</span></div>
      </div>
      <div class="pr-overview">
        <div class="pr-kicker">${icon('book-open')} پوشش سرفصل‌های آزمون</div>
        <div class="pr-facts">${fact(d.done, 'تکمیل‌شده')}${fact(d.planned - d.done, 'ناتمام')}${fact(total - d.planned, 'بدون برنامه')}</div>
        <p>${icon('flag-checkered')} ${pace}</p>
      </div>
    </section>`;
  }

  function priorities(d) {
    const task = (action, name, tone, title, count, label) =>
      `<button class="pr-task" ${action}><span class="pr-icon ${tone}">${icon(name)}</span>
      <span>${title}</span><b>${number(count)} ${label}</b>${icon('chevron-left')}</button>`;
    return `<section class="pr-card pr-priorities"><div class="sp-between"><h3>${outside() ? 'اولویت‌های روز مبنا' : 'اولویت‌های امروز'}</h3>
      <button class="pr-link" data-go-day="${d.reference}">برنامهٔ روز ${icon('arrow-left')}</button></div>
      ${task('data-smart="recover"', 'clock-rotate-left', 'rose', 'مرورهای عقب‌افتاده', d.late.length, 'مرور')}
      ${task('data-go-day="' + d.reference + '"', 'rotate', 'gold', outside() ? 'مرورهای این روز' : 'مرورهای امروز', d.reviews, 'مرور')}
      ${task('data-go-day="' + d.reference + '"', 'book-open', 'mint', 'مطالعهٔ باقی‌مانده', d.studies, 'نوبت')}
      ${d.pastStudies.length ? task('data-open-missed', 'calendar-minus', 'blue', 'مطالعه‌های ناتمام قبلی', d.pastStudies.length, 'نوبت') : ''}
    </section>`;
  }

  function metrics(d) {
    const m = d.metrics;
    const card = (name, tone, title, value, detail) =>
      `<div class="pr-card pr-metric"><div><span class="pr-icon ${tone}">${icon(name)}</span>${title}</div>
        <strong>${value}</strong><p>${detail}</p></div>`;
    const goal = d.trend.filter(s => !d.settings.rest_days.includes(String(s.persianWeekdayCol))).length * d.settings.daily_target_hours;
    const daysStudied = d.trend.filter(s => s.minutes > 0).length;
    return `<div class="pr-period sp-between"><h3>عملکرد مطالعه${span > d.trend.length ? ' · ' + fa(d.trend.length) + ' روز موجود' : ''}</h3>
      <div class="pr-switch">${[7, 14, 30].map(n => `<button data-period="${n}" aria-pressed="${n === span}">${fa(n)} روز</button>`).join('')}</div>
    </div><div class="pr-metrics">
      ${card('stopwatch', 'mint', 'زمان مطالعه', duration(m.minutes), `هدف بازه ${number(goal)} ساعت`)}
      ${card('list-check', 'blue', 'تست‌های حل‌شده', number(m.tests), `${fa(daysStudied)} روز با زمان ثبت‌شده`)}
      ${card('bullseye', 'purple', 'درصد پاسخ صحیح', pct(m.accuracy), m.scored ? `بر پایهٔ ${number(m.scored)} تست با درصد` : 'درصد تست را در فصل‌ها ثبت کنید')}
      ${card('circle-check', 'gold', 'مرورهای انجام‌شده', `${number(m.reviewed)} <small>از ${number(m.due)}</small>`, m.due ? `${pct(m.reviewed * 100 / m.due)} از سررسیدهای بازه` : 'بدون مرور در این بازه')}
    </div>`;
  }

  function charts(d) {
    const bars = d.future.map(s => {
      const capacity = s.rest ? 0 : d.settings.daily_target_hours * 60;
      const total = s.pendingStudy + s.pendingReview;
      const max = Math.max(s.minutes, capacity, 1);
      const exceeds = s.minutes > capacity || s.studies > d.settings.chapter_limit || s.reviews > d.settings.review_limit;
      const label = s.overEstimate ? 'ناتمام' : total ? duration(total) : s.studies || s.reviews ? 'انجام شد' : s.rest ? 'استراحت' : 'آزاد';
      return `<button data-go-day="${s.dateKey}" class="pr-load" title="${s.prettyLabel}، ${fa(s.unfinished)} مطالعه و ${fa(s.pendingReviews)} مرور باقی مانده · زمان کل ${mins(s.minutes)}${exceeds ? ' · بیش از ظرفیت' : ''}">
        <span>${s.dateKey === d.reference && !outside() ? 'امروز' : s.weekdayName}</span>
        <span class="pr-track"><i style="width:${100 * s.pendingStudy / max}%"></i><i style="width:${100 * s.pendingReview / max}%"></i></span>
        <b class="${exceeds ? 'pr-red' : ''}">${label}</b>
      </button>`;
    }).join('');
    return `<div class="pr-grid pr-charts"><section class="pr-card">
      <div class="sp-between"><h3>روند مطالعه</h3>
      <div class="pr-switch"><button data-metric="minutes" aria-pressed="${metric === 'minutes'}">ساعت</button>
      <button data-metric="tests" aria-pressed="${metric === 'tests'}">تست</button></div></div>
      <div class="pr-canvas"><canvas id="studyTrend" aria-label="نمودار مطالعه به تفکیک روز"></canvas>
        ${d.trend.some(r => r[metric]) ? '' : '<span>هنوز داده‌ای برای این بازه ثبت نشده است.</span>'}
      </div>
      <p class="pr-note">آمار زمان و تست بر اساس تاریخ مطالعهٔ فصل و آمار مرور بر اساس تاریخ سررسید است.</p>
    </section>
    <section class="pr-card pr-week"><div class="sp-between"><h3>برنامهٔ ${fa(d.future.length)} روز پیش رو</h3></div>
      <div class="pr-legend"><span>مطالعه</span><span>مرور</span><small>زمان باقی‌مانده</small></div>
      ${bars}
    </section></div>`;
  }

  function drawChart(d) {
    if (!window.Chart) return;
    const dark = state.settings.theme === 'dark';
    const color = dark ? '#b7c8db' : '#64758d';
    const ctx = $('studyTrend').getContext('2d');
    const fill = ctx.createLinearGradient(0, 0, 0, 200);
    fill.addColorStop(0, 'rgba(20,184,158,.26)');
    fill.addColorStop(1, 'rgba(20,184,158,.015)');
    const hours = metric === 'minutes';
    chart = new Chart(ctx, {
      type: 'line',
      data: {
        labels: d.trend.map(t => date(t.dateKey)),
        datasets: [{
          label: hours ? 'ساعت مطالعه' : 'تست', data: d.trend.map(t => hours ? t.minutes / 60 : t.tests),
          backgroundColor: fill, fill: true, borderColor: '#0ca78e', borderWidth: 3, cubicInterpolationMode: 'monotone',
          pointRadius: span > 14 ? 2 : 4, pointBackgroundColor: dark ? '#111827' : '#fff', pointBorderWidth: 2, pointHoverRadius: 6
        }]
      },
      options: {
        responsive: true, maintainAspectRatio: false, animation: false,
        interaction: { intersect: false, mode: 'index' },
        onClick: (_, elements) => { if (elements.length) goDay(d.trend[elements[0].index].dateKey); },
        plugins: { legend: { display: false }, tooltip: {
          rtl: true, titleFont: { family: 'Vazirmatn' }, bodyFont: { family: 'Vazirmatn' },
          callbacks: { label: item => hours ? mins(d.trend[item.dataIndex].minutes) : number(item.raw) + ' تست' }
        } },
        scales: {
          x: { grid: { display: false }, border: { display: false }, ticks: { color, font: { family: 'Vazirmatn', size: 10 }, maxTicksLimit: 7, maxRotation: 0 } },
          y: { beginAtZero: true, suggestedMax: hours ? 2 : 10, border: { display: false },
            grid: { color: dark ? '#23334c' : '#e8eef3' }, ticks: { precision: hours ? 1 : 0, maxTicksLimit: 6, color, callback: number, font: { family: 'Vazirmatn', size: 11 } } }
        }
      }
    });
  }

  function bookList(d) {
    const books = [...d.books];
    if (bookSort === 'weak') books.sort((a, b) => (a.accuracy ?? 101) - (b.accuracy ?? 101));
    if (bookSort === 'progress') books.sort((a, b) => a.done / a.book.chapterCount - b.done / b.book.chapterCount);
    if (bookSort === 'late') books.sort((a, b) => b.overdue - a.overdue);
    const rows = books.map(r => {
      const b = r.book;
      const percent = 100 * r.done / b.chapterCount;
      return `<button class="pr-book" data-go-book="${b.id}">
        <span class="pr-book-name"><span class="pr-icon" style="color:${b.color};background:${b.color}14"><i class="fa-solid ${b.icon}"></i></span>${esc(b.title)}</span>
        <span class="pr-book-bar"><span class="pr-track"><i style="width:${percent}%"></i><i style="width:${100 * (r.planned - r.done) / b.chapterCount}%"></i></span>${pct(percent)}</span>
        <span>${fa(r.done)} از ${fa(b.chapterCount)}</span>
        <span>${number(r.tests)} تست</span><span>${pct(r.accuracy)}</span>
        <span class="${r.overdue ? 'pr-red' : ''}">${r.overdue ? fa(r.overdue) + ' مرور' : '—'}</span>${icon('chevron-left')}
      </button>`;
    }).join('');
    return `<section class="pr-card pr-books"><div class="sp-between"><h3>پیشرفت دروس <small>کل دوره</small></h3>
      <select id="bookRanking" aria-label="ترتیب دروس" class="app-input">
        <option value="default">ترتیب کتاب‌ها</option><option value="weak">کمترین درصد صحیح</option>
        <option value="progress">کمترین پیشرفت</option><option value="late">بیشترین عقب‌افتادگی</option>
      </select></div>
      <div class="pr-book pr-book-head"><span>درس</span><span>تکمیل / در برنامه</span><span>فصل تکمیل‌شده</span><span>تعداد تست</span><span>درصد صحیح</span><span>عقب‌افتاده</span><span></span></div>
      ${rows}</section>`;
  }

  function render() {
    destroyChart();
    const d = engine.dashboard(state.rows, state.settings, span);
    const left = d.left === 0 ? 'روز هدف' : d.left < 0 ? 'هدف گذشته' : fa(d.left) + ' روز تا هدف';
    $('view-dashboard').innerHTML = `
      <div class="pr-title sp-between">
        <div><h2>داشبورد پیشرفت</h2><p>${outside() ? 'خارج از بازه · روز مبنا ' : ''}${engine.day(d.reference).prettyLabel} <span>•</span> آزمون دستیاری پزشکی</p></div>
        <div class="sp-actions">${undoButton()}<button class="sp-btn" data-smart="goal" title="ویرایش تاریخ هدف">
          ${icon('calendar-days')} ${left} <span>${full(d.settings.target_date)}</span></button>${planButton}</div>
      </div>
      <div class="pr-grid">${hero(d)}${priorities(d)}</div>
      ${metrics(d)}${charts(d)}${bookList(d)}`;
    $('bookRanking').value = bookSort;
    drawChart(d);
  }

  function destroyChart() {
    if (chart) { chart.destroy(); chart = null; }
  }

  function renderDay() {
    const p = engine.preferences(state.settings);
    const s = engine.workload(state.rows, p)[calendar.dateIndexMap[state.focusDateKey]];
    const capacity = p.daily_target_hours * 60;
    const text = s.rest ? 'روز استراحت' : s.minutes > capacity ? `${mins(s.minutes - capacity)} بالاتر از ظرفیت` :
      s.studies > p.chapter_limit || s.reviews > p.review_limit ? 'تعداد کارها بالاتر از سقف روزانه است' : `ظرفیت روزانه ${mins(capacity)}`;
    const pending = s.pendingStudy + s.pendingReview;
    const remaining = s.overEstimate ? `${fa(s.unfinished)} مطالعه و ${fa(s.pendingReviews)} مرور باقی مانده` :
      pending ? `${mins(pending)} کار باقی‌مانده` : s.studies || s.reviews ? 'کارهای این روز انجام شد' : 'برنامه‌ای برای این روز ثبت نشده';
    const note = s.overEstimate ? 'زمان ثبت‌شده به برآورد رسیده و مطالعه هنوز ناتمام است' : 'برآورد این روز';
    $('dayPlanBar').innerHTML = `
      <div class="sp-title"><span class="sp-glyph">${icon('calendar-check')}</span>
        <div><h3>${remaining}</h3><p>${note} · ${text}</p></div>
      </div>
      <div class="sp-actions">${undoButton()}${state.focusDateKey === engine.today() ? '' : `<button class="sp-btn" data-real-today>${outside() ? 'روز مبنا' : 'امروز'}</button>`}
        <button class="sp-btn" data-open-dashboard>${icon('chart-line')} داشبورد</button>${planButton}
      </div>`;
  }

  const dialog = $('smartDialog');
  let startPair, goalPair, mode, reference, draft, snapshot, previousFocus;
  const keys = Object.keys(StudyEngine.limits);
  const checks = id => Array.from($(id).querySelectorAll('input:checked'), el => el.value);

  function switchMode(next, selectedBook) {
    mode = next;
    const recovery = mode === 'recover';
    dialog.querySelectorAll('[data-mode]').forEach(btn => btn.setAttribute('aria-pressed', btn.dataset.mode === mode));
    $('smartSpan').value = recovery ? 7 : 14;
    const choices = $('smartChoices');
    choices.classList.toggle('sp-recovery', recovery);
    $('pickTitle').textContent = recovery ? 'مرورهای عقب‌افتاده' : 'کتاب‌های برنامه';
    const planned = new Set(state.rows.map(r => r.chapter_key));
    if (recovery) {
      const tasks = engine.overdue(state.rows, reference);
      choices.innerHTML = tasks.map(({ row, daysLate, accuracy, original }, i) => `
        <label><input type="checkbox" value="${i}" checked>
          <span>${esc(row.book_title)} · ${esc(row.chapter_title)}
            <small>${full(original)} · ${fa(daysLate)} روز تأخیر ${accuracy === null ? '' : ' · ' + pct(accuracy) + ' صحیح'}</small>
          </span></label>`).join('') || '<p>مرور عقب‌افتاده‌ای ندارید.</p>';
    } else {
      choices.innerHTML = curriculum.books.map(b => {
        const left = b.chapters.filter(ch => !planned.has(ch.key)).length;
        return `<label title="${fa(left)} فصل بدون برنامه"><input type="checkbox" value="${b.id}"
          ${!left ? 'disabled' : !selectedBook || selectedBook === b.id ? 'checked' : ''}>
          <span>${esc(b.title)}</span><small>${fa(left)}</small></label>`;
      }).join('');
    }
    preview();
  }

  function showDialog(action) {
    const isToday = state.activeView === 'today';
    reference = engine.today();
    const settings = engine.preferences(state.settings);
    snapshot = JSON.stringify([state.rows, state.settings]);
    previousFocus = document.activeElement;
    startPair.setDate(isToday && state.focusDateKey > reference ? state.focusDateKey : reference);
    goalPair.setDate(settings.target_date);
    keys.forEach(key => { $(key).value = settings[key]; });
    $('restDays').innerHTML = week.map((name, i) => `
      <label title="${name}"><input type="checkbox" value="${i}" aria-label="${name}" ${settings.rest_days.includes(String(i)) ? 'checked' : ''}>
        <span>${['ش', 'ی', 'د', 'س', 'چ', 'پ', 'ج'][i]}</span></label>`).join('');
    $('moreParams').open = false;
    $('smartRef').textContent = 'روز مبنا · ' + engine.day(reference).prettyLabel;
    switchMode(action === 'recover' ? action : 'study', state.activeView === 'planner' && state.filters.book !== 'all' ? state.filters.book : null);
    dialog.showModal();
    dialog.querySelectorAll('.sp-body,.sp-config,.sp-preview').forEach(el => { el.scrollTop = 0; });
    if (action === 'goal') $('goalMonth').focus();
  }

  function readOptions() {
    const settings = { rest_days: checks('restDays').join(''), target_date: goalPair.getDate() };
    for (const key of keys) {
      if (!$(key).checkValidity() || !$(key).value) {
        const [min, max] = StudyEngine.limits[key];
        throw new RangeError(`${$(key).parentElement.textContent.trim()} باید بین ${fa(min)} و ${fa(max)} باشد.`);
      }
      settings[key] = Number($(key).value);
    }
    if (settings.rest_days.length === 7) throw new RangeError('حداقل یک روز مطالعه در هفته انتخاب کنید.');
    const list = checks('smartChoices');
    const options = { start: startPair.getDate(), horizon: +$('smartSpan').value, mode,
      reference, intervals: getIntervals(), books: list, selected: new Set(list.map(Number)) };
    return { settings, options };
  }

  function timeline(result) {
    const groups = new Map();
    for (const item of result.items) {
      if (!groups.has(item.date)) groups.set(item.date, []);
      groups.get(item.date).push(item);
    }
    const parts = [];
    for (const slot of result.range) {
      const list = groups.get(slot.dateKey);
      if (!list) continue;
      const taskRows = list.map(t => {
        const chapter = t.chapter;
        const title = chapter ? chapter.bookTitle + ' · ' + chapter.fullLabel : t.row.book_title + ' · ' + t.row.chapter_title;
        const reviewDates = chapter && t.reviews.map(n => full(calendar.days[slot.index + n].dateKey)).join('، ');
        const detail = chapter ? (reviewDates ? 'مرور در ' + reviewDates : 'بدون مرور خودکار') :
          `موعد قبلی ${full(t.rv.date)} · ${fa(t.daysLate)} روز تأخیر`;
        const note = t.accuracy == null ? '' : ` · ${pct(t.accuracy)} صحیح ${chapter ? 'در این درس' : 'در این فصل'}`;
        return `<div class="sp-task"><div><b>${esc(title)}</b><p>${detail}${note}</p></div><strong>${fa(t.minutes)} د</strong></div>`;
      }).join('');
      parts.push(`<section class="sp-slot"><div class="sp-between"><b>${slot.weekdayName}، ${full(slot.dateKey)}</b>
        <span>کل زمان روز ${mins(slot.minutes)}</span></div>${taskRows}</section>`);
    }
    return parts.join('');
  }

  function preview() {
    draft = null;
    $('applySmart').disabled = $('saveCapacity').disabled = true;
    $('smartTimeline').innerHTML = '';
    $('previewRange').textContent = '';
    const recovery = mode === 'recover';
    const available = $('smartChoices').querySelectorAll('input:not(:disabled)');
    const allPicked = [...available].every(c => c.checked);
    $('pickAll').hidden = !available.length;
    $('pickAll').textContent = allPicked ? 'لغو انتخاب همه' : 'انتخاب همه';
    $('smartNotice').textContent = recovery ? 'کار انجام‌شده و مرورهای آینده جابه‌جا نمی‌شوند.' : 'فقط فصل‌های بدون برنامه افزوده می‌شوند.';
    try {
      const { options, settings } = readOptions();
      if (calendar.realTodayJalali > calendar.endDateKey) throw new RangeError('بازهٔ تقویم تمام شده است. برنامه‌های قبلی قابل مشاهده‌اند.');
      const plan = engine.plan(state.rows, settings, options);
      $('saveCapacity').disabled = false;
      const n = plan.items.length;
      const summary = recovery ? `${fa(n)} مرور از ${fa(plan.selected)} مرور انتخابی` : `${fa(n)} فصل جدید و ${fa(plan.reviewCount)} مرور`;
      $('previewRange').textContent = full(options.start) + ' تا ' + full(plan.range.at(-1).dateKey);
      const notes = [];
      if (plan.active === 0) notes.push('همهٔ روزهای این بازه برای استراحت انتخاب شده‌اند.');
      if (plan.remaining) notes.push(recovery ? `${fa(plan.remaining)} مرور همچنان عقب‌افتاده می‌ماند.` : `${fa(plan.remaining)} فصل برای برنامهٔ بعدی می‌ماند.`);
      if (!recovery && plan.remaining) {
        const used = new Set([...state.rows.map(r => r.chapter_key), ...plan.items.map(r => r.chapter.key)]);
        const blocked = curriculum.books.filter(b => options.books.includes(b.id))
          .map(b => b.chapters.find(ch => !used.has(ch.key))).filter(ch => ch && engine.estimate(ch, settings) > plan.minutes);
        if (blocked.length) notes.push('اولین فصل باقی‌ماندهٔ این درس‌ها به‌تنهایی از زمان روزانه بیشتر است. ' +
          blocked.map(ch => ch.bookTitle + '، فصل ' + ch.number + ' (' + mins(engine.estimate(ch, settings)) + ')').join(' · '));
      }
      if (plan.skipped) notes.push(`${fa(plan.skipped)} مرور تا تاریخ هدف جا نمی‌شود و ثبت نخواهد شد.`);
      if (plan.afterRange) notes.push(`${fa(plan.afterRange)} مرور بعد از این بازه و تا تاریخ هدف است.`);
      if (plan.shifted) notes.push(`زمان ${fa(plan.shifted)} مرور به اولین روز آزاد بعدی تغییر کرد.`);
      if (!recovery && engine.overdue(state.rows, reference).length) notes.push('مرورهای عقب‌افتاده را در بخش جبران مرورها جداگانه بچینید.');
      const strategy = recovery ? 'اولویت با تأخیر بیشتر و سپس درصد صحیح کمتر است. برای هر فصل در یک روز، فقط یک مرور می‌چینیم.' :
        'ترتیب فصل‌های هر کتاب حفظ می‌شود. دروس با درصد صحیح پایین‌تر و تعداد تست بیشتر، سهم بالاتری می‌گیرند.';
      const empty = !plan.selected ? (available.length ? 'از فهرست انتخاب کنید.' : recovery ? 'همهٔ مرورها به‌روز هستند.' : 'همهٔ فصل‌ها برنامه دارند.') :
        'ظرفیت کافی نیست. زمان روزانه یا طول بازه را افزایش دهید و روزهای استراحت را بررسی کنید.';
      $('smartSummary').innerHTML = `<div class="sp-summary"><b>${n ? summary : empty}</b><p>${strategy}</p></div>
        ${notes.length ? `<p class="sp-warn">${esc(notes.join(' '))}</p>` : ''}`;
      $('smartTimeline').innerHTML = timeline(plan);
      dialog.querySelector('.sp-preview').scrollTop = 0;
      $('applySmart').textContent = recovery ? 'انتقال ' + fa(n) + ' مرور' : 'ثبت ' + fa(n) + ' فصل';
      $('applySmart').disabled = !n;
      draft = { plan, settings };
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      $('smartSummary').innerHTML = `<p class="sp-warn">${esc(error.message)}</p>`;
      $('applySmart').textContent = 'ثبت برنامه';
    }
  }

  async function commit(onlySettings) {
    if (!draft || (!onlySettings && !draft.plan.items.length)) return;
    if (calendar.localDateKey() !== calendar.realTodayJalali || JSON.stringify([state.rows, state.settings]) !== snapshot) {
      dialog.close();
      showToast('برنامه تغییر کرده است. پیش‌نمایش را دوباره باز کنید.', 'error');
      return;
    }
    const { plan, settings } = draft;
    draft = null;
    $('applySmart').disabled = $('saveCapacity').disabled = true;
    const message = onlySettings ? 'تنظیمات برنامه‌ریزی ذخیره شد.' : plan.mode === 'recover' ?
      `${fa(plan.items.length)} مرور جابه‌جا شد. ${fa(plan.remaining)} مورد از انتخاب‌ها باقی ماند.` :
      `${fa(plan.items.length)} فصل با ${fa(plan.reviewCount)} مرور به برنامه اضافه شد.`;
    await savePlan(onlySettings ? null : plan, settings);
    dialog.close();
    showToast(message);
  }

  function bind() {
    startPair = setupPair($('smartMonth'), $('smartDay'), engine.today(), null, true);
    goalPair = setupPair($('goalMonth'), $('goalDay'), calendar.endDateKey, null, true);
    for (const key of keys) {
      const [min, max] = StudyEngine.limits[key];
      Object.assign($(key), { min, max, required: true });
    }
    dialog.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => switchMode(b.dataset.mode)));
    dialog.addEventListener('input', e => {
      if (e.target.matches('input')) preview();
    });
    dialog.addEventListener('change', e => { if (e.target.matches('select')) preview(); });
    $('pickAll').addEventListener('click', () => {
      const choices = Array.from($('smartChoices').querySelectorAll('input:not(:disabled)'));
      const checked = !choices.every(c => c.checked);
      for (const c of choices) c.checked = checked;
      preview();
    });
    $('jumpPreview').addEventListener('click', () => {
      dialog.querySelector('.sp-preview').scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
    $('smartClose').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => { if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true }); });
    $('applySmart').addEventListener('click', () => commit(false));
    $('saveCapacity').addEventListener('click', () => commit(true));
    document.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      const data = b.dataset;
      if (data.smart) showDialog(data.smart);
      else if (data.period) { span = +data.period; render(); }
      else if (data.metric) { metric = data.metric; render(); }
      else if ('openMissed' in data) {
        goDay(engine.today());
        $('missedStudies').open = true;
        $('missedStudies').scrollIntoView({ block: 'center' });
      } else if (data.goDay) goDay(data.goDay);
      else if (data.goBook) goBook(data.goBook);
      else if ('realToday' in data) goDay(engine.today());
      else if ('undoPlan' in data) undoPlan();
      else if ('openDashboard' in data) switchView('dashboard');
    });
    $('view-dashboard').addEventListener('change', e => {
      if (e.target.id === 'bookRanking') { bookSort = e.target.value; render(); }
    });
  }

  return { bind, render, renderDay, destroyChart };
};
