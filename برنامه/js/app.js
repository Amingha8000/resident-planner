/**
 * رزیدنت‌پلنر — نسخه فوق‌ساده، سریع و بدون پیچیدگی (Fast UX Edition)
 * بازه مطالعاتی: ۱ آذر ۱۴۰۵ تا ۳۱ اردیبهشت ۱۴۰۷ (۱۸ ماه / ۵۴۶ روز)
 * پشتیبانی از داده‌های قبلی در `tables/study_plan_rows` و `tables/planner_settings`
 */

(function () {
  const curriculum = window.APP_CURRICULUM;
  const calendar = window.STUDY_CALENDAR;
  const { toPersianDigits, toEnglishDigits, formatSubchaptersForCopy } = window.CurriculumHelpers;
  const RESOURCE_TYPES = window.STUDY_RESOURCE_TYPES || [
    { key: 'prestudy', label: 'پیش‌مطالعه', shortLabel: 'پیش‌مطالعه', icon: 'fa-compass', color: '#0284c7' },
    { key: 'textbook', label: 'کتاب درسی', shortLabel: 'کتاب درسی', icon: 'fa-book-open', color: '#0d9488' },
    { key: 'mindmap', label: 'مایندمپ', shortLabel: 'مایندمپ', icon: 'fa-diagram-project', color: '#7c3aed' },
    { key: 'flashcard', label: 'فلش‌کارت', shortLabel: 'فلش‌کارت', icon: 'fa-clone', color: '#d97706' },
    { key: 'qbank', label: 'تست', shortLabel: 'تست', icon: 'fa-list-check', color: '#2563eb' },
    { key: 'exam', label: 'آزمون', shortLabel: 'آزمون', icon: 'fa-trophy', color: '#e11d48' }
  ];

  // حفظ کلیدهای کش قبلی برای جلوگیری از هرگونه از دست رفتن اطلاعات
  const LOCAL_BACKUP_ROWS_KEY = 'residency_excel_rows_v1';
  const LOCAL_BACKUP_SETTINGS_KEY = 'residency_excel_settings_v1';
  const LOCAL_MANIFEST_KEY = 'residency_html_manifest_v1';

  // فهرست تخت همه ۲۸۶ فصل برای جستجوی ۱ میلی‌ثانیه‌ای + ایندکس ترتیب کتاب‌ها
  const ALL_CHAPTERS = [];
  const BOOK_ORDER_MAP = {};
  curriculum.books.forEach((b, idx) => {
    BOOK_ORDER_MAP[b.id] = idx;
    b.chapters.forEach(ch => ALL_CHAPTERS.push(ch));
  });

  const state = {
    rows: [],
    settings: {
      id: 'default_settings',
      default_intervals_json: '[1,3,7,21,60]',
      interval_1: 1,
      interval_2: 3,
      interval_3: 7,
      interval_4: 21,
      interval_5: 60,
      copy_format: 'checklist_with_header',
      ...StudyEngine.defaults,
      theme: 'light',
      resource_base_url: '',
      resource_url_template: '',
      resource_open_mode: 'new_tab',
      planner_sort_mode: 'book_chapter_asc',
      planner_group_by_book: true
    },
    collapsedBooks: new Set(), // امکان جمع/باز کردن باکس هر کتاب در «فصل‌های من»
    manifestOverrides: {}, // لینک‌های واردشده از JSON یا ثبت دستی روی سیستم
    editingLinksContext: { chapterKey: null, rowId: null },
    viewerContext: { rowId: null, chapterKey: null, stageKey: null, url: '' },
    activeView: 'today',
    selectedChapterKey: ALL_CHAPTERS[0]?.key || '',
    focusDateKey: calendar.defaultFocusDate || '1405/09/01',
    selectedCalDateKey: calendar.defaultFocusDate || '1405/09/01',
    calendarMonthKey: (calendar.defaultFocusDate || '1405/09/01').slice(0, 7),
    expandedRowDetails: new Set(), // برای باز/بسته کردن جزئیات اضافه روی کارت بدون شلوغی
    filters: {
      search: '',
      book: 'all',
      status: 'all'
    },
    bankFilters: {
      book: curriculum.books[0]?.id || 'all',
      search: ''
    },
    modalSubContext: {
      chapterKey: null,
      rowId: null
    },
    customRevRowId: null,
    pomodoro: {
      totalSeconds: 50 * 60,
      remainingMs: 50 * 60 * 1000,
      deadline: 0,
      running: false,
      timerId: null
    },
    booksChart: null
  };

  // =========================================================================
  // توابع کمکی پایه و انتخابگر تاریخ ۲ مرحله‌ای (ماه + روز بدون اسکرول طولانی!)
  // =========================================================================
  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /**
   * اتصال یک جفت <select> ماه و روز به یکدیگر (بسیار ساده و سریع برای کاربر!)
   */
  function setupMonthDayPair(monthSelectEl, daySelectEl, initialDateKey, onChangeCallback, compact = false) {
    monthSelectEl.innerHTML = '';
    calendar.months.forEach(m => {
      monthSelectEl.add(new Option(m.label, m.monthKey));
    });

    function fillDaysForMonth(monthKey, preferredDayKey) {
      const mObj = calendar.months.find(m => m.monthKey === monthKey) || calendar.months[0];
      daySelectEl.innerHTML = '';
      mObj.days.forEach(d => {
        daySelectEl.add(new Option(compact ? d.jdFa : `${d.jdFa} (${d.weekdayName})`, d.dateKey));
      });
      if (preferredDayKey && mObj.days.some(d => d.dateKey === preferredDayKey)) {
        daySelectEl.value = preferredDayKey;
      } else {
        daySelectEl.value = mObj.days[0].dateKey;
      }
    }

    const startMonth = (initialDateKey || '1405/09/01').slice(0, 7);
    monthSelectEl.value = startMonth;
    fillDaysForMonth(startMonth, initialDateKey);

    monthSelectEl.addEventListener('change', () => {
      fillDaysForMonth(monthSelectEl.value, null);
      if (onChangeCallback) onChangeCallback(daySelectEl.value);
    });

    daySelectEl.addEventListener('change', () => {
      if (onChangeCallback) onChangeCallback(daySelectEl.value);
    });

    return {
      setDate(dateKey) {
        if (!dateKey || !(dateKey in calendar.dateIndexMap)) return;
        const mk = dateKey.slice(0, 7);
        monthSelectEl.value = mk;
        fillDaysForMonth(mk, dateKey);
      },
      getDate() {
        return daySelectEl.value;
      }
    };
  }

  let quickDatePair = null;
  let focusDatePair = null;
  let revDirectDatePair = null;
  let batchStartDatePair = null;

  // =========================================================================
  // مدیریت مرورهای دلخواه (سازگار با داده‌های قبلی + آزادی کامل)
  // =========================================================================
  function normalizeIntervals(arr) {
    if (!Array.isArray(arr)) throw new Error('Invalid intervals');
    const values = arr.map(n => {
      const raw = toEnglishDigits(String(n)).trim();
      if (!/^\d+$/.test(raw) || +raw < 1 || +raw > 600) throw new Error('Invalid interval');
      return +raw;
    });
    return [...new Set(values)].sort((a, b) => a - b);
  }

  function getDefaultIntervalsArray() {
    try {
      return normalizeIntervals(JSON.parse(state.settings.default_intervals_json));
    } catch (_) {
      return [1, 3, 7, 21, 60];
    }
  }

  function parseIntervalsString(str) {
    const raw = toEnglishDigits(str).trim().replace(/(\d)\s*-\s*(?=\d)/g, '$1,');
    if (!raw) return [];
    const tokens = raw.split(/[,\s،;؛/]+/).filter(Boolean);
    if (!tokens.length) throw new Error('Empty intervals');
    return normalizeIntervals(tokens);
  }

  function addDaysToJalaliKey(baseDateKey, offsetDays) {
    const index = calendar.dateIndexMap[baseDateKey];
    if (!Number.isInteger(index) || !Number.isInteger(offsetDays) || offsetDays < 1) return null;
    return calendar.days[index + offsetDays]?.dateKey || null;
  }

  function reportSkippedReviews(count) {
    if (count > 0) {
      showToast(`${toPersianDigits(count)} مرور بعد از ۳۱ اردیبهشت ۱۴۰۷ بود و ثبت نشد.`, 'info');
    }
  }

  function getRowReviews(row) {
    if (Array.isArray(row.custom_reviews)) return row.custom_reviews.map(rv => ({ ...rv }));
    if (row.custom_reviews && typeof row.custom_reviews === 'string' && row.custom_reviews.trim() !== '') {
      try {
        const parsed = JSON.parse(row.custom_reviews);
        if (Array.isArray(parsed)) return parsed;
      } catch (_) {}
    }
    const legacy = [];
    for (let i = 1; i <= 5; i++) {
      const d = row[`rev${i}_date`];
      if (d) {
        legacy.push({
          id: `leg_${i}`,
          label: `مرور ${toPersianDigits(i)}`,
          date: d,
          done: Boolean(row[`rev${i}_done`])
        });
      }
    }
    return legacy;
  }

  function syncRowReviewsFields(row, reviewsList) {
    const sorted = [...reviewsList].sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    const patch = {
      custom_reviews: JSON.stringify(sorted),
      rev1_date: sorted[0]?.date || '',
      rev1_done: Boolean(sorted[0]?.done),
      rev2_date: sorted[1]?.date || '',
      rev2_done: Boolean(sorted[1]?.done),
      rev3_date: sorted[2]?.date || '',
      rev3_done: Boolean(sorted[2]?.done),
      rev4_date: sorted[3]?.date || '',
      rev4_done: Boolean(sorted[3]?.done),
      rev5_date: sorted[4]?.date || '',
      rev5_done: Boolean(sorted[4]?.done)
    };
    Object.assign(row, patch);
    return patch;
  }

  function parseCompletedSubs(raw) {
    try {
      const arr = Array.isArray(raw) ? raw : JSON.parse(raw || '[]');
      return Array.isArray(arr) ? [...new Set(arr.map(n => toPersianDigits(toEnglishDigits(n))))] : [];
    } catch (_) {
      return [];
    }
  }

  // =========================================================================
  // مدیریت ۶ منبع یادگیری هر فصل (پیش‌مطالعه، کتاب درسی، مایندمپ، فلش‌کارت، تست، آزمون)
  // =========================================================================
  function parseStagesDone(raw) {
    if (!raw) return {};
    try {
      const obj = typeof raw === 'object' ? raw : JSON.parse(raw);
      return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
    } catch (_) {
      return {};
    }
  }

  function parseRowResourceLinks(raw) {
    if (!raw) return {};
    try {
      const obj = typeof raw === 'object' ? raw : JSON.parse(raw);
      return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
    } catch (_) {
      return {};
    }
  }

  function isResourceUrl(value) {
    try {
      return typeof value === 'string' &&
        ['http:', 'https:', 'file:', 'blob:'].includes(new URL(value, document.baseURI).protocol);
    } catch (_) {
      return false;
    }
  }

  function resolveChapterResourceUrl(chapterKey, stageKey, row = null) {
    const ch = curriculum.chapterMap[chapterKey];
    if (!ch) return '';
    const fileManifest = window.CHAPTER_HTML_MANIFEST || {};
    const stageObj = RESOURCE_TYPES.find(t => t.key === stageKey);

    // ۱. اولویت اول: لینک اختصاصی روی خود ردیف مطالعه
    if (row && row.resource_links) {
      const rowLinks = parseRowResourceLinks(row.resource_links);
      if (rowLinks[stageKey]) return finalizeResourceUrl(rowLinks[stageKey]);
    }

    // ۲. اولویت دوم: لینک‌های ذخیره‌شده در مرورگر (JSON ایمپورت‌شده یا مدال لینک فصل)
    if (state.manifestOverrides[chapterKey]?.[stageKey]) {
      return finalizeResourceUrl(state.manifestOverrides[chapterKey][stageKey]);
    }

    // ۳. اولویت سوم: فایل `js/resources-manifest.js` که Agent لوکال سیستم کاربر پر کرده است
    if (fileManifest.chapters?.[chapterKey]?.[stageKey]) {
      return finalizeResourceUrl(fileManifest.chapters[chapterKey][stageKey]);
    }

    // ۴. اولویت چهارم: الگوی خودکار پوشه (URL Template)
    const tpl = (state.settings.resource_url_template || fileManifest.urlTemplate || '').trim();
    if (tpl) {
      const base = (state.settings.resource_base_url || fileManifest.baseUrl || '').replace(/\/+$/, '');
      const chPad = String(ch.numberInt).padStart(2, '0');
      const built = tpl
        .replace(/\{base\}/g, base)
        .replace(/\{book_id\}/g, ch.bookId)
        .replace(/\{book_title\}/g, encodeURIComponent(ch.bookTitle))
        .replace(/\{ch_num\}/g, String(ch.numberInt))
        .replace(/\{ch_pad\}/g, chPad)
        .replace(/\{chapter_key\}/g, ch.key)
        .replace(/\{chapter_title\}/g, encodeURIComponent(ch.title))
        .replace(/\{type\}/g, stageKey)
        .replace(/\{type_fa\}/g, encodeURIComponent(stageObj ? stageObj.label : stageKey));
      return isResourceUrl(built) ? built : '';
    }

    return '';
  }

  function finalizeResourceUrl(rawPath) {
    const p = String(rawPath || '').trim();
    if (!p || !isResourceUrl(p)) return '';
    if (/^(https?:|file:|blob:|\.{0,2}\/)/i.test(p)) return p;
    const base = (state.settings.resource_base_url || window.CHAPTER_HTML_MANIFEST?.baseUrl || '').replace(/\/+$/, '');
    const url = base ? `${base}/${p}` : p;
    return isResourceUrl(url) ? url : '';
  }

  function countLinkedResourcesTotal() {
    let count = 0;
    ALL_CHAPTERS.forEach(ch => {
      RESOURCE_TYPES.forEach(t => {
        if (resolveChapterResourceUrl(ch.key, t.key, null)) count++;
      });
    });
    return count;
  }

  function renderStagePillsHtml(row, compact = false) {
    const doneMap = parseStagesDone(row.stages_done);
    return RESOURCE_TYPES.map(st => {
      const isDone = Boolean(doneMap[st.key]);
      const url = resolveChapterResourceUrl(row.chapter_key, st.key, row);
      const hasUrl = Boolean(url);
      return `
        <span class="stage-pill ${isDone ? 'done' : ''}">
          <button type="button" class="stage-pill-toggle"
            data-action="toggle-stage" data-id="${escapeHtml(row.id)}" data-stage="${st.key}"
            title="کلیک برای ثبت خوانده‌شدن «${st.label}»">
            <i class="fa-${isDone ? 'solid fa-circle-check' : 'regular fa-circle'} text-[11px]"></i>
            <span>${st.shortLabel}</span>
          </button>
          <button type="button" class="stage-pill-open ${hasUrl ? 'linked' : ''}"
            data-action="open-stage-html" data-id="${escapeHtml(row.id)}" data-chapter="${escapeHtml(row.chapter_key)}" data-stage="${st.key}"
            title="${hasUrl ? `باز کردن فایل HTML ${st.label}` : `تنظیم لینک HTML ${st.label}`}">
            <i class="fa-solid ${hasUrl ? 'fa-arrow-up-right-from-square' : 'fa-link'} text-[10px]"></i>
          </button>
        </span>`;
    }).join('');
  }

  // تکمیل دستی را با ویرایش یک فهرست نیمه‌کاره لغو نکن.
  function updateChapterProgress(row, wasComplete) {
    const subs = curriculum.chapterMap[row.chapter_key]?.subchapters || [];
    const checked = new Set(parseCompletedSubs(row.completed_subs));
    const stages = getRowDoneStagesCount(row);
    const allSubs = subs.length > 0 && subs.every(s => checked.has(s.number));
    if (allSubs || stages === RESOURCE_TYPES.length) {
      row.status = 'تکمیل‌شده';
    } else if (wasComplete || row.status !== 'تکمیل‌شده') {
      row.status = checked.size || stages ? 'در حال مطالعه' : 'برنامه‌ریزی‌شده';
    }
  }

  async function toggleRowStageDone(rowId, stageKey, forceDone = null) {
    const row = state.rows.find(r => r.id === rowId);
    if (!row) return;
    const doneMap = parseStagesDone(row.stages_done);
    const wasComplete = RESOURCE_TYPES.every(t => doneMap[t.key]);
    doneMap[stageKey] = forceDone !== null ? Boolean(forceDone) : !doneMap[stageKey];
    row.stages_done = JSON.stringify(doneMap);

    updateChapterProgress(row, wasComplete);

    saveLocalBackup();
    renderAll();
    await patchRowApi(row.id, { stages_done: row.stages_done, status: row.status });
  }

  function openStageResourceHtml(chapterKey, stageKey, rowId = null) {
    const row = rowId ? state.rows.find(r => r.id === rowId) : state.rows.find(r => r.chapter_key === chapterKey);
    const ch = curriculum.chapterMap[chapterKey];
    const stObj = RESOURCE_TYPES.find(t => t.key === stageKey);
    if (!ch || !stObj) return;

    const url = resolveChapterResourceUrl(chapterKey, stageKey, row);
    if (!url) {
      openChapterLinksModal(chapterKey, row ? row.id : null);
      showToast(`هنوز فایل HTML «${stObj.label}» لینک نشده است؛ می‌توانید اینجا وارد کنید یا به Agent بسپارید.`, 'info');
      return;
    }

    const mode = state.settings.resource_open_mode || window.CHAPTER_HTML_MANIFEST?.openMode || 'new_tab';
    if (mode === 'modal' && !url.startsWith('file:')) {
      state.viewerContext = { rowId: row ? row.id : null, chapterKey, stageKey, url };
      document.getElementById('viewerStageBadge').textContent = stObj.label;
      document.getElementById('viewerModalTitle').textContent = `${ch.bookTitle} — فصل ${ch.number}: ${ch.title}`;
      document.getElementById('btnOpenViewerExternal').href = url;
      document.getElementById('btnMarkStageDoneFromViewer').classList.toggle('hidden', !row);
      document.getElementById('htmlViewerIframe').src = url;
      document.getElementById('htmlViewerModal').classList.remove('hidden');
    } else {
      window.open(url, '_blank', 'noopener');
    }
  }

  function openChapterLinksModal(chapterKey, rowId = null) {
    const ch = curriculum.chapterMap[chapterKey];
    if (!ch) return;
    const row = rowId ? state.rows.find(r => r.id === rowId) : state.rows.find(r => r.chapter_key === chapterKey);
    state.editingLinksContext = { chapterKey, rowId: row ? row.id : null };

    document.getElementById('chLinksModalKey').textContent = ch.key;
    document.getElementById('chLinksModalTitle').textContent = `${ch.bookTitle} — فصل ${ch.number}: ${ch.title}`;

    const rowLinks = row ? parseRowResourceLinks(row.resource_links) : {};
    const ovLinks = state.manifestOverrides[chapterKey] || {};
    const mfLinks = window.CHAPTER_HTML_MANIFEST?.chapters?.[chapterKey] || {};

    const note = document.getElementById('chapterLinkNote');
    const originalNames = [rowLinks.mindmap || ovLinks.mindmap || mfLinks.mindmap,
      rowLinks.exam || ovLinks.exam || mfLinks.exam].join(' ');
    const mismatch = (chapterKey === 'uro_ch_14' && originalNames.includes('در_مردان')) ||
      (chapterKey === 'card_ch_34' && originalNames.includes('پاتولوژی_قلب'));
    note.hidden = !mismatch;
    if (mismatch) note.textContent = 'نام فایل با عنوان فصل فرق دارد. مسیرها بر اساس شمارهٔ فصل ثبت شده‌اند. محتوای فایل را بررسی کنید.';
    document.getElementById('chLinksInputsContainer').innerHTML = RESOURCE_TYPES.map(st => {
      const val = rowLinks[st.key] || ovLinks[st.key] || mfLinks[st.key] || '';
      return `
        <div>
          <label class="flex items-center justify-between font-bold mb-1">
            <span><i class="fa-solid ${st.icon} ml-1" style="color:${st.color}"></i>${st.label} (<code dir="ltr" class="text-[10px]">${st.key}</code>)</span>
          </label>
          <input type="text" dir="ltr" data-ch-link-input="${st.key}" value="${escapeHtml(val)}"
            placeholder="./materials/${ch.bookId}/ch_${ch.numberInt}/${st.key}.html"
            class="app-input w-full px-2.5 py-1.5 font-mono text-[11px] text-left" />
        </div>`;
    }).join('');

    document.getElementById('chapterLinksModal').classList.remove('hidden');
  }

  function buildAgentPromptText() {
    return `سلام! من از وب‌اپلیکیشن برنامه‌ریزی دستیاری پزشکی (رزیدنت‌پلنر) استفاده می‌کنم و می‌خواهم فایل‌های HTML هر فصل که روی سیستم شخصی من هستند را به این وب‌اپ لینک کنی.

هر فصل حداکثر ۶ فایل HTML با این کلیدهای استاندارد دارد:
- prestudy  (پیش‌مطالعه)
- textbook  (کتاب درسی)
- mindmap   (مایندمپ)
- flashcard (فلش‌کارت)
- qbank     (تست)
- exam      (آزمون)

کلید هر فصل در برنامه به فرمت {book_id}_ch_{number} است:
- epi   : آمار و اپیدمیولوژی (epi_ch_1 تا epi_ch_69)
- uro   : اورولوژی (uro_ch_1 تا uro_ch_26)
- obg1  : زنان و مامایی ۱ (obg1_ch_1 تا obg1_ch_25)
- obg2  : زنان و مامایی ۲ (obg2_ch_26 تا obg2_ch_48 — شماره‌گذاری واقعی داده برنامه)
- card  : قلب و عروق (card_ch_1 تا card_ch_35)
- psych : روانپزشکی (psych_ch_1 تا psych_ch_25)
- opht  : چشم‌پزشکی (opht_ch_1 تا opht_ch_22)
- derm  : پوست (derm_ch_1 تا derm_ch_26)
- path  : پاتولوژی (path_ch_1 تا path_ch_14)
- ortho : ارتوپدی (ortho_ch_1 تا ortho_ch_21)

کاری که باید انجام دهی:
۱. پوشه فایل‌های HTML مطالعه من را اسکن کن و هر فایل را بر اساس نام درس/شماره فصل/عنوان به کلید فصل و یکی از ۶ نوع بالا مپ کن (فایل کامل عنوان‌های ۲۸۶ فصل در js/curriculum-part1.js و js/curriculum-part2.js هست یا فایل JSON کلیدها را به تو می‌دهم).
۲. اگر پروژه را لوکال باز می‌کنم، فایل js/resources-manifest.js داخل پروژه را ویرایش کن و آبجکت window.CHAPTER_HTML_MANIFEST.chapters را با مسیرهای نسبی یا آدرس لوکال‌سرور (مثلاً http://127.0.0.1:8080/...) پر کن.
۳. همچنین یک فایل manifest.json با ساختار زیر بساز تا بتوانم از دکمه «وارد کردن فایل مپینگ JSON» داخل تنظیمات وب‌اپ هم مستقیم ایمپورتش کنم:
{
  "baseUrl": "http://127.0.0.1:8080",
  "openMode": "new_tab",
  "chapters": {
    "card_ch_15": {
      "prestudy": "/card/ch15/prestudy.html",
      "textbook": "/card/ch15/textbook.html",
      "mindmap": "/card/ch15/mindmap.html",
      "flashcard": "/card/ch15/flashcard.html",
      "qbank": "/card/ch15/qbank.html",
      "exam": "/card/ch15/exam.html"
    }
  }
}
۴. یک اسکریپت یک‌کلیکی (مثلاً start-server.bat یا python -m http.server 8080 --bind 127.0.0.1) هم کنار پوشه فایل‌های HTML من بساز تا مرورگر بدون محدودیت امنیتی file:// همه فایل‌های HTML را باز کند.`;
  }

  function formatShortJalali(dateKey) {
    const idx = calendar.dateIndexMap[dateKey];
    if (idx === undefined) return toPersianDigits(dateKey || '');
    const d = calendar.days[idx];
    return `${d.jdFa} ${d.monthName}${d.jy === 1407 ? ' ۱۴۰۷' : d.jy === 1406 ? ' ۱۴۰۶' : ''}`;
  }

  // =========================================================================
  // تم، پیام Toast و کلیپ‌بورد
  // =========================================================================
  function applyTheme(theme) {
    const dark = theme === 'dark';
    document.documentElement.classList.toggle('dark', dark);
    const icon = document.getElementById('themeToggleIcon');
    if (icon) icon.className = dark ? 'fa-solid fa-sun text-amber-400 text-xs' : 'fa-solid fa-moon text-xs';
  }

  function showToast(msg, type = 'success') {
    const box = document.getElementById('toastContainer');
    if (!box) return;
    const div = document.createElement('div');
    const cls =
      type === 'error'
        ? 'bg-rose-600 text-white'
        : type === 'info'
        ? 'bg-slate-800 text-white'
        : 'bg-teal-700 text-white';
    div.className = `toast-item pointer-events-none rounded-xl px-3.5 py-2 shadow-lg text-xs font-extrabold flex items-center gap-2 ${cls}`;
    div.innerHTML = `<i class="fa-solid ${type === 'error' ? 'fa-circle-exclamation' : 'fa-check'}"></i><span>${escapeHtml(msg)}</span>`;
    if (box.childElementCount >= 3) box.firstElementChild.remove();
    box.appendChild(div);
    setTimeout(() => {
      div.style.opacity = '0';
      setTimeout(() => div.remove(), 200);
    }, 2600);
  }

  function setSaveStatus(txt, busy = false, error = false) {
    const el = document.getElementById('saveStatusBadge');
    if (!el) return;
    const icon = error ? 'fa-triangle-exclamation' : busy ? 'fa-spinner fa-spin' : 'fa-circle-check';
    el.classList.toggle('save-error', error);
    el.innerHTML = `<i class="fa-solid ${icon}"></i><span>${escapeHtml(txt)}</span>`;
  }

  async function copyText(text) {
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (_) {}
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch (_) {}
    ta.remove();
    if (!ok) showToast('کپی انجام نشد. دسترسی مرورگر به کلیپ‌بورد را بررسی کنید.', 'error');
    return ok;
  }

  async function copyChapterSubs(chapterKey, btn = null, rowId = null) {
    const ch = curriculum.chapterMap[chapterKey];
    if (!ch) return;
    const row = rowId
      ? state.rows.find(r => r.id === rowId)
      : state.rows.find(r => r.chapter_key === chapterKey);
    const done = row ? parseCompletedSubs(row.completed_subs) : [];
    const fmt = ['checklist_with_header', 'markdown', 'clean_lines', 'compact_inline'].includes(state.settings.copy_format)
      ? state.settings.copy_format
      : 'checklist_with_header';

    if (!await copyText(formatSubchaptersForCopy(ch, fmt, done))) return;
    if (btn) {
      // شمارندهٔ زیرفصل‌ها درون همین دکمه است و باید در طول بازخورد کپی قابل به‌روزرسانی بماند.
      btn.classList.add('copied');
      setTimeout(() => btn.classList.remove('copied'), 1300);
    }
    showToast(`زیرفصل‌های «${ch.bookTitle} - فصل ${ch.number}» کپی شد!`);
  }

  // =========================================================================
  // در سرور پایتون و حالت فایل مستقیم، ذخیره‌سازی محلی است.
  // =========================================================================
  let useTables = !window.__SERVER_STORAGE__ && location.protocol !== 'file:';

  function showLocalStatus() {
    if (window.__DISK_STORAGE_STATUS__ === 'conflict') {
      setSaveStatus('تداخل ذخیره‌سازی', false, true);
      document.getElementById('storageConflict').hidden = false;
    } else if (window.__DISK_STORAGE_STATUS__ === 'retry') {
      setSaveStatus('خطای ذخیره روی دیسک، تلاش مجدد…', false, true);
    } else if (window.__DISK_STORAGE_STATUS__ === 'pending') {
      setSaveStatus('در حال ذخیره…', true);
    } else {
      setSaveStatus(window.__DISK_STORAGE_ACTIVE__ ? 'ذخیره روی دیسک' : 'حافظه مرورگر');
    }
  }

  window.addEventListener('planner-storage-status', showLocalStatus);

  function saveLocalBackup() {
    try {
      localStorage.setItem(LOCAL_BACKUP_ROWS_KEY, JSON.stringify(state.rows));
      localStorage.setItem(LOCAL_BACKUP_SETTINGS_KEY, JSON.stringify(state.settings));
      localStorage.setItem(LOCAL_MANIFEST_KEY, JSON.stringify(state.manifestOverrides));
      if (!useTables) showLocalStatus();
    } catch (_) {
      setSaveStatus('خطای ذخیره در مرورگر', false, true);
      showToast('تغییرات ذخیره نشد. پیش از بستن صفحه فایل پشتیبان بگیرید.', 'error');
    }
  }

  async function fetchTableAll(name) {
    let page = 1;
    const all = [];
    while (true) {
      const res = await fetch(`tables/${name}?page=${page}&limit=100`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const data = Array.isArray(json.data) ? json.data : [];
      all.push(...data);
      if (data.length < 100 || all.length >= (json.total || data.length)) break;
      page++;
    }
    return all;
  }

  async function loadData() {
    setSaveStatus('بارگذاری...', true);
    try {
      const cachedManifest = JSON.parse(localStorage.getItem(LOCAL_MANIFEST_KEY) || 'null');
      if (cachedManifest && typeof cachedManifest === 'object') {
        state.manifestOverrides = cachedManifest;
      }
    } catch (_) {}

    if (useTables) {
      try {
        await loadTables();
        saveLocalBackup();
        setSaveStatus('ذخیره خودکار');
      } catch (_) {
        useTables = false;
      }
    }
    if (!useTables) {
      try {
        const rows = JSON.parse(localStorage.getItem(LOCAL_BACKUP_ROWS_KEY) || 'null');
        const settings = JSON.parse(localStorage.getItem(LOCAL_BACKUP_SETTINGS_KEY) || 'null');
        if (Array.isArray(rows)) state.rows = rows;
        if (settings) state.settings = { ...state.settings, ...settings };
        showLocalStatus();
      } catch (_) {
        setSaveStatus('خطای خواندن اطلاعات', false, true);
      }
    }
    if (!(calendar.realTodayJalali in calendar.dateIndexMap)) {
      showToast('تاریخ دستگاه خارج از تقویم برنامه است. نزدیک‌ترین روز تقویم نمایش داده می‌شود.', 'info');
    }
    applyTheme(state.settings.theme);
  }

  async function loadTables() {
    const [sRows, pRows] = await Promise.all([
      fetchTableAll('planner_settings'),
      fetchTableAll('study_plan_rows')
    ]);

    if (sRows.length > 0) {
      const s = sRows[0];
      const fallback = [s.interval_1 || 1, s.interval_2 || 3, s.interval_3 || 7, s.interval_4 || 21, s.interval_5 || 60].filter(Boolean);
      state.settings = {
        ...engine.preferences(s),
        id: s.id || 'default_settings',
        default_intervals_json: s.default_intervals_json !== undefined && s.default_intervals_json !== null
          ? s.default_intervals_json
          : JSON.stringify(fallback),
        interval_1: Number(s.interval_1) || 1,
        interval_2: Number(s.interval_2) || 3,
        interval_3: Number(s.interval_3) || 7,
        interval_4: Number(s.interval_4) || 21,
        interval_5: Number(s.interval_5) || 60,
        copy_format: s.copy_format || 'checklist_with_header',
        daily_target_hours: Number(s.daily_target_hours) || 8,
        theme: s.theme === 'dark' ? 'dark' : 'light',
        resource_base_url: s.resource_base_url || window.CHAPTER_HTML_MANIFEST?.baseUrl || '',
        resource_url_template: s.resource_url_template || window.CHAPTER_HTML_MANIFEST?.urlTemplate || '',
        resource_open_mode: s.resource_open_mode || window.CHAPTER_HTML_MANIFEST?.openMode || 'new_tab',
        planner_sort_mode: s.planner_sort_mode || 'book_chapter_asc',
        planner_group_by_book: s.planner_group_by_book !== undefined && s.planner_group_by_book !== null ? Boolean(s.planner_group_by_book) : true
      };
    }
    state.rows = pRows;
  }

  function localRow(payload) {
    return { ...payload, id: payload.id || `local_${Date.now()}_${Math.random().toString(36).slice(2, 10)}` };
  }

  async function createRowApi(payload) {
    if (!useTables) return localRow(payload);
    setSaveStatus('ذخیره...', true);
    try {
      const res = await fetch('tables/study_plan_rows', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!res.ok) throw new Error('post err');
      const created = await res.json();
      setSaveStatus('ذخیره شد');
      return created;
    } catch (_) {
      setSaveStatus(window.__DISK_STORAGE_ACTIVE__ ? 'ذخیره روی دیسک' : 'ذخیره در مرورگر');
      return localRow(payload);
    }
  }

  async function patchRowApi(id, patch) {
    if (!useTables) return;
    setSaveStatus('ذخیره...', true);
    try {
      const res = await fetch(`tables/study_plan_rows/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch)
      });
      if (res.status === 404) {
        const full = state.rows.find(r => r.id === id);
        if (full) {
          const pr = await fetch('tables/study_plan_rows', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...full, ...patch })
          });
          if (pr.ok) {
            setSaveStatus('ذخیره شد');
            return await pr.json();
          }
        }
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setSaveStatus('ذخیره شد');
    } catch (_) {
      setSaveStatus(window.__DISK_STORAGE_ACTIVE__ ? 'ذخیره روی دیسک' : 'ذخیره محلی');
    }
  }

  async function deleteRowApi(id) {
    if (!useTables) return;
    try {
      const res = await fetch(`tables/study_plan_rows/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setSaveStatus('حذف شد');
    } catch (_) {
      setSaveStatus('حذف فقط در مرورگر', false, true);
    }
  }

  async function saveSettingsApi() {
    saveLocalBackup();
    if (!useTables) return;
    try {
      const res = await fetch(`tables/planner_settings/${encodeURIComponent(state.settings.id || 'default_settings')}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(state.settings)
      });
      if (res.status === 404) {
        await fetch('tables/planner_settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(state.settings)
        });
      }
    } catch (_) {}
  }

  // ابتدا کل فایل را بررسی می‌کنیم تا خطا در یک ردیف، بخشی از پشتیبان را وارد نکند.
  function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function mergeResourceLinks(chapters) {
    if (!isRecord(chapters)) throw new Error('Invalid chapter map');
    const links = { ...state.manifestOverrides };
    for (const [key, values] of Object.entries(chapters)) {
      if (!Object.hasOwn(curriculum.chapterMap, key)) continue;
      if (!isRecord(values)) throw new Error('Invalid links');
      const entry = { ...links[key] };
      for (const { key: type } of RESOURCE_TYPES) {
        if (!Object.hasOwn(values, type)) continue;
        if (!isResourceUrl(values[type])) throw new Error('Invalid URL');
        entry[type] = values[type];
      }
      links[key] = entry;
    }
    return links;
  }

  function prepareBackup(data) {
    if (!Array.isArray(data?.rows) || !isRecord(data.settings ?? {})) {
      throw new Error('Invalid backup');
    }
    const settings = { ...state.settings };
    for (const [key, value] of Object.entries(data.settings || {})) {
      if (key === 'id' || !Object.hasOwn(settings, key)) continue;
      if (typeof value !== typeof settings[key]) throw new Error('Invalid setting');
      settings[key] = value;
    }
    settings.default_intervals_json = JSON.stringify(normalizeIntervals(JSON.parse(settings.default_intervals_json)));
    const prefs = engine.preferences(settings);
    if (Object.keys(StudyEngine.limits).some(k => settings[k] !== prefs[k]) ||
        settings.rest_days !== prefs.rest_days || (settings.target_date && settings.target_date !== prefs.target_date) ||
        !['light', 'dark'].includes(settings.theme) || !['modal', 'new_tab'].includes(settings.resource_open_mode)) {
      throw new Error('Invalid planner settings');
    }
    const links = mergeResourceLinks(data.manifestOverrides ?? {});
    const ids = new Set(state.rows.map(r => String(r.id)));
    const rows = [];
    for (const row of data.rows) {
      if (!isRecord(row) || !Object.hasOwn(curriculum.chapterMap, row.chapter_key) ||
          !Object.hasOwn(calendar.dateIndexMap, row.study_date) || typeof row.study_date !== 'string') {
        throw new Error('Invalid chapter or date');
      }
      const ch = curriculum.chapterMap[row.chapter_key];
      const id = String(row.id || `import_${ch.key}_${row.study_date}`);
      if (ids.has(id)) continue;
      if (row.status != null && !['تکمیل‌شده', 'در حال مطالعه', 'برنامه‌ریزی‌شده'].includes(row.status)) throw new Error('Invalid status');
      const clean = { ...row, id, chapter_key: ch.key, book_id: ch.bookId,
        book_title: ch.bookTitle, chapter_title: ch.fullLabel, subchapter_count: ch.subchapters.length };
      clean.status ||= 'برنامه‌ریزی‌شده';
      for (const key of ['study_minutes', 'test_count', 'test_accuracy']) {
        if (row[key] == null || row[key] === '') continue;
        const n = Number(row[key]);
        if (!['string', 'number'].includes(typeof row[key]) || !Number.isFinite(n) || n < 0 ||
            (key === 'test_accuracy' ? n > 100 : !Number.isSafeInteger(n))) throw new Error('Invalid score or time');
        clean[key] = n;
      }
      if (row.accuracy_recorded != null && typeof row.accuracy_recorded !== 'boolean') throw new Error('Invalid score flag');
      for (const key of ['stages_done', 'resource_links']) {
        if (!row[key]) continue;
        const values = typeof row[key] === 'string' ? JSON.parse(row[key]) : row[key];
        if (!isRecord(values) || Object.values(values).some(v => key === 'stages_done' ?
            typeof v !== 'boolean' : v !== '' && !isResourceUrl(v))) throw new Error('Invalid resources');
      }
      const reviews = Array.isArray(row.custom_reviews) ? row.custom_reviews :
        row.custom_reviews ? JSON.parse(row.custom_reviews) : getRowReviews(row);
      if (!Array.isArray(reviews) || reviews.some(rv => !isRecord(rv) ||
          typeof rv.date !== 'string' || !Object.hasOwn(calendar.dateIndexMap, rv.date) ||
          (rv.done != null && typeof rv.done !== 'boolean') ||
          (rv.original_date != null && (typeof rv.original_date !== 'string' ||
          !Object.hasOwn(calendar.dateIndexMap, rv.original_date) || rv.original_date > rv.date)))) {
        throw new Error('Invalid review');
      }
      const checked = Array.isArray(row.completed_subs) ? row.completed_subs : JSON.parse(row.completed_subs || '[]');
      if (!Array.isArray(checked)) throw new Error('Invalid checklist');
      const subNumbers = new Map(ch.subchapters.map(sub => [toEnglishDigits(sub.number), sub.number]));
      const unique = [...new Set(checked.map(n => subNumbers.get(toEnglishDigits(n))))];
      if (unique.includes(undefined)) throw new Error('Unknown subchapter');
      if (row.completed_subs) clean.completed_subs = JSON.stringify(unique);
      syncRowReviewsFields(clean, reviews);
      for (const key of ['gs_project_id', 'gs_table_name', 'created_at', 'updated_at']) delete clean[key];
      ids.add(id);
      rows.push(clean);
    }
    return { settings, links, rows };
  }

  // =========================================================================
  // جستجوگر فوری سرفصل‌ها (Omnibox — بدون نیاز به ۲ منوی کشویی سنگین!)
  // =========================================================================
  function selectActiveOmniChapter(chapterKey, fillInputText = false) {
    const ch = curriculum.chapterMap[chapterKey];
    state.selectedChapterKey = ch?.key || '';
    for (const id of ['btnQuickAddChapter', 'btnQuickCopySubs', 'btnPreviewSelectedSubs']) {
      document.getElementById(id).disabled = !ch;
    }
    document.getElementById('selectedChapterLabel').textContent = ch
      ? `${ch.bookTitle} — فصل ${ch.number}: ${ch.title}`
      : 'از نتایج جستجو یک فصل انتخاب کنید.';
    document.getElementById('quickSubCountBadge').textContent = ch
      ? `(${toPersianDigits(ch.subchapters.length)})` : '';
    if (!ch) return;

    if (fillInputText) {
      const inp = document.getElementById('omniChapterInput');
      inp.value = `${ch.bookTitle} — فصل ${ch.number}: ${ch.title}`;
      document.getElementById('btnClearOmni').classList.remove('hidden');
    }
    document.getElementById('omniResultsDropdown').classList.add('hidden');
  }

  function normalizeSearch(text) {
    return toEnglishDigits(text).toLowerCase().replace(/ي/g, 'ی').replace(/ك/g, 'ک')
      .replace(/[\s\u200c:—]+/g, ' ').trim();
  }

  function chapterMatches(ch, query) {
    return normalizeSearch(`${ch.bookTitle} ${ch.fullLabel}`).includes(query) ||
      ch.subchapters.some(s => normalizeSearch(s.title).includes(query));
  }

  function renderOmniDropdown(query, edited = false) {
    const dropdown = document.getElementById('omniResultsDropdown');
    const q = normalizeSearch(query);
    const matches = q
      ? ALL_CHAPTERS.filter(ch => chapterMatches(ch, q)).slice(0, 25)
      : ALL_CHAPTERS.slice(0, 20);

    // پس از ویرایش جستجو، دکمهٔ افزودن نباید به فصل قبلی اشاره کند.
    if (edited) selectActiveOmniChapter(matches.length === 1 ? matches[0].key : null);

    if (matches.length === 0) {
      dropdown.innerHTML = `<div class="p-4 text-center text-xs text-slate-400">فصلی با این عبارت پیدا نشد.</div>`;
      dropdown.classList.remove('hidden');
      return;
    }

    dropdown.innerHTML = matches
      .map(
        ch => `
        <div class="omni-item" data-omni-pick="${ch.key}">
          <div class="min-w-0">
            <div class="text-[11px] font-extrabold text-teal-600 dark:text-teal-400">${escapeHtml(ch.bookTitle)}</div>
            <div class="text-xs sm:text-sm font-black truncate">فصل ${ch.number}: ${escapeHtml(ch.title)}</div>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <span class="text-[11px] text-slate-400 font-bold">${toPersianDigits(ch.subchapters.length)} زیرفصل</span>
            <button type="button" data-omni-copy="${ch.key}"
              class="px-2 py-1 rounded-lg bg-teal-500/15 hover:bg-teal-600 text-teal-700 dark:text-teal-300 hover:text-white text-[11px] font-extrabold"
              title="کپی فوری زیرفصل‌ها">
              کپی
            </button>
          </div>
        </div>`
      )
      .join('');
    dropdown.classList.remove('hidden');
  }

  // =========================================================================
  // افزودن فصل به برنامه با ۱ کلیک
  // =========================================================================
  function buildStudyRow(ch, targetDate, intervals) {
    const initialRevs = [];
    for (const off of intervals) {
      const date = addDaysToJalaliKey(targetDate, off);
      if (!date) continue;
      initialRevs.push({
        id: `rev_${Date.now()}_${initialRevs.length}`,
        label: `+${toPersianDigits(off)} روز`,
        date,
        done: false
      });
    }

    const payload = {
      chapter_key: ch.key,
      book_id: ch.bookId,
      book_title: ch.bookTitle,
      chapter_title: ch.fullLabel,
      subchapter_count: ch.subchapters.length,
      study_date: targetDate,
      status: 'برنامه‌ریزی‌شده',
      priority: '',
      study_minutes: 0,
      test_count: 0,
      test_accuracy: 0,
      accuracy_recorded: false,
      completed_subs: '[]',
      notes: ''
    };
    syncRowReviewsFields(payload, initialRevs);
    return { payload, skipped: intervals.length - initialRevs.length };
  }

  async function addChapterQuick(chapterKey, dateKey) {
    const ch = curriculum.chapterMap[chapterKey];
    if (!ch) return;
    const targetDate = dateKey || quickDatePair.getDate() || state.focusDateKey;
    if (state.rows.some(r => r.chapter_key === chapterKey && r.study_date === targetDate)) {
      return showToast('این فصل قبلاً برای همین روز ثبت شده است.', 'info');
    }
    const dates = new Set(state.rows.filter(r => r.chapter_key === chapterKey).flatMap(getRowReviews).map(r => r.date));
    const intervals = getDefaultIntervalsArray();
    const eligible = intervals.filter(n => !dates.has(addDaysToJalaliKey(targetDate, n)));
    const { payload, skipped } = buildStudyRow(ch, targetDate, eligible);

    const created = await createRowApi(payload);
    state.rows.unshift(created);
    saveLocalBackup();

    // بردن خودکار نمای امروز روی همان تاریخ تا کاربر بلافاصله ببیند اضافه شده است!
    state.focusDateKey = state.selectedCalDateKey = targetDate;
    state.calendarMonthKey = targetDate.slice(0, 7);
    focusDatePair.setDate(targetDate);

    renderAll();
    showToast(`«${ch.bookTitle} - فصل ${ch.number}» برای ${formatShortJalali(targetDate)} اضافه شد!`);
    reportSkippedReviews(skipped);
    if (eligible.length < intervals.length) showToast('موعدهای مشترک این فصل فقط یک بار در برنامه ثبت شدند.', 'info');
  }

  // =========================================================================
  // افزودن مرور تک‌کلیکی روی خود کارت (بدون نیاز به باز کردن هیچ پنجره‌ای!)
  // =========================================================================
  function reviewAllowed(row, date) {
    if (!date || date <= row.study_date) {
      showToast('موعد مرور باید بعد از روز مطالعه باشد.', 'error');
      return false;
    }
    if (state.rows.some(r => r.chapter_key === row.chapter_key && getRowReviews(r).some(rv => rv.date === date))) {
      showToast('این فصل در این روز مرور دارد.', 'info');
      return false;
    }
    return true;
  }

  async function quickAddReviewOffsetToRow(rowId, offsetDays) {
    const row = state.rows.find(r => r.id === rowId);
    if (!row) return;
    const revs = getRowReviews(row);
    const targetDate = addDaysToJalaliKey(row.study_date || state.focusDateKey, offsetDays);
    if (!targetDate) return showToast('تاریخ مرور خارج از بازهٔ تقویم است.', 'error');

    if (!reviewAllowed(row, targetDate)) return;
    revs.push({
      id: `rev_${Date.now()}`,
      label: `+${toPersianDigits(offsetDays)}ر`,
      date: targetDate,
      done: false
    });

    const patch = syncRowReviewsFields(row, revs);
    saveLocalBackup();
    renderAll();
    await patchRowApi(row.id, patch);
    showToast(`مرور جدید برای ${formatShortJalali(targetDate)} (+${toPersianDigits(offsetDays)} روز) ثبت شد!`);
  }

  async function removeSingleReviewFromRow(rowId, revIndex) {
    const row = state.rows.find(r => r.id === rowId);
    if (!row) return;
    const revs = getRowReviews(row);
    revs.splice(revIndex, 1);
    const patch = syncRowReviewsFields(row, revs);
    saveLocalBackup();
    renderAll();
    if (state.customRevRowId === rowId) renderCustomRevModalList();
    await patchRowApi(row.id, patch);
  }

  async function toggleSingleReviewDone(rowId, revIndex) {
    const row = state.rows.find(r => r.id === rowId);
    if (!row) return;
    const revs = getRowReviews(row);
    if (!revs[revIndex]) return;
    revs[revIndex].done = !revs[revIndex].done;
    const patch = syncRowReviewsFields(row, revs);
    saveLocalBackup();
    renderAll();
    if (state.customRevRowId === rowId) renderCustomRevModalList();
    await patchRowApi(row.id, patch);
  }

  // =========================================================================
  // بروزرسانی آمارهای سربرگ
  // =========================================================================
  function renderTopCounters() {
    const { planned, done: completed } = engine.coverage(state.rows);

    const today = engine.today();
    let dueCount = 0;
    state.rows.forEach(r => {
      if (r.study_date === today && r.status !== 'تکمیل‌شده') dueCount++;
      getRowReviews(r).forEach(rv => {
        if (!rv.done && rv.date && rv.date <= today) dueCount++;
      });
    });

    document.getElementById('headerQuickStats').textContent =
      `${toPersianDigits(completed)} تکمیل از ${toPersianDigits(planned)} فصل برنامه‌ریزی‌شده`;
    document.getElementById('badgePlannedTotal').textContent = `(${toPersianDigits(planned)})`;
    document.getElementById('badgeTodayTasks').textContent = toPersianDigits(dueCount);

    const presetArr = getDefaultIntervalsArray();
    document.getElementById('activePresetHint').textContent =
      presetArr.length > 0 ? presetArr.map(toPersianDigits).join('، ') + ' روز بعد' : 'دستی (بدون مرور خودکار)';
  }

  // =========================================================================
  // تب ۱: «امروز من» (خلوت، متمرکز و لذت‌بخش)
  // =========================================================================
  function renderTodayView() {
    progress.renderDay();
    const dayIdx = calendar.dateIndexMap[state.focusDateKey] ?? 0;
    const dayObj = calendar.days[dayIdx];
    focusDatePair.setDate(dayObj.dateKey);

    document.getElementById('focusDayTitle').textContent = dayObj.prettyLabel;
    document.getElementById('focusDaySubtitle').textContent =
      `روز ${toPersianDigits(dayObj.dayNumber)} از ${toPersianDigits(calendar.totalDays)} • بازه رزیدنتی ۱۴۰۵-۱۴۰۷`;

    // ۱. مطالعه‌های امروز
    const studies = state.rows.filter(r => r.study_date === dayObj.dateKey);
    document.getElementById('todayStudyCount').textContent = studies.length ?
      `${toPersianDigits(studies.filter(r => r.status !== 'تکمیل‌شده').length)} از ${toPersianDigits(studies.length)} نوبت باقی مانده` : '۰ نوبت';

    const studyEl = document.getElementById('todayStudyContainer');
    if (studies.length === 0) {
      studyEl.innerHTML = `
        <div class="app-subtle rounded-xl p-6 text-center text-xs text-slate-400">
          فصلی برای مطالعه جدید در این روز ثبت نشده است. از کادر جستجوی بالا در ۲ ثانیه اضافه کنید.
        </div>`;
    } else {
      studyEl.innerHTML = studies
        .map(row => {
          const ch = curriculum.chapterMap[row.chapter_key];
          const subTotal = ch ? ch.subchapters.length : row.subchapter_count || 0;
          const doneSubs = parseCompletedSubs(row.completed_subs);
          const isDone = row.status === 'تکمیل‌شده';

          return `
            <div class="app-subtle rounded-xl p-3.5 space-y-2.5 border-r-4" style="border-right-color:${ch?.bookColor || '#0d9488'}">
              <div class="flex items-start justify-between gap-2">
                <div class="min-w-0">
                  <div class="text-[11px] font-bold text-slate-400">${escapeHtml(row.book_title)}</div>
                  <div class="text-xs sm:text-sm font-black mt-0.5 leading-relaxed ${isDone ? 'text-emerald-700 dark:text-emerald-400 opacity-75' : ''}">
                    ${isDone ? '<i class="fa-solid fa-circle-check text-emerald-500 ml-1"></i>' : ''}${escapeHtml(row.chapter_title)}
                  </div>
                </div>
                <button type="button" data-action="toggle-complete" data-id="${escapeHtml(row.id)}"
                  class="px-3 py-1.5 rounded-xl text-xs font-extrabold shrink-0 transition ${
                    isDone ? 'bg-emerald-600 text-white' : 'bg-teal-600 hover:bg-teal-700 text-white'
                  }">
                  ${isDone ? '✓ خوانده شد' : 'تمام کردم'}
                </button>
              </div>

              <!-- ۶ مرحله یادگیری فصل (تیک خوانده‌شدن + باز کردن مستقیم فایل HTML) -->
              <div class="flex flex-wrap items-center gap-1.5 pt-1">
                ${renderStagePillsHtml(row, true)}
              </div>

              <div class="flex items-center justify-between gap-2 pt-1 flex-wrap">
                <div class="flex items-center gap-1.5 flex-wrap">
                  <button type="button" class="btn-copy-subs !py-1 !px-2.5 !text-xs"
                    data-action="copy-subs" data-chapter="${escapeHtml(row.chapter_key)}" data-id="${escapeHtml(row.id)}">
                    <i class="fa-regular fa-copy"></i><span>کپی زیرفصل (${toPersianDigits(subTotal)})</span>
                  </button>
                  <button type="button"
                    data-action="open-subs" data-chapter="${escapeHtml(row.chapter_key)}" data-id="${escapeHtml(row.id)}"
                    class="app-input px-2.5 py-1 text-xs font-bold hover:border-teal-500">
                    زیرفصل‌ها (${toPersianDigits(doneSubs.length)}/${toPersianDigits(subTotal)})
                  </button>
                  <button type="button"
                    data-action="open-ch-links" data-chapter="${escapeHtml(row.chapter_key)}" data-id="${escapeHtml(row.id)}"
                    class="app-input px-2 py-1 text-xs font-bold text-violet-600 dark:text-violet-400 hover:border-violet-500"
                    title="تنظیم لینک ۶ فایل HTML این فصل">
                    <i class="fa-solid fa-link"></i>
                  </button>
                </div>
                <button type="button" data-action="open-rev-modal" data-id="${escapeHtml(row.id)}"
                  class="text-xs font-bold text-slate-500 hover:text-teal-600">
                  مرورها (${toPersianDigits(getRowReviews(row).length)})
                </button>
              </div>
            </div>`;
        })
        .join('');
    }

    // ۲. مرورهای امروز و جامانده‌ها
    const todayRevs = [];
    const currentDay = dayObj.dateKey === engine.today();
    const overdueRevs = currentDay ? engine.overdue(state.rows, engine.today()) : [];
    const missed = currentDay ? engine.missedStudies(state.rows) : [];
    const box = document.getElementById('missedStudies');
    box.hidden = !missed.length;
    box.innerHTML = missed.length ? `<summary>${toPersianDigits(missed.length)} نوبت ناتمام از روزهای قبل</summary>
      <div>${missed.map(r => `<button data-go-day="${r.study_date}"><span>${escapeHtml(r.book_title)} · ${escapeHtml(r.chapter_title)}</span>
        <b>${formatShortJalali(r.study_date)}</b></button>`).join('')}</div>` : '';
    state.rows.forEach(row => {
      getRowReviews(row).forEach((rv, idx) => {
        if (!rv.date) return;
        if (rv.date === dayObj.dateKey) todayRevs.push({ row, rv, idx });

      });
    });

    document.getElementById('todayReviewCount').textContent = todayRevs.length ?
      `${toPersianDigits(todayRevs.filter(t => !t.rv.done).length)} از ${toPersianDigits(todayRevs.length)} مرور باقی مانده` : '۰ مرور';
    const revEl = document.getElementById('todayReviewContainer');
    if (todayRevs.length === 0) {
      revEl.innerHTML = `<div class="app-subtle rounded-xl p-6 text-center text-xs text-slate-400">برای این روز مروری تنظیم نشده است.</div>`;
    } else {
      revEl.innerHTML = todayRevs
        .map(
          ({ row, rv, idx }) => `
          <div class="app-subtle rounded-xl p-3 space-y-2">
            <div class="flex items-start sm:items-center justify-between gap-2.5">
              <div class="min-w-0 flex-1">
                <div class="text-[11px] font-bold ${rv.done ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}">${escapeHtml(rv.label)} • ${escapeHtml(row.book_title)}</div>
                <div class="text-xs sm:text-sm font-black leading-relaxed mt-0.5 ${rv.done ? 'text-emerald-700 dark:text-emerald-400 opacity-75' : ''}">
                  ${rv.done ? '<i class="fa-solid fa-circle-check text-emerald-500 ml-1"></i>' : ''}${escapeHtml(row.chapter_title)}
                </div>
              </div>
              <div class="flex items-center gap-1.5 shrink-0">
                <button type="button" class="btn-copy-subs !py-1 !px-2 !text-xs"
                  data-action="copy-subs" data-chapter="${escapeHtml(row.chapter_key)}" data-id="${escapeHtml(row.id)}" title="کپی زیرفصل">
                  <i class="fa-regular fa-copy"></i>
                </button>
                <button type="button" data-action="toggle-rev" data-id="${escapeHtml(row.id)}" data-rev-idx="${idx}"
                  class="px-3 py-1.5 rounded-xl text-xs font-extrabold ${
                    rv.done ? 'bg-emerald-600 text-white' : 'bg-amber-500 hover:bg-amber-600 text-slate-950'
                  }">
                  ${rv.done ? '✓ مرور شد' : 'انجام مرور'}
                </button>
              </div>
            </div>
            <div class="flex flex-wrap items-center gap-1 pt-1 border-t border-slate-200/60 dark:border-slate-800">
              ${renderStagePillsHtml(row, true)}
            </div>
          </div>`
        )
        .join('');
    }

    // بنر عقب‌افتاده‌ها (فقط در صورت وجود نمایش داده می‌شود)
    const overdueBox = document.getElementById('overdueAlertBox');
    if (overdueRevs.length === 0) {
      overdueBox.classList.add('hidden');
    } else {
      overdueBox.classList.remove('hidden');
      document.getElementById('overdueCountText').textContent = toPersianDigits(overdueRevs.length);
      document.getElementById('overdueItemsContainer').innerHTML = overdueRevs
        .map(
          ({ row, rv, idx, daysLate, accuracy }) => `
          <div class="app-surface rounded-xl p-2.5 flex items-center justify-between gap-2 text-xs">
            <div class="min-w-0">
              <div class="text-[11px] text-rose-500 font-bold">${toPersianDigits(daysLate)} روز تأخیر • ${escapeHtml(row.book_title)}${accuracy === null ? '' : ' • ' + toPersianDigits(accuracy) + '٪ صحیح'}</div>
              <div class="font-extrabold truncate">${escapeHtml(row.chapter_title)}</div>
            </div>
            <button type="button" data-action="toggle-rev" data-id="${escapeHtml(row.id)}" data-rev-idx="${idx}"
              class="bg-emerald-600 text-white px-2.5 py-1 rounded-lg font-bold shrink-0">
              انجام شد ✓
            </button>
          </div>`
        )
        .join('');
    }
  }

  // =========================================================================
  // تب ۲: «فصل‌های من» — مرتب‌سازی (Sort) چندحالته + نمایش کتاب‌به‌کتاب و به ترتیب شماره فصل
  // =========================================================================
  function getRowChapterNum(row) {
    const ch = curriculum.chapterMap[row.chapter_key];
    if (ch) return ch.numberInt;
    const m = String(row.chapter_key || '').match(/_ch_(\d+)/);
    return m ? parseInt(m[1], 10) : 999;
  }

  function getRowBookOrder(row) {
    return BOOK_ORDER_MAP[row.book_id] ?? 99;
  }

  function getRowNextPendingReviewDate(row) {
    const pending = getRowReviews(row)
      .filter(rv => !rv.done && rv.date)
      .map(rv => rv.date)
      .sort();
    return pending[0] || '9999/99/99';
  }

  function getRowDoneStagesCount(row) {
    const map = parseStagesDone(row.stages_done);
    return RESOURCE_TYPES.filter(t => map[t.key]).length;
  }

  function comparePlannerRows(a, b, sortMode) {
    const mode = sortMode || state.settings.planner_sort_mode || 'book_chapter_asc';

    if (mode === 'book_chapter_asc') {
      const bDiff = getRowBookOrder(a) - getRowBookOrder(b);
      if (bDiff !== 0) return bDiff;
      const cDiff = getRowChapterNum(a) - getRowChapterNum(b);
      if (cDiff !== 0) return cDiff;
      return (a.study_date || '').localeCompare(b.study_date || '');
    }

    if (mode === 'chapter_num_desc') {
      const bDiff = getRowBookOrder(a) - getRowBookOrder(b);
      if (bDiff !== 0) return bDiff;
      return getRowChapterNum(b) - getRowChapterNum(a);
    }

    if (mode === 'study_date_asc') {
      const dDiff = (a.study_date || '9999').localeCompare(b.study_date || '9999');
      if (dDiff !== 0) return dDiff;
      const bDiff = getRowBookOrder(a) - getRowBookOrder(b);
      if (bDiff !== 0) return bDiff;
      return getRowChapterNum(a) - getRowChapterNum(b);
    }

    if (mode === 'study_date_desc') {
      const dDiff = (b.study_date || '').localeCompare(a.study_date || '');
      if (dDiff !== 0) return dDiff;
      return getRowChapterNum(a) - getRowChapterNum(b);
    }

    if (mode === 'next_review_asc') {
      const rDiff = getRowNextPendingReviewDate(a).localeCompare(getRowNextPendingReviewDate(b));
      if (rDiff !== 0) return rDiff;
      return getRowChapterNum(a) - getRowChapterNum(b);
    }

    if (mode === 'incomplete_first') {
      const aDone = a.status === 'تکمیل‌شده' ? 1 : 0;
      const bDone = b.status === 'تکمیل‌شده' ? 1 : 0;
      if (aDone !== bDone) return aDone - bDone;
      const bDiff = getRowBookOrder(a) - getRowBookOrder(b);
      if (bDiff !== 0) return bDiff;
      return getRowChapterNum(a) - getRowChapterNum(b);
    }

    if (mode === 'stages_desc') {
      const sDiff = getRowDoneStagesCount(b) - getRowDoneStagesCount(a);
      if (sDiff !== 0) return sDiff;
      return getRowChapterNum(a) - getRowChapterNum(b);
    }

    if (mode === 'stages_asc') {
      const sDiff = getRowDoneStagesCount(a) - getRowDoneStagesCount(b);
      if (sDiff !== 0) return sDiff;
      return getRowChapterNum(a) - getRowChapterNum(b);
    }

    return getRowChapterNum(a) - getRowChapterNum(b);
  }

  function getFilteredRows() {
    const q = normalizeSearch(state.filters.search);
    const mode = state.settings.planner_sort_mode || 'book_chapter_asc';
    return state.rows
      .filter(r => {
        if (state.filters.book !== 'all' && r.book_id !== state.filters.book) return false;
        if (state.filters.status !== 'all' && r.status !== state.filters.status) return false;
        if (q) {
          const hay = normalizeSearch(`${r.book_title || ''} ${r.chapter_title || ''} ${r.notes || ''}`);
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => comparePlannerRows(a, b, mode));
  }

  function renderSinglePlannerCard(row, hideBookNameInCard = false) {
    const ch = curriculum.chapterMap[row.chapter_key];
    const subCount = ch ? ch.subchapters.length : row.subchapter_count || 0;
    const doneSubs = parseCompletedSubs(row.completed_subs);
    const isCompleted = row.status === 'تکمیل‌شده';
    const isExpanded = state.expandedRowDetails.has(row.id);
    const revs = getRowReviews(row);
    const chNumberFa = ch ? ch.number : toPersianDigits(getRowChapterNum(row));

    const revChips = revs
      .map((rv, idx) => {
        let cls = '';
        if (rv.done) cls = 'done';
        else if (rv.date === engine.today()) cls = 'today';
        else if (rv.date && rv.date < engine.today()) cls = 'overdue';

        return `
          <span class="rev-tag ${cls}">
            <button type="button" data-action="toggle-rev" data-id="${escapeHtml(row.id)}" data-rev-idx="${idx}"
              class="inline-flex items-center gap-1 cursor-pointer" title="کلیک برای تیک انجام مرور">
              <i class="fa-${rv.done ? 'solid fa-circle-check' : 'regular fa-circle'}"></i>
              <span>${formatShortJalali(rv.date)}</span>
            </button>
            <button type="button" data-action="del-single-rev" data-id="${escapeHtml(row.id)}" data-rev-idx="${idx}"
              class="opacity-50 hover:opacity-100 hover:text-rose-600 pr-0.5" title="حذف این مرور">
              <i class="fa-solid fa-xmark text-[10px]"></i>
            </button>
          </span>`;
      })
      .join('');

    return `
      <article class="app-surface rounded-2xl p-3.5 sm:p-4 space-y-2.5 border-r-4" style="border-right-color:${ch?.bookColor || '#0d9488'}">
        <!-- سطر ۱: شماره ترتیب فصل + نام فصل + دکمه کپی زیرفصل + تیک تکمیل -->
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2.5 min-w-0">
            <button type="button" data-action="toggle-complete" data-id="${escapeHtml(row.id)}"
              title="تغییر وضعیت تکمیل فصل"
              class="w-7 h-7 rounded-lg flex items-center justify-center shrink-0 transition ${
                isCompleted
                  ? 'bg-emerald-600 text-white'
                  : 'app-subtle text-slate-400 hover:border-emerald-500 hover:text-emerald-600'
              }">
              <i class="fa-solid fa-check text-xs"></i>
            </button>

            <span class="px-2 py-1 rounded-lg text-[11px] font-black shrink-0"
              style="background-color:${(ch?.bookColor || '#0d9488')}18; color:${ch?.bookColor || '#0d9488'}">
              فصل ${chNumberFa}
            </span>

            <div class="min-w-0">
              <div class="flex items-center gap-2 text-[11px] font-bold text-slate-400">
                ${hideBookNameInCard ? '' : `<span>${escapeHtml(row.book_title)}</span><span>•</span>`}
                <span>مطالعه: <strong class="text-teal-600 dark:text-teal-400">${formatShortJalali(row.study_date)}</strong></span>
              </div>
              <h3 class="text-sm font-black leading-relaxed ${isCompleted ? 'text-emerald-700 dark:text-emerald-400 opacity-75' : ''}">
                ${escapeHtml(ch ? ch.title : row.chapter_title)}
              </h3>
            </div>
          </div>

          <div class="flex items-center gap-1.5 shrink-0">
            <button type="button" class="btn-copy-subs !py-1.5 !px-3 !text-xs"
              data-action="copy-subs" data-chapter="${escapeHtml(row.chapter_key)}" data-id="${escapeHtml(row.id)}">
              <i class="fa-regular fa-copy"></i>
              <span>کپی زیرفصل (${toPersianDigits(subCount)})</span>
            </button>

            <button type="button"
              data-action="open-subs" data-chapter="${escapeHtml(row.chapter_key)}" data-id="${escapeHtml(row.id)}"
              class="app-subtle hover:border-teal-500 px-2.5 py-1.5 rounded-xl text-xs font-bold">
              چک‌لیست (${toPersianDigits(doneSubs.length)}/${toPersianDigits(subCount)})
            </button>

            <button type="button"
              data-action="open-ch-links" data-chapter="${escapeHtml(row.chapter_key)}" data-id="${escapeHtml(row.id)}"
              title="تنظیم یا مشاهده لینک‌های ۶ فایل HTML این فصل"
              class="w-8 h-8 rounded-xl app-subtle hover:border-violet-500 flex items-center justify-center text-violet-600 dark:text-violet-400">
              <i class="fa-solid fa-link text-xs"></i>
            </button>

            <button type="button" data-action="toggle-expand" data-id="${escapeHtml(row.id)}"
              title="ثبت تست، زمان، یادداشت یا حذف"
              class="w-8 h-8 rounded-xl app-subtle hover:border-teal-500 flex items-center justify-center text-slate-500">
              <i class="fa-solid ${isExpanded ? 'fa-chevron-up' : 'fa-ellipsis'} text-xs"></i>
            </button>
          </div>
        </div>

        <!-- سطر میانی: ۶ منبع مطالعه و فایل HTML (پیش‌مطالعه • کتاب درسی • مایندمپ • فلش‌کارت • تست • آزمون) -->
        <div class="pt-2 border-t border-slate-100 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="text-[11px] font-bold text-slate-400 ml-1">منابع فصل:</span>
            ${renderStagePillsHtml(row, false)}
          </div>
          <span class="text-[11px] font-bold text-slate-400">
            ${toPersianDigits(getRowDoneStagesCount(row))} از ۶ منبع خوانده‌شده
          </span>
        </div>

        <!-- سطر ۲: مرورهای فصل + دکمه‌های تک‌کلیکی فوق‌سریع روی خود کارت (+۱، +۳، +۷، +۲۱ یا دلخواه) -->
        <div class="pt-2 border-t border-slate-100 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="text-[11px] font-bold text-slate-400 ml-1">مرورها:</span>
            ${revChips || '<span class="text-[11px] text-slate-400">بدون مرور — با یک کلیک اضافه کنید:</span>'}
          </div>

          <div class="flex items-center gap-1 flex-wrap">
            <button type="button" data-action="quick-add-rev" data-id="${escapeHtml(row.id)}" data-offset="1" class="quick-rev-add-btn" title="افزودن مرور ۱ روز بعد">+۱ر</button>
            <button type="button" data-action="quick-add-rev" data-id="${escapeHtml(row.id)}" data-offset="3" class="quick-rev-add-btn" title="افزودن مرور ۳ روز بعد">+۳ر</button>
            <button type="button" data-action="quick-add-rev" data-id="${escapeHtml(row.id)}" data-offset="7" class="quick-rev-add-btn" title="افزودن مرور ۷ روز بعد">+۷ر</button>
            <button type="button" data-action="quick-add-rev" data-id="${escapeHtml(row.id)}" data-offset="21" class="quick-rev-add-btn" title="افزودن مرور ۲۱ روز بعد">+۲۱ر</button>
            <button type="button" data-action="open-rev-modal" data-id="${escapeHtml(row.id)}"
              class="px-2 py-0.5 rounded-md bg-indigo-500/10 hover:bg-indigo-600 text-indigo-600 dark:text-indigo-400 hover:text-white text-[11px] font-extrabold transition">
              تاریخ دلخواه...
            </button>
          </div>
        </div>

        ${
          isExpanded
            ? `
          <div class="app-subtle rounded-xl p-3 grid grid-cols-2 sm:grid-cols-5 gap-2.5 items-end text-xs">
            <div>
              <label class="block text-[10px] font-bold text-slate-400 mb-1">مدت مطالعه (دقیقه)</label>
              <input type="number" min="0" step="1" value="${Number(row.study_minutes) || 0}"
                data-action="edit-num" data-field="study_minutes" data-id="${escapeHtml(row.id)}"
                class="app-input w-full px-2.5 py-1 font-bold text-center" />
            </div>
            <div>
              <label class="block text-[10px] font-bold text-slate-400 mb-1">تعداد تست</label>
              <input type="number" min="0" value="${Number(row.test_count) || 0}"
                data-action="edit-num" data-field="test_count" data-id="${escapeHtml(row.id)}"
                class="app-input w-full px-2.5 py-1 font-bold text-center" />
            </div>
            <div>
              <label class="block text-[10px] font-bold text-slate-400 mb-1">درصد صحیح</label>
              <input type="number" min="0" max="100" step="any" placeholder="—" value="${row.accuracy_recorded === false || row.test_accuracy == null ? '' : Number(row.test_accuracy) || 0}"
                data-action="edit-num" data-field="test_accuracy" data-id="${escapeHtml(row.id)}"
                class="app-input w-full px-2.5 py-1 font-bold text-emerald-600 text-center" />
            </div>
            <div class="col-span-2 sm:col-span-1">
              <label class="block text-[10px] font-bold text-slate-400 mb-1">یادداشت کوتاه</label>
              <input type="text" placeholder="نکته..." value="${escapeHtml(row.notes || '')}"
                data-action="edit-text" data-field="notes" data-id="${escapeHtml(row.id)}"
                class="app-input w-full px-2.5 py-1" />
            </div>
            <div class="col-span-2 sm:col-span-1 flex justify-end">
              <button type="button" data-action="delete-row" data-id="${escapeHtml(row.id)}"
                class="w-full py-1.5 px-3 rounded-xl bg-rose-500/10 hover:bg-rose-600 text-rose-600 hover:text-white font-bold transition">
                <i class="fa-regular fa-trash-can ml-1"></i>حذف فصل
              </button>
            </div>
          </div>`
            : ''
        }
      </article>`;
  }

  function renderPlannerView() {
    const container = document.getElementById('plannerListContainer');
    const sortSel = document.getElementById('planSortSelect');
    const groupChk = document.getElementById('chkGroupByBook');
    if (sortSel) sortSel.value = state.settings.planner_sort_mode || 'book_chapter_asc';
    if (groupChk) groupChk.checked = Boolean(state.settings.planner_group_by_book);

    const list = getFilteredRows();

    if (list.length === 0) {
      container.innerHTML = `
        <div class="app-surface rounded-2xl p-10 text-center space-y-2">
          <div class="text-sm font-black">فصلی در لیست نیست</div>
          <p class="text-xs text-slate-400">از نوار جستجوی بالا، نام هر فصلی که می‌خواهید را تایپ کنید و «افزودن» را بزنید.</p>
        </div>`;
      return;
    }

    // حالت ۱: نمایش گروه‌بندی‌شده به تفکیک هر کتاب (فصل‌های هر کتاب کنار هم و مرتب بر اساس Sort انتخابی!)
    if (state.settings.planner_group_by_book) {
      const groupedHtml = [];

      curriculum.books.forEach(book => {
        const bookRows = list.filter(r => r.book_id === book.id);
        if (bookRows.length === 0) return;

        // داخل هر کتاب هم بر اساس همان معیار Sort انتخابی (به‌طور پیش‌فرض ترتیب شماره فصل ۱، ۲، ۳...) چیده می‌شوند
        bookRows.sort((a, b) => comparePlannerRows(a, b, state.settings.planner_sort_mode));

        const { planned, done: doneCount } = engine.coverage(bookRows);
        const pct = Math.round(doneCount / planned * 100);
        const isCollapsed = state.collapsedBooks.has(book.id);

        groupedHtml.push(`
          <section class="space-y-2.5" aria-label="فصل‌های ${escapeHtml(book.title)}">
            <!-- سربرگ شیک هر کتاب با آمار پیشرفت و امکان جمع/باز شدن -->
            <div class="app-surface rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 border-r-4" style="border-right-color:${book.color}">
              <button type="button" data-action="toggle-book-group" data-book="${book.id}"
                class="flex items-center gap-2.5 text-right cursor-pointer flex-1 min-w-0">
                <span class="w-8 h-8 rounded-xl flex items-center justify-center text-white shrink-0 shadow-sm" style="background-color:${book.color}">
                  <i class="fa-solid ${book.icon} text-xs"></i>
                </span>
                <div class="min-w-0">
                  <div class="flex items-center gap-2 flex-wrap">
                    <h2 class="text-sm sm:text-base font-black">${escapeHtml(book.title)}</h2>
                    <span class="text-[11px] font-extrabold px-2 py-0.5 rounded-full app-subtle">
                      ${toPersianDigits(planned)} فصل از ${toPersianDigits(book.chapterCount)}${bookRows.length !== planned ? " · " + toPersianDigits(bookRows.length) + " نوبت" : ""}
                    </span>
                  </div>
                </div>
              </button>

              <div class="flex items-center gap-3 shrink-0">
                <div class="hidden sm:flex items-center gap-2 text-xs font-bold text-slate-500">
                  <span>${toPersianDigits(doneCount)} از ${toPersianDigits(planned)} تکمیل (${toPersianDigits(pct)}٪)</span>
                  <div class="w-20 h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    <div class="h-full rounded-full transition-all" style="width:${pct}%; background-color:${book.color}"></div>
                  </div>
                </div>
                <button type="button" data-action="toggle-book-group" data-book="${book.id}"
                  class="w-7 h-7 rounded-lg app-subtle flex items-center justify-center text-slate-500 hover:border-teal-500"
                  title="${isCollapsed ? 'باز کردن فصل‌های این کتاب' : 'جمع کردن فصل‌های این کتاب'}">
                  <i class="fa-solid ${isCollapsed ? 'fa-chevron-down' : 'fa-chevron-up'} text-xs"></i>
                </button>
              </div>
            </div>

            ${
              isCollapsed
                ? ''
                : `<div class="space-y-2.5 pr-1 sm:pr-3 border-r-2 border-dashed border-slate-200 dark:border-slate-800">
                    ${bookRows.map(r => renderSinglePlannerCard(r, true)).join('')}
                  </div>`
            }
          </section>`);
      });

      container.innerHTML = groupedHtml.join('');
      return;
    }

    // حالت ۲: لیست یکسره (وقتی تیک «تفکیک کتاب‌ها» برداشته شود، مثلاً برای دیدن یکجای همه کتاب‌ها به ترتیب تاریخ یا مرور بعدی)
    container.innerHTML = `<div class="space-y-2.5">${list.map(r => renderSinglePlannerCard(r, false)).join('')}</div>`;
  }

  // =========================================================================
  // تب ۳: بانک کتاب‌ها و کپی تک‌کلیکی زیرفصل‌ها
  // =========================================================================
  function renderBankView() {
    const tabsEl = document.getElementById('bankBookTabs');
    const q = normalizeSearch(state.bankFilters.search);

    tabsEl.innerHTML =
      `<button type="button" data-bank-book="all" class="px-3 py-1.5 rounded-xl text-xs font-extrabold shrink-0 transition ${
        state.bankFilters.book === 'all' ? 'bg-teal-600 text-white' : 'app-subtle hover:border-teal-500'
      }">همه ۱۰ کتاب</button>` +
      curriculum.books
        .map(
          b => `
          <button type="button" data-bank-book="${b.id}"
            class="px-3 py-1.5 rounded-xl text-xs font-extrabold shrink-0 flex items-center gap-1.5 transition ${
              state.bankFilters.book === b.id ? 'bg-teal-600 text-white' : 'app-subtle hover:border-teal-500'
            }">
            <i class="fa-solid ${b.icon}"></i>
            <span>${escapeHtml(b.title)}</span>
          </button>`
        )
        .join('');

    const plannedSet = new Set(state.rows.map(r => r.chapter_key));
    const items = [];

    curriculum.books.forEach(b => {
      if (state.bankFilters.book !== 'all' && b.id !== state.bankFilters.book) return;
      b.chapters.forEach(ch => {
        if (q && !chapterMatches(ch, q)) return;
        const inPlan = plannedSet.has(ch.key);
        items.push(`
          <div class="app-surface rounded-2xl p-3.5 flex items-center justify-between gap-3 hover:border-teal-500 transition">
            <div class="min-w-0">
              <div class="flex items-center gap-1.5 text-[11px] font-bold text-slate-400">
                <span>${escapeHtml(b.title)}</span>
                <span>•</span>
                <span>${toPersianDigits(ch.subchapters.length)} زیرفصل</span>
                ${inPlan ? '<span class="text-emerald-600 font-extrabold mr-1">✓ در برنامه</span>' : ''}
              </div>
              <div class="text-xs sm:text-sm font-black mt-0.5 truncate">فصل ${ch.number}: ${escapeHtml(ch.title)}</div>
            </div>

            <div class="flex items-center gap-1.5 shrink-0">
              <button type="button" data-bank-links="${ch.key}" class="app-subtle hover:border-violet-500 px-2.5 py-1.5 rounded-xl text-xs font-bold text-violet-600 dark:text-violet-400" title="لینک‌های ۶ فایل HTML این فصل (${ch.key})">
                <i class="fa-solid fa-link"></i>
              </button>
              <button type="button" class="btn-copy-subs !py-1.5 !px-2.5 !text-xs" data-bank-copy="${ch.key}">
                <i class="fa-regular fa-copy"></i><span>کپی زیرفصل</span>
              </button>
              <button type="button" data-bank-subs="${ch.key}" class="app-subtle hover:border-teal-500 px-2.5 py-1.5 rounded-xl text-xs font-bold" title="مشاهده زیرفصل‌ها">
                <i class="fa-solid fa-list-ul"></i>
              </button>
              <button type="button" data-bank-add="${ch.key}" class="bg-teal-600 hover:bg-teal-700 text-white px-3 py-1.5 rounded-xl text-xs font-extrabold">
                + افزودن
              </button>
            </div>
          </div>`);
      });
    });

    document.getElementById('bankChaptersList').innerHTML =
      items.join('') || `<div class="col-span-full p-8 text-center text-xs text-slate-400">موردی یافت نشد.</div>`;
  }

  // =========================================================================
  // تب ۴: تقویم ماهانه و آمار یکپارچه
  // =========================================================================
  function renderCalendarAndStatsView() {
    // کارت‌های خلاصه
    const { planned, done: completed } = engine.coverage(state.rows);
    let rDone = 0, rTotal = 0, mins = 0, tests = 0;
    state.rows.forEach(r => {
      const revs = getRowReviews(r);
      rTotal += revs.length;
      revs.forEach(x => { if (x.done) rDone++; });
      mins += Number(r.study_minutes) || 0;
      tests += Number(r.test_count) || 0;
    });

    document.getElementById('statPlanned').textContent = toPersianDigits(planned);
    document.getElementById('statCompleted').textContent = toPersianDigits(completed);
    document.getElementById('statReviews').textContent = `${toPersianDigits(rDone)} از ${toPersianDigits(rTotal)}`;
    document.getElementById('statHoursTests').textContent = `${toPersianDigits((mins / 60).toFixed(1))} س | ${toPersianDigits(tests)} تست`;

    // تقویم ماهانه
    const mSelect = document.getElementById('calendarMonthSelect');
    mSelect.value = state.calendarMonthKey;
    const mObj = calendar.months.find(m => m.monthKey === state.calendarMonthKey) || calendar.months[0];

    const stMap = {};
    const rvMap = {};
    state.rows.forEach(r => {
      if (r.study_date) (stMap[r.study_date] = stMap[r.study_date] || []).push(r);
      getRowReviews(r).forEach((rv, idx) => {
        if (rv.date) (rvMap[rv.date] = rvMap[rv.date] || []).push({ row: r, rv, idx });
      });
    });

    const cells = [];
    for (let i = 0; i < mObj.days[0].persianWeekdayCol; i++) {
      cells.push(`<div aria-hidden="true" class="opacity-20 app-subtle rounded-xl"></div>`);
    }

    mObj.days.forEach(d => {
      const sCount = (stMap[d.dateKey] || []).length;
      const rList = rvMap[d.dateKey] || [];
      const rPending = rList.filter(x => !x.rv.done).length;
      const sel = d.dateKey === state.selectedCalDateKey;

      cells.push(`
        <button type="button" data-cal-pick="${d.dateKey}" aria-pressed="${sel}"
          aria-label="${d.prettyLabel}، ${toPersianDigits(sCount)} نوبت مطالعه و ${toPersianDigits(rPending)} مرور باقی‌مانده" class="cal-day-cell ${sel ? 'selected-day' : ''}">
          <div class="flex justify-between items-center">
            <span class="text-xs font-black ${d.isFriday ? 'text-rose-500' : ''}">${d.jdFa}</span>
          </div>
          <div class="space-y-0.5 mt-1">
            ${sCount > 0 ? `<div class="text-[10px] font-bold bg-teal-500/15 text-teal-700 dark:text-teal-300 rounded px-1 truncate">${toPersianDigits(sCount)}<span class="cal-kind"> مطالعه</span></div>` : ''}
            ${rPending > 0 ? `<div class="text-[10px] font-bold bg-amber-500/20 text-amber-700 dark:text-amber-300 rounded px-1 truncate">${toPersianDigits(rPending)}<span class="cal-kind"> مرور</span></div>` : ''}
          </div>
        </button>`);
    });
    document.getElementById('jalaliMonthGrid').innerHTML = cells.join('');

    // پنل روز انتخابی در تقویم
    const selDay = calendar.days[calendar.dateIndexMap[state.selectedCalDateKey]] || mObj.days[0];
    quickDatePair.setDate(selDay.dateKey);
    document.getElementById('calDayPanelTitle').textContent = selDay.prettyLabel;
    const dayS = stMap[selDay.dateKey] || [];
    const dayR = rvMap[selDay.dateKey] || [];

    if (dayS.length === 0 && dayR.length === 0) {
      document.getElementById('calDayPanelBody').innerHTML = `<p class="text-slate-400 py-4 text-center">برنامه‌ای در این روز ثبت نشده است.</p>`;
    } else {
      document.getElementById('calDayPanelBody').innerHTML =
        dayS.map(s => `<div class="app-subtle rounded-xl p-2 font-bold">${s.status === "تکمیل‌شده" ? "✓" : "📚"} ${escapeHtml(s.book_title)} — ${escapeHtml(s.chapter_title)}</div>`).join('') +
        dayR.map(({ row, rv }) => `<div class="app-subtle rounded-xl p-2 font-bold text-amber-600 dark:text-amber-400">${rv.done ? "✓ مرور شد" : "🔄 " + escapeHtml(rv.label)} · ${escapeHtml(row.book_title)} — ${escapeHtml(row.chapter_title)}</div>`).join('');
    }

    // نمودار پوشش کتاب‌ها
    if (typeof Chart !== 'undefined') {
      const ctx = document.getElementById('booksProgressChart');
      if (state.booksChart) state.booksChart.destroy();
      const dark = state.settings.theme === 'dark';
      const color = dark ? '#cbd5e1' : '#334155';

      state.booksChart = new Chart(ctx, {
        type: 'bar',
        data: {
          labels: curriculum.books.map(b => b.title),
          datasets: [
            {
              label: 'فصل‌های در برنامه',
              data: curriculum.books.map(b => new Set(state.rows.filter(r => r.book_id === b.id).map(r => r.chapter_key)).size),
              backgroundColor: 'rgba(13, 148, 136, 0.8)',
              borderRadius: 6
            },
            {
              label: 'تکمیل‌شده',
              data: curriculum.books.map(b => new Set(state.rows.filter(r => r.book_id === b.id && r.status === 'تکمیل‌شده').map(r => r.chapter_key)).size),
              backgroundColor: 'rgba(16, 185, 129, 0.95)',
              borderRadius: 6
            }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          scales: {
            x: { ticks: { color, font: { family: 'Vazirmatn', size: 11 } } },
            y: { beginAtZero: true, ticks: { color } }
          },
          plugins: { legend: { labels: { color, font: { family: 'Vazirmatn' } } } }
        }
      });
    }
  }

  // =========================================================================
  // مدال زیرفصل‌ها + مدال مرور دلخواه
  // =========================================================================
  function openSubModal(chapterKey, rowId = null) {
    const ch = curriculum.chapterMap[chapterKey];
    if (!ch) return;
    const row = rowId ? state.rows.find(r => r.id === rowId) : state.rows.find(r => r.chapter_key === chapterKey);
    state.modalSubContext = { chapterKey, rowId: row ? row.id : null };

    document.getElementById('subModalBook').textContent = ch.bookTitle;
    document.getElementById('subModalTitle').textContent = `فصل ${ch.number}: ${ch.title}`;
    document.getElementById('btnModalToggleAllSubs').classList.toggle('hidden', !row);

    renderSubModalItems();
    document.getElementById('subchaptersModal').classList.remove('hidden');
  }

  function renderSubModalItems() {
    const { chapterKey, rowId } = state.modalSubContext;
    const ch = curriculum.chapterMap[chapterKey];
    if (!ch) return;
    const row = rowId ? state.rows.find(r => r.id === rowId) : null;
    const doneSet = new Set(row ? parseCompletedSubs(row.completed_subs) : []);

    document.getElementById('subModalCounter').textContent = row
      ? `${toPersianDigits(doneSet.size)} از ${toPersianDigits(ch.subchapters.length)} زیرفصل خوانده شده`
      : `${toPersianDigits(ch.subchapters.length)} زیرفصل`;

    document.getElementById('subModalList').innerHTML = ch.subchapters
      .map(s => {
        const done = doneSet.has(s.number);
        return `
          <label class="flex items-center justify-between gap-2 p-2.5 rounded-xl border ${
            done ? 'bg-emerald-500/10 border-emerald-500/30' : 'app-subtle'
          } cursor-pointer">
            <div class="flex items-center gap-2.5 min-w-0">
              <input type="checkbox" data-sub-check="${escapeHtml(s.number)}" ${done ? 'checked' : ''} ${!row ? 'disabled' : ''}
                class="rounded text-teal-600" />
              <span class="${done ? 'line-through opacity-70 font-bold' : 'font-semibold'}">${escapeHtml(s.formatted)}</span>
            </div>
            <button type="button" data-copy-sub-line="${escapeHtml(s.formatted)}" class="text-slate-400 hover:text-teal-600 px-1.5">
              <i class="fa-regular fa-copy"></i>
            </button>
          </label>`;
      })
      .join('');
  }

  function openCustomRevModal(rowId) {
    const row = state.rows.find(r => r.id === rowId);
    if (!row) return;
    state.customRevRowId = rowId;
    document.getElementById('customRevTitle').textContent = `${row.book_title} — ${row.chapter_title}`;
    document.getElementById('customRevStudyDate').textContent = formatShortJalali(row.study_date);
    const used = new Set(state.rows.filter(r => r.chapter_key === row.chapter_key).flatMap(getRowReviews).map(rv => rv.date));
    const next = calendar.days.find(d => d.dateKey > row.study_date && !used.has(d.dateKey));
    revDirectDatePair.setDate(next?.dateKey || calendar.endDateKey);
    renderCustomRevModalList();
    document.getElementById('customRevModal').classList.remove('hidden');
  }

  function renderCustomRevModalList() {
    const row = state.rows.find(r => r.id === state.customRevRowId);
    if (!row) return;
    const revs = getRowReviews(row);
    const box = document.getElementById('customRevListContainer');

    if (revs.length === 0) {
      box.innerHTML = `<div class="app-subtle rounded-xl p-4 text-center text-slate-400">مروری ثبت نشده است. با دکمه‌های بالا با یک کلیک اضافه کنید.</div>`;
      return;
    }

    box.innerHTML = revs
      .map(
        (rv, idx) => `
        <div class="app-subtle rounded-xl p-2.5 flex items-center justify-between gap-2">
          <label class="flex items-center gap-2 cursor-pointer font-bold">
            <input type="checkbox" data-modal-rev-toggle="${idx}" ${rv.done ? 'checked' : ''} class="rounded text-teal-600" />
            <span class="${rv.done ? 'line-through opacity-60' : ''}">${escapeHtml(rv.label)}${rv.original_date ? ' (موعد اولیه ' + escapeHtml(formatShortJalali(rv.original_date)) + ')' : ''} — <strong>${formatShortJalali(rv.date)}</strong> (${toPersianDigits(rv.date)})</span>
          </label>
          <button type="button" data-modal-rev-del="${idx}" class="text-rose-500 hover:bg-rose-500/15 w-7 h-7 rounded-lg flex items-center justify-center">
            <i class="fa-regular fa-trash-can"></i>
          </button>
        </div>`
      )
      .join('');
  }

  // =========================================================================
  // سوییچ تب‌ها و رندر کلی
  // =========================================================================
  const engine = StudyEngine.create(curriculum, calendar, getRowReviews);
  let lastPlan = null;
  const canUndo = () => lastPlan !== null && lastPlan.after === JSON.stringify(state.rows);

  function goDay(date) {
    state.focusDateKey = state.selectedCalDateKey = date;
    state.calendarMonthKey = date.slice(0, 7);
    quickDatePair.setDate(date);
    switchView('today');
  }

  function goBook(bookId) {
    if (state.rows.some(r => r.book_id === bookId)) {
      state.filters = { search: '', book: bookId, status: 'all' };
      state.collapsedBooks.delete(bookId);
      document.getElementById('planFilterBook').value = bookId;
      document.getElementById('planFilterStatus').value = 'all';
      document.getElementById('planSearchInput').value = '';
      switchView('planner');
    } else {
      state.bankFilters = { search: '', book: bookId };
      document.getElementById('bankSearchInput').value = '';
      switchView('bank');
    }
  }

  async function savePlan(plan, settings) {
    const before = !useTables && plan ? JSON.stringify(state.rows) : null;
    if (plan?.mode === 'study') {
      const additions = [];
      for (const { chapter, date, reviews } of plan.items) {
        const { payload } = buildStudyRow(chapter, date, reviews);
        additions.push(useTables ? await createRowApi(payload) : localRow(payload));
      }
      state.rows = state.rows.concat(additions);
    } else if (plan?.mode === 'recover') {
      // Group first. Sorting after each move would invalidate the remaining review indices.
      const changed = new Map();
      for (const { row, idx, date, original } of plan.items) {
        if (!changed.has(row)) changed.set(row, getRowReviews(row));
        const rv = changed.get(row)[idx];
        rv.original_date = original;
        rv.date = date;
        rv.label = 'مرور جبرانی';
      }
      for (const [row, reviews] of changed) {
        const patch = syncRowReviewsFields(row, reviews);
        if (useTables) await patchRowApi(row.id, patch);
      }
    }
    Object.assign(state.settings, settings);
    if (before) lastPlan = { before, after: JSON.stringify(state.rows) };
    await saveSettingsApi();
    if (plan && state.activeView !== 'dashboard') goDay(plan.items[0].date);
    else renderAll();
  }

  function undoPlan() {
    if (!canUndo()) return showToast('پس از ویرایش برنامه امکان لغو چینش وجود ندارد.', 'info');
    state.rows = JSON.parse(lastPlan.before);
    lastPlan = null;
    saveLocalBackup();
    renderAll();
    showToast('چینش لغو شد. تنظیمات زمان‌بندی حفظ شد.');
  }

  const progress = createProgressUI({
    engine, curriculum, calendar, state, setupPair: setupMonthDayPair,
    fa: toPersianDigits, esc: escapeHtml, getIntervals: getDefaultIntervalsArray,
    savePlan, undoPlan, canUndo, goDay, goBook, showToast, switchView
  });

  function switchView(view) {
    if (state.activeView === 'dashboard' && view !== 'dashboard') progress.destroyChart();
    document.getElementById('quickBar').classList.toggle('hidden', view === 'dashboard');
    if (view !== state.activeView) window.scrollTo({ top: 0, behavior: 'instant' });
    state.activeView = view;
    document.querySelectorAll('.main-tab').forEach(b => {
      b.classList.toggle('active', b.dataset.view === view);
      b.setAttribute('aria-pressed', b.dataset.view === view);
    });
    document.querySelectorAll('.app-view').forEach(s => s.classList.toggle('hidden', s.id !== `view-${view}`));
    renderAll();
  }

  function renderAll() {
    renderTopCounters();
    if (state.activeView === 'dashboard') progress.render();
    else if (state.activeView === 'today') renderTodayView();
    else if (state.activeView === 'planner') renderPlannerView();
    else if (state.activeView === 'bank') renderBankView();
    else if (state.activeView === 'calendar') renderCalendarAndStatsView();
  }

  // =========================================================================
  // مقداردهی اولیه کنترل‌ها و رویدادها
  // =========================================================================
  function initUI() {
    // ساخت انتخابگرهای تاریخ ۲ تکه بسیار راحت
    quickDatePair = setupMonthDayPair(
      document.getElementById('quickMonthSelect'),
      document.getElementById('quickDaySelect'),
      state.focusDateKey
    );

    focusDatePair = setupMonthDayPair(
      document.getElementById('focusMonthSelect'),
      document.getElementById('focusDaySelect'),
      state.focusDateKey,
      newDate => {
        goDay(newDate);
      }
    );

    revDirectDatePair = setupMonthDayPair(
      document.getElementById('revDirectMonth'),
      document.getElementById('revDirectDay'),
      state.focusDateKey
    );

    batchStartDatePair = setupMonthDayPair(
      document.getElementById('batchStartMonth'),
      document.getElementById('batchStartDay'),
      state.focusDateKey
    );

    // لیست کتاب‌ها در فیلتر و چینش خودکار
    const filterBook = document.getElementById('planFilterBook');
    const batchBook = document.getElementById('batchBookSelect');
    curriculum.books.forEach(b => {
      filterBook.add(new Option(b.title, b.id));
      batchBook.add(new Option(`${b.title} (${toPersianDigits(b.chapterCount)} فصل)`, b.id));
    });

    const calMonthSel = document.getElementById('calendarMonthSelect');
    calendar.months.forEach(m => calMonthSel.add(new Option(m.label, m.monthKey)));
    calMonthSel.value = state.calendarMonthKey;

    document.getElementById('copyFormatSelect').value = state.settings.copy_format || 'checklist_with_header';
    document.getElementById('inpGlobalIntervals').value = getDefaultIntervalsArray().join(', ');

    selectActiveOmniChapter(ALL_CHAPTERS[0].key, false);
  }

  function bindEvents() {
    // تغییر تم
    document.getElementById('btnToggleTheme').addEventListener('click', () => {
      state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
      applyTheme(state.settings.theme);
      saveSettingsApi();
      if (state.activeView === 'calendar') renderCalendarAndStatsView();
      if (state.activeView === 'dashboard') progress.render();
    });

    // تب‌های اصلی
    document.querySelectorAll('.main-tab').forEach(b => {
      b.addEventListener('click', () => b.dataset.view === 'today' ? goDay(engine.today()) : switchView(b.dataset.view));
    });

    // جستجوی زنده سرفصل‌ها (Omnibox)
    const omniInput = document.getElementById('omniChapterInput');
    const clearBtn = document.getElementById('btnClearOmni');

    omniInput.addEventListener('focus', () => renderOmniDropdown(omniInput.value));
    omniInput.addEventListener('input', () => {
      clearBtn.classList.toggle('hidden', !omniInput.value);
      renderOmniDropdown(omniInput.value, true);
    });
    clearBtn.addEventListener('click', () => {
      omniInput.value = '';
      clearBtn.classList.add('hidden');
      omniInput.focus();
      renderOmniDropdown('', true);
    });

    document.getElementById('omniResultsDropdown').addEventListener('click', e => {
      const copyBtn = e.target.closest('[data-omni-copy]');
      if (copyBtn) {
        e.stopPropagation();
        copyChapterSubs(copyBtn.dataset.omniCopy, copyBtn);
        return;
      }
      const item = e.target.closest('[data-omni-pick]');
      if (item) {
        selectActiveOmniChapter(item.dataset.omniPick, true);
      }
    });

    document.addEventListener('click', e => {
      if (!e.target.closest('#omniSearchWrapper')) {
        document.getElementById('omniResultsDropdown').classList.add('hidden');
      }
    });

    // دکمه‌های کپی و افزودن سریع در نوار بالا
    document.getElementById('btnQuickCopySubs').addEventListener('click', e => {
      copyChapterSubs(state.selectedChapterKey, e.currentTarget);
    });
    document.getElementById('btnQuickAddChapter').addEventListener('click', () => {
      addChapterQuick(state.selectedChapterKey, quickDatePair.getDate());
    });
    document.getElementById('btnPreviewSelectedSubs').addEventListener('click', () => {
      openSubModal(state.selectedChapterKey);
    });

    // ناوبری روز قبل / بعد در «امروز من»
    document.getElementById('btnFocusPrevDay').addEventListener('click', () => {
      const idx = calendar.dateIndexMap[state.focusDateKey] || 0;
      if (idx > 0) {
        goDay(calendar.days[idx - 1].dateKey);
      }
    });
    document.getElementById('btnFocusNextDay').addEventListener('click', () => {
      const idx = calendar.dateIndexMap[state.focusDateKey] || 0;
      if (idx < calendar.days.length - 1) {
        goDay(calendar.days[idx + 1].dateKey);
      }
    });

    // اکشن‌های عمومی کارت‌ها
    document.body.addEventListener('click', async e => {
      const stageToggleBtn = e.target.closest('[data-action="toggle-stage"]');
      if (stageToggleBtn) {
        await toggleRowStageDone(stageToggleBtn.dataset.id, stageToggleBtn.dataset.stage);
        return;
      }

      const openStageHtmlBtn = e.target.closest('[data-action="open-stage-html"]');
      if (openStageHtmlBtn) {
        openStageResourceHtml(openStageHtmlBtn.dataset.chapter, openStageHtmlBtn.dataset.stage, openStageHtmlBtn.dataset.id);
        return;
      }

      const openChLinksBtn = e.target.closest('[data-action="open-ch-links"]');
      if (openChLinksBtn) {
        openChapterLinksModal(openChLinksBtn.dataset.chapter, openChLinksBtn.dataset.id);
        return;
      }

      const copyBtn = e.target.closest('[data-action="copy-subs"]');
      if (copyBtn) {
        copyChapterSubs(copyBtn.dataset.chapter, copyBtn, copyBtn.dataset.id);
        return;
      }

      const subsBtn = e.target.closest('[data-action="open-subs"]');
      if (subsBtn) {
        openSubModal(subsBtn.dataset.chapter, subsBtn.dataset.id);
        return;
      }

      const compBtn = e.target.closest('[data-action="toggle-complete"]');
      if (compBtn) {
        const row = state.rows.find(r => r.id === compBtn.dataset.id);
        if (!row) return;
        row.status = row.status === 'تکمیل‌شده' ? 'در حال مطالعه' : 'تکمیل‌شده';
        saveLocalBackup();
        renderAll();
        await patchRowApi(row.id, { status: row.status });
        return;
      }

      const revToggle = e.target.closest('[data-action="toggle-rev"]');
      if (revToggle) {
        await toggleSingleReviewDone(revToggle.dataset.id, Number(revToggle.dataset.revIdx));
        return;
      }

      const quickRevAdd = e.target.closest('[data-action="quick-add-rev"]');
      if (quickRevAdd) {
        await quickAddReviewOffsetToRow(quickRevAdd.dataset.id, Number(quickRevAdd.dataset.offset));
        return;
      }

      const delSingleRev = e.target.closest('[data-action="del-single-rev"]');
      if (delSingleRev) {
        await removeSingleReviewFromRow(delSingleRev.dataset.id, Number(delSingleRev.dataset.revIdx));
        return;
      }

      const openRevBtn = e.target.closest('[data-action="open-rev-modal"]');
      if (openRevBtn) {
        openCustomRevModal(openRevBtn.dataset.id);
        return;
      }

      const toggleBookGroupBtn = e.target.closest('[data-action="toggle-book-group"]');
      if (toggleBookGroupBtn) {
        const bId = toggleBookGroupBtn.dataset.book;
        if (state.collapsedBooks.has(bId)) state.collapsedBooks.delete(bId);
        else state.collapsedBooks.add(bId);
        renderPlannerView();
        return;
      }

      const expBtn = e.target.closest('[data-action="toggle-expand"]');
      if (expBtn) {
        const id = expBtn.dataset.id;
        if (state.expandedRowDetails.has(id)) state.expandedRowDetails.delete(id);
        else state.expandedRowDetails.add(id);
        renderPlannerView();
        return;
      }

      const delRowBtn = e.target.closest('[data-action="delete-row"]');
      if (delRowBtn) {
        const id = delRowBtn.dataset.id;
        state.rows = state.rows.filter(r => r.id !== id);
        saveLocalBackup();
        renderAll();
        await deleteRowApi(id);
        showToast('فصل حذف شد.', 'info');
      }
    });

    // ویرایش تست، دقیقه و یادداشت در بخش بازشونده کارت
    document.getElementById('plannerListContainer').addEventListener('change', async e => {
      const t = e.target;
      const row = state.rows.find(r => r.id === t.dataset.id);
      if (!row) return;
      if (t.dataset.action === 'edit-num') {
        const f = t.dataset.field;
        const value = Number(t.value);
        if (t.validity.badInput || (f !== 'test_accuracy' && !Number.isSafeInteger(value))) {
          t.value = f === 'test_accuracy' && row.accuracy_recorded === false ? '' : row[f] || 0;
          return showToast('عدد واردشده معتبر نیست. زمان و تعداد تست باید عدد صحیح باشند.', 'error');
        }
        if (!Number.isFinite(value) || value < 0 || (f === 'test_accuracy' && value > 100)) {
          t.value = f === 'test_accuracy' && row.accuracy_recorded === false ? '' : row[f] || 0;
          return showToast(f === 'test_accuracy' ? 'درصد باید بین صفر و صد باشد.' : 'مقدار منفی مجاز نیست.', 'error');
        }
        row[f] = value;
        const patch = { [f]: value };
        if (f === 'test_accuracy') patch.accuracy_recorded = row.accuracy_recorded = t.value !== '';
        saveLocalBackup();
        await patchRowApi(row.id, patch);
      } else if (t.dataset.action === 'edit-text') {
        const f = t.dataset.field;
        row[f] = t.value;
        saveLocalBackup();
        await patchRowApi(row.id, { [f]: row[f] });
      }
    });

    // فیلترهای «فصل‌های من»
    document.getElementById('planSearchInput').addEventListener('input', e => {
      state.filters.search = e.target.value;
      renderPlannerView();
    });
    document.getElementById('planFilterBook').addEventListener('change', e => {
      state.filters.book = e.target.value;
      renderPlannerView();
    });
    document.getElementById('planFilterStatus').addEventListener('change', e => {
      state.filters.status = e.target.value;
      renderPlannerView();
    });
    document.getElementById('planSortSelect').addEventListener('change', async e => {
      state.settings.planner_sort_mode = e.target.value;
      // اگر کاربر مرتب‌سازی «کتاب‌به‌کتاب و به ترتیب شماره فصل» را انتخاب کرد، تفکیک کتاب‌ها هم خودکار فعال شود
      if (e.target.value === 'book_chapter_asc') {
        state.settings.planner_group_by_book = true;
      }
      renderPlannerView();
      await saveSettingsApi();
    });
    document.getElementById('chkGroupByBook').addEventListener('change', async e => {
      state.settings.planner_group_by_book = e.target.checked;
      renderPlannerView();
      await saveSettingsApi();
    });
    document.getElementById('btnCopyAllVisibleSubs').addEventListener('click', async () => {
      const list = getFilteredRows();
      if (!list.length) return showToast('لیست خالی است.', 'error');
      const txt = list
        .map(r => {
          const ch = curriculum.chapterMap[r.chapter_key];
          return formatSubchaptersForCopy(ch, state.settings.copy_format, parseCompletedSubs(r.completed_subs));
        })
        .join('\n\n──────────────\n\n');
      if (!await copyText(txt)) return;
      showToast(`زیرفصل‌های ${toPersianDigits(list.length)} فصل کپی شد!`);
    });

    // رویدادهای تب «بانک کتاب‌ها»
    document.getElementById('bankSearchInput').addEventListener('input', e => {
      state.bankFilters.search = e.target.value;
      renderBankView();
    });
    document.getElementById('bankBookTabs').addEventListener('click', e => {
      const b = e.target.closest('[data-bank-book]');
      if (!b) return;
      state.bankFilters.book = b.dataset.bankBook;
      renderBankView();
    });
    document.getElementById('bankChaptersList').addEventListener('click', e => {
      const lBtn = e.target.closest('[data-bank-links]');
      if (lBtn) return openChapterLinksModal(lBtn.dataset.bankLinks);
      const cBtn = e.target.closest('[data-bank-copy]');
      if (cBtn) return copyChapterSubs(cBtn.dataset.bankCopy, cBtn);
      const sBtn = e.target.closest('[data-bank-subs]');
      if (sBtn) return openSubModal(sBtn.dataset.bankSubs);
      const aBtn = e.target.closest('[data-bank-add]');
      if (aBtn) return addChapterQuick(aBtn.dataset.bankAdd, quickDatePair.getDate());
    });

    // رویدادهای تب «تقویم»
    document.getElementById('calendarMonthSelect').addEventListener('change', e => {
      state.calendarMonthKey = e.target.value;
      const m = calendar.months.find(x => x.monthKey === state.calendarMonthKey);
      if (m) state.selectedCalDateKey = m.days[0].dateKey;
      renderCalendarAndStatsView();
    });
    document.getElementById('btnCalPrevMonth').addEventListener('click', () => {
      const idx = calendar.months.findIndex(m => m.monthKey === state.calendarMonthKey);
      if (idx > 0) {
        state.calendarMonthKey = calendar.months[idx - 1].monthKey;
        state.selectedCalDateKey = calendar.months[idx - 1].days[0].dateKey;
        renderCalendarAndStatsView();
      }
    });
    document.getElementById('btnCalNextMonth').addEventListener('click', () => {
      const idx = calendar.months.findIndex(m => m.monthKey === state.calendarMonthKey);
      if (idx < calendar.months.length - 1) {
        state.calendarMonthKey = calendar.months[idx + 1].monthKey;
        state.selectedCalDateKey = calendar.months[idx + 1].days[0].dateKey;
        renderCalendarAndStatsView();
      }
    });
    document.getElementById('jalaliMonthGrid').addEventListener('click', e => {
      const cell = e.target.closest('[data-cal-pick]');
      if (!cell) return;
      state.selectedCalDateKey = cell.dataset.calPick;
      quickDatePair.setDate(state.selectedCalDateKey);
      renderCalendarAndStatsView();
    });
    document.getElementById('btnGoToThisDayInToday').addEventListener('click', () => {
      goDay(state.selectedCalDateKey);
    });

    // رویدادهای مدال زیرفصل‌ها
    document.getElementById('btnCloseSubModal').addEventListener('click', () => {
      document.getElementById('subchaptersModal').classList.add('hidden');
    });
    document.getElementById('btnModalCopyAll').addEventListener('click', e => {
      copyChapterSubs(state.modalSubContext.chapterKey, e.currentTarget, state.modalSubContext.rowId);
    });
    document.getElementById('btnModalCopyUnchecked').addEventListener('click', async () => {
      const { chapterKey, rowId } = state.modalSubContext;
      const ch = curriculum.chapterMap[chapterKey];
      if (!ch) return;
      const row = rowId ? state.rows.find(r => r.id === rowId) : null;
      const done = new Set(row ? parseCompletedSubs(row.completed_subs) : []);
      const rem = ch.subchapters.filter(s => !done.has(s.number));
      if (!rem.length) return showToast('همه زیرفصل‌ها خوانده شده‌اند!');
      if (!await copyText(`📚 ${ch.bookTitle} — ${ch.fullLabel}\n` + rem.map(s => `☐ ${s.formatted}`).join('\n'))) return;
      showToast(`${toPersianDigits(rem.length)} زیرفصل خوانده‌نشده کپی شد!`);
    });
    document.getElementById('btnModalToggleAllSubs').addEventListener('click', async () => {
      const { chapterKey, rowId } = state.modalSubContext;
      const ch = curriculum.chapterMap[chapterKey];
      const row = rowId ? state.rows.find(r => r.id === rowId) : null;
      if (!ch || !row) return;
      const cur = parseCompletedSubs(row.completed_subs);
      const all = ch.subchapters.map(s => s.number);
      const full = all.every(n => cur.includes(n));
      row.completed_subs = JSON.stringify(full ? [] : all);
      updateChapterProgress(row, full);
      saveLocalBackup();
      renderSubModalItems();
      renderAll();
      await patchRowApi(row.id, { completed_subs: row.completed_subs, status: row.status });
    });
    document.getElementById('subModalList').addEventListener('change', async e => {
      const cb = e.target.closest('[data-sub-check]');
      if (!cb || !state.modalSubContext.rowId) return;
      const row = state.rows.find(r => r.id === state.modalSubContext.rowId);
      if (!row) return;
      const set = new Set(parseCompletedSubs(row.completed_subs));
      const ch = curriculum.chapterMap[row.chapter_key];
      const wasComplete = ch?.subchapters.every(s => set.has(s.number));
      if (cb.checked) set.add(cb.dataset.subCheck);
      else set.delete(cb.dataset.subCheck);
      row.completed_subs = JSON.stringify(Array.from(set));
      updateChapterProgress(row, wasComplete);
      saveLocalBackup();
      renderSubModalItems();
      renderAll();
      await patchRowApi(row.id, { completed_subs: row.completed_subs, status: row.status });
    });
    document.getElementById('subModalList').addEventListener('click', async e => {
      const c = e.target.closest('[data-copy-sub-line]');
      if (c) {
        e.preventDefault();
        if (!await copyText(c.dataset.copySubLine)) return;
        showToast('زیرفصل کپی شد.');
      }
    });

    // رویدادهای مدال مرور دلخواه
    document.getElementById('btnCloseCustomRevModal').addEventListener('click', () => {
      document.getElementById('customRevModal').classList.add('hidden');
    });
    document.querySelectorAll('[data-quick-offset]').forEach(btn => {
      btn.addEventListener('click', async () => {
        await quickAddReviewOffsetToRow(state.customRevRowId, Number(btn.dataset.quickOffset));
        renderCustomRevModalList();
      });
    });
    document.getElementById('btnAddCustomOffset').addEventListener('click', async () => {
      const n = Number(toEnglishDigits(document.getElementById('inpCustomOffsetDays').value));
      if (!Number.isInteger(n) || n < 1) return showToast('تعداد روز را وارد کنید.', 'error');
      await quickAddReviewOffsetToRow(state.customRevRowId, n);
      document.getElementById('inpCustomOffsetDays').value = '';
      renderCustomRevModalList();
    });
    document.getElementById('btnAddDirectDateRev').addEventListener('click', async () => {
      const row = state.rows.find(r => r.id === state.customRevRowId);
      if (!row) return;
      const dKey = revDirectDatePair.getDate();
      if (!reviewAllowed(row, dKey)) return;
      const revs = getRowReviews(row);
      revs.push({ id: `rev_${Date.now()}`, label: `مرور ${toPersianDigits(revs.length + 1)}`, date: dKey, done: false });
      const patch = syncRowReviewsFields(row, revs);
      saveLocalBackup();
      renderCustomRevModalList();
      renderAll();
      await patchRowApi(row.id, patch);
      showToast(`مرور در تاریخ ${formatShortJalali(dKey)} اضافه شد.`);
    });
    document.getElementById('btnClearAllRowRevs').addEventListener('click', async () => {
      const row = state.rows.find(r => r.id === state.customRevRowId);
      if (!row) return;
      const patch = syncRowReviewsFields(row, []);
      saveLocalBackup();
      renderCustomRevModalList();
      renderAll();
      await patchRowApi(row.id, patch);
      showToast('همه مرورهای این فصل پاک شد.');
    });
    document.getElementById('customRevListContainer').addEventListener('change', async e => {
      if (e.target.dataset.modalRevToggle !== undefined) {
        await toggleSingleReviewDone(state.customRevRowId, Number(e.target.dataset.modalRevToggle));
      }
    });
    document.getElementById('customRevListContainer').addEventListener('click', async e => {
      const del = e.target.closest('[data-modal-rev-del]');
      if (del) await removeSingleReviewFromRow(state.customRevRowId, Number(del.dataset.modalRevDel));
    });

    // رویدادهای مدال تنظیمات و ابزار یکپارچه + اتصال فایل‌های HTML و Agent
    const syncSettingsInputs = () => {
      document.getElementById('copyFormatSelect').value = state.settings.copy_format;
      document.getElementById('inpGlobalIntervals').value = getDefaultIntervalsArray().join(', ');
      document.getElementById('inpResourceBaseUrl').value = state.settings.resource_base_url || window.CHAPTER_HTML_MANIFEST?.baseUrl || '';
      document.getElementById('inpResourceUrlTemplate').value = state.settings.resource_url_template || window.CHAPTER_HTML_MANIFEST?.urlTemplate || '';
      document.getElementById('selResourceOpenMode').value = state.settings.resource_open_mode || window.CHAPTER_HTML_MANIFEST?.openMode || 'new_tab';
      document.getElementById('linkedChaptersCountBadge').textContent = `${toPersianDigits(countLinkedResourcesTotal())} نشانی ثبت‌شده`;
    };

    const openSettings = () => {
      batchStartDatePair.setDate(quickDatePair.getDate());
      syncSettingsInputs();
      document.getElementById('settingsModal').classList.remove('hidden');
    };
    document.getElementById('btnOpenSettingsModal').addEventListener('click', openSettings);
    document.getElementById('btnOpenAgentBridge').addEventListener('click', openSettings);
    document.getElementById('btnQuickChangePreset').addEventListener('click', openSettings);
    document.getElementById('btnOpenBatchWizard').addEventListener('click', openSettings);
    document.getElementById('btnCloseSettingsModal').addEventListener('click', () => {
      document.getElementById('settingsModal').classList.add('hidden');
    });

    // کپی دستور آماده برای Agent سیستم شخصی
    document.getElementById('btnCopyAgentPrompt').addEventListener('click', async () => {
      if (!await copyText(buildAgentPromptText())) return;
      showToast('دستور کامل راهنمای Agent کپی شد! برای ایجنت سیستم خود بفرستید.');
    });

    // ذخیره تنظیمات لینک پایه و الگوی خودکار پوشه‌ها
    document.getElementById('btnSaveResourceConfig').addEventListener('click', async () => {
      state.settings.resource_base_url = document.getElementById('inpResourceBaseUrl').value.trim();
      state.settings.resource_url_template = document.getElementById('inpResourceUrlTemplate').value.trim();
      state.settings.resource_open_mode = document.getElementById('selResourceOpenMode').value;
      await saveSettingsApi();
      syncSettingsInputs();
      renderAll();
      showToast('تنظیمات لینک فایل‌های HTML ذخیره شد!');
    });

    // دانلود لیست استاندارد کلیدهای ۲۸۶ فصل برای تحویل به Agent سیستم شخصی
    document.getElementById('btnDownloadAgentKeysJson').addEventListener('click', () => {
      const exportObj = {
        resourceTypes: RESOURCE_TYPES.map(t => ({ key: t.key, label: t.label })),
        books: curriculum.books.map(b => ({
          book_id: b.id,
          book_title: b.title,
          chapters: b.chapters.map(ch => ({
            chapter_key: ch.key,
            chapter_number: ch.numberInt,
            chapter_title: ch.title
          }))
        }))
      };
      const blob = new Blob([JSON.stringify(exportObj, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'residency_286_chapters_keys_for_agent.json';
      a.click();
      URL.revokeObjectURL(url);
      showToast('فایل کلیدهای ۲۸۶ فصل برای Agent دانلود شد.');
    });

    // وارد کردن فایل JSON مپینگ ساخته‌شده توسط Agent
    document.getElementById('inpImportManifestJson').addEventListener('change', async e => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        const chMap = parsed.chapters ?? parsed;
        const links = mergeResourceLinks(chMap);
        const importedChapters = Object.keys(chMap).filter(k => Object.hasOwn(curriculum.chapterMap, k)).length;
        if ((!importedChapters && !parsed.urlTemplate) ||
            (parsed.baseUrl && !isResourceUrl(parsed.baseUrl)) ||
            (parsed.urlTemplate && typeof parsed.urlTemplate !== 'string') ||
            (parsed.openMode && !['modal', 'new_tab'].includes(parsed.openMode))) {
          throw new Error('Invalid manifest');
        }
        state.manifestOverrides = links;
        if (parsed.baseUrl) state.settings.resource_base_url = parsed.baseUrl;
        if (parsed.urlTemplate) state.settings.resource_url_template = parsed.urlTemplate;
        if (parsed.openMode) state.settings.resource_open_mode = parsed.openMode;

        await saveSettingsApi();
        syncSettingsInputs();
        renderAll();
        showToast(`لینک‌های HTML برای ${toPersianDigits(importedChapters)} فصل با موفقیت متصل شد!`);
      } catch (_) {
        showToast('فرمت فایل JSON نامعتبر بود.', 'error');
      }
      e.target.value = '';
    });

    // مدال ویرایش لینک‌های ۶ فایل یک فصل خاص
    document.getElementById('btnCloseChLinksModal').addEventListener('click', () => {
      document.getElementById('chapterLinksModal').classList.add('hidden');
    });
    document.getElementById('btnSaveChLinksModal').addEventListener('click', async () => {
      const { chapterKey, rowId } = state.editingLinksContext;
      if (!chapterKey) return;
      const linksObj = {};
      document.querySelectorAll('[data-ch-link-input]').forEach(inp => {
        const v = inp.value.trim();
        if (v) linksObj[inp.dataset.chLinkInput] = v;
      });
      if (!Object.values(linksObj).every(isResourceUrl)) return showToast('نشانی فایل معتبر نیست.', 'error');
      state.manifestOverrides[chapterKey] = linksObj;
      const row = rowId ? state.rows.find(r => r.id === rowId) : state.rows.find(r => r.chapter_key === chapterKey);
      if (row) {
        row.resource_links = JSON.stringify(linksObj);
        await patchRowApi(row.id, { resource_links: row.resource_links });
      }
      saveLocalBackup();
      document.getElementById('chapterLinksModal').classList.add('hidden');
      renderAll();
      showToast('لینک‌های HTML این فصل ذخیره شد!');
    });

    // مدال نمایشگر داخلی HTML
    document.getElementById('btnCloseHtmlViewer').addEventListener('click', () => {
      document.getElementById('htmlViewerIframe').src = 'about:blank';
      document.getElementById('htmlViewerModal').classList.add('hidden');
    });
    document.getElementById('btnMarkStageDoneFromViewer').addEventListener('click', async () => {
      const { rowId, stageKey } = state.viewerContext;
      if (rowId && stageKey) {
        await toggleRowStageDone(rowId, stageKey, true);
        showToast('این منبع به عنوان خوانده‌شده تیک خورد!');
      }
      document.getElementById('htmlViewerIframe').src = 'about:blank';
      document.getElementById('htmlViewerModal').classList.add('hidden');
    });

    document.querySelectorAll('[data-preset-pick]').forEach(btn => {
      btn.addEventListener('click', () => {
        document.getElementById('inpGlobalIntervals').value = btn.dataset.presetPick;
      });
    });

    document.getElementById('btnSaveGlobalIntervals').addEventListener('click', async () => {
      const input = document.getElementById('inpGlobalIntervals');
      let arr;
      try { arr = parseIntervalsString(input.value); }
      catch (_) { return showToast('فاصله‌ها باید عدد صحیح بین ۱ و ۶۰۰ باشند. برای مرور دستی کادر را خالی بگذارید.', 'error'); }
      input.value = arr.join(', ');
      state.settings.default_intervals_json = JSON.stringify(arr);
      await saveSettingsApi();
      renderTopCounters();
      showToast('الگوی مرور پیش‌فرض ذخیره شد!');
    });

    document.getElementById('copyFormatSelect').addEventListener('change', e => {
      state.settings.copy_format = e.target.value;
      saveSettingsApi();
      showToast('فرمت کپی زیرفصل ذخیره شد.');
    });

    // چینش خودکار کتاب
    document.getElementById('btnRunBatchSchedule').addEventListener('click', async e => {
      const btn = e.currentTarget;
      const book = curriculum.books.find(b => b.id === document.getElementById('batchBookSelect').value);
      if (!book) return;
      const startKey = batchStartDatePair.getDate();
      const step = Number(document.getElementById('batchStepDays').value);
      if (!Number.isInteger(step) || step < 1 || step > 30) {
        return showToast('فاصلهٔ فصل‌ها باید عددی صحیح بین ۱ تا ۳۰ روز باشد.', 'error');
      }
      const skipFri = document.getElementById('batchSkipFridays').checked;

      const existing = new Set(state.rows.map(r => r.chapter_key));
      const todoChapters = book.chapters.filter(c => !existing.has(c.key));
      if (!todoChapters.length) return showToast('همه فصل‌های این کتاب قبلاً در برنامه هستند!');

      // اول همهٔ تاریخ‌ها را می‌سنجیم تا برنامه‌ای ناقص یا فشرده در روز آخر ثبت نشود.
      const schedule = [];
      let cursor = calendar.dateIndexMap[startKey];
      const intervals = getDefaultIntervalsArray();
      let skipped = 0;
      for (const ch of todoChapters) {
        if (skipFri && calendar.days[cursor]?.isFriday) cursor++;
        const day = calendar.days[cursor];
        if (!day) {
          return showToast('تا پایان تقویم برای همهٔ فصل‌ها جا نیست. تاریخ شروع یا فاصله را تغییر دهید.', 'error');
        }
        const item = buildStudyRow(ch, day.dateKey, intervals);
        schedule.push(item.payload);
        skipped += item.skipped;
        cursor += step;
      }

      btn.disabled = true;
      const title = btn.textContent;
      btn.textContent = 'در حال افزودن...';
      try {
        for (const payload of schedule) state.rows.push(await createRowApi(payload));
      } finally {
        btn.disabled = false;
        btn.textContent = title;
      }
      saveLocalBackup();
      document.getElementById('settingsModal').classList.add('hidden');
      switchView('planner');
      showToast(`${toPersianDigits(todoChapters.length)} فصل از «${book.title}» وارد برنامه شد!`);
      reportSkippedReviews(skipped);
    });

    // پشتیبان‌گیری و بازیابی
    document.getElementById('btnBackupConflict').addEventListener('click', () => document.getElementById('btnExportBackup').click());
    document.getElementById('btnExportBackup').addEventListener('click', () => {
      const backup = { settings: state.settings, rows: state.rows, manifestOverrides: state.manifestOverrides };
      const blob = new Blob([JSON.stringify(backup, null, 2)], {
        type: 'application/json'
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Residency_Backup_${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('فایل پشتیبان دانلود شد.');
    });

    document.getElementById('inpImportBackup').addEventListener('change', async e => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const { rows, settings, links } = prepareBackup(JSON.parse(await file.text()));
        if (useTables) {
          for (const row of rows) state.rows.push(await createRowApi(row));
        } else {
          state.rows = state.rows.concat(rows);
        }
        state.settings = settings;
        state.manifestOverrides = links;
        await saveSettingsApi();
        applyTheme(state.settings.theme);
        syncSettingsInputs();
        renderAll();
        showToast(`پشتیبان بازیابی شد. ${toPersianDigits(rows.length)} فصل جدید اضافه شد.`);
      } catch (_) {
        showToast('فایل نامعتبر بود.', 'error');
      }
      e.target.value = '';
    });

    // تایمر ساده پومودورو در هدر
    const timer = state.pomodoro;
    const updateClock = () => {
      const seconds = Math.ceil(timer.remainingMs / 1000);
      const m = String(Math.floor(seconds / 60)).padStart(2, '0');
      const s = String(seconds % 60).padStart(2, '0');
      document.getElementById('pomoDisplay').textContent = `${m}:${s}`;
      document.getElementById('pomoPlayIcon').className = timer.running
        ? 'fa-solid fa-pause text-[9px]'
        : 'fa-solid fa-play text-[9px]';
    };

    const stopClock = () => {
      clearInterval(timer.timerId);
      timer.running = false;
    };

    // در زبانهٔ پس‌زمینه، فاصلهٔ واقعی اجرای رویدادها ممکن است بیشتر از یک ثانیه شود.
    const tick = () => {
      if (!timer.running) return;
      timer.remainingMs = Math.max(0, timer.deadline - Date.now());
      if (timer.remainingMs === 0) {
        stopClock();
        timer.remainingMs = timer.totalSeconds * 1000;
        showToast(`${toPersianDigits(timer.totalSeconds / 60)} دقیقه مطالعه متمرکز تمام شد! خسته نباشید.`);
      }
      updateClock();
    };
    document.addEventListener('visibilitychange', tick);
    document.getElementById('btnPomoStartPause').addEventListener('click', () => {
      if (timer.running) {
        tick();
        stopClock();
      } else {
        timer.running = true;
        timer.deadline = Date.now() + timer.remainingMs;
        timer.timerId = setInterval(tick, 1000);
      }
      updateClock();
    });
    document.getElementById('pomoDisplay').addEventListener('click', () => {
      stopClock();
      const nextMins = timer.totalSeconds === 50 * 60 ? 25 : timer.totalSeconds === 25 * 60 ? 90 : 50;
      timer.totalSeconds = nextMins * 60;
      timer.remainingMs = timer.totalSeconds * 1000;
      updateClock();
      showToast(`تایمر روی ${toPersianDigits(nextMins)} دقیقه تنظیم شد.`);
    });

    // بستن مدال‌ها با کلیک بیرون
    ['subchaptersModal', 'customRevModal', 'settingsModal', 'chapterLinksModal', 'htmlViewerModal'].forEach(id => {
      const m = document.getElementById(id);
      if (!m) return;
      m.addEventListener('click', e => {
        if (e.target === m) {
          if (id === 'htmlViewerModal') document.getElementById('htmlViewerIframe').src = 'about:blank';
          m.classList.add('hidden');
        }
      });
    });
  }

  async function bootstrap() {
    await loadData();
    initUI();
    bindEvents();
    progress.bind();
    // Refresh on resume and at local midnight without moving a manually selected day.
    function refreshDate() {
      const current = calendar.localDateKey();
      if (current === calendar.realTodayJalali) return;
      const prior = engine.today();
      calendar.realTodayJalali = current;
      const next = engine.today();
      if (prior === next) return;
      if (state.focusDateKey === prior) state.focusDateKey = next;
      if (quickDatePair.getDate() === prior) quickDatePair.setDate(next);
      if (batchStartDatePair.getDate() === prior) batchStartDatePair.setDate(next);
      if (state.selectedCalDateKey === prior) {
        state.selectedCalDateKey = next;
        state.calendarMonthKey = next.slice(0, 7);
      }
      if (document.getElementById('smartDialog').open) {
        document.getElementById('smartDialog').close();
        showToast('روز عوض شد. پیش‌نمایش برنامه را دوباره بررسی کنید.', 'info');
      }
      if (state.activeView === 'planner' && document.activeElement.matches('article input')) {
        renderTopCounters();
        document.activeElement.addEventListener('blur', () => setTimeout(renderAll, 0), { once: true });
      } else renderAll();
    }
    const watchDay = () => {
      const now = new Date();
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      setTimeout(() => { refreshDate(); watchDay(); }, midnight - now + 50);
    };
    watchDay();
    window.addEventListener('focus', refreshDate);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshDate(); });
    const initialTab = new URLSearchParams(window.location.search).get('tab') || window.location.hash.replace(/^#(?:view-)?/, '');
    if (['dashboard', 'today', 'planner', 'bank', 'calendar'].includes(initialTab)) {
      switchView(initialTab);
    } else {
      switchView(state.activeView);
    }
  }

  document.addEventListener('DOMContentLoaded', bootstrap);
})();
