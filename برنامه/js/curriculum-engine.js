/**
 * پارسر ساختار سرفصل‌ها و زیرفصل‌ها + موتور دقیق تقویم شمسی (۱ آذر ۱۴۰۵ تا ۳۱ اردیبهشت ۱۴۰۷)
 * نسخه وب‌اپلیکیشن جامع برنامه‌ریزی و مرور دستیاری پزشکی
 */

function toPersianDigits(val) {
  if (val === null || val === undefined) return '';
  const persian = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];
  return String(val).replace(/\d/g, d => persian[Number(d)]);
}

function toEnglishDigits(str) {
  if (!str) return '';
  return String(str)
    .replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d))
    .replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d));
}

function parseCurriculum() {
  const fullText =
    (typeof RAW_CURRICULUM_TEXT !== 'undefined' ? RAW_CURRICULUM_TEXT : '') +
    '\n' +
    (typeof RAW_CURRICULUM_TEXT_2 !== 'undefined' ? RAW_CURRICULUM_TEXT_2 : '');

  const books = [];
  let currentBook = null;
  let currentChapter = null;

  const lines = fullText.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('===BOOK:')) {
      const inner = line.replace(/^===BOOK:/, '').replace(/===$/, '').trim();
      const parts = inner.split('|').map(s => s.trim());
      currentBook = {
        id: parts[0],
        title: parts[1],
        color: parts[2] || '#0d9488',
        icon: parts[3] || 'fa-book-medical',
        chapters: []
      };
      books.push(currentBook);
      currentChapter = null;
    } else if (line.startsWith('## ') && currentBook) {
      const chRaw = line.slice(3).trim();
      const match = chRaw.match(/^([۰-۹0-9]+)\.\s*(.+)$/);
      const numStr = match ? match[1] : toPersianDigits(currentBook.chapters.length + 1);
      const chTitle = match ? match[2].trim() : chRaw;
      const chKey = `${currentBook.id}_ch_${toEnglishDigits(numStr)}`;
      currentChapter = {
        key: chKey,
        bookId: currentBook.id,
        bookTitle: currentBook.title,
        bookColor: currentBook.color,
        bookIcon: currentBook.icon,
        number: numStr,
        numberInt: parseInt(toEnglishDigits(numStr), 10) || currentBook.chapters.length + 1,
        title: chTitle,
        fullLabel: `فصل ${numStr}: ${chTitle}`,
        subchapters: []
      };
      currentBook.chapters.push(currentChapter);
    } else if (line.startsWith('### ') && currentChapter) {
      const subRaw = line.slice(4).trim();
      const match = subRaw.match(/^([۰-۹0-9]+)\.\s*(.+)$/);
      const subNum = match ? match[1] : toPersianDigits(currentChapter.subchapters.length + 1);
      const subTitle = match ? match[2].trim() : subRaw;
      currentChapter.subchapters.push({
        number: subNum,
        title: subTitle,
        formatted: `${subNum}. ${subTitle}`
      });
    }
  }

  let totalChapters = 0;
  let totalSubchapters = 0;
  const chapterMap = {};

  books.forEach(b => {
    b.chapterCount = b.chapters.length;
    b.subchapterCount = b.chapters.reduce((acc, c) => acc + c.subchapters.length, 0);
    totalChapters += b.chapterCount;
    totalSubchapters += b.subchapterCount;
    b.chapters.forEach(c => {
      chapterMap[c.key] = c;
    });
  });

  return { books, totalChapters, totalSubchapters, chapterMap };
}

const JALALI_MONTH_NAMES = [
  '',
  'فروردین',
  'اردیبهشت',
  'خرداد',
  'تیر',
  'مرداد',
  'شهریور',
  'مهر',
  'آبان',
  'آذر',
  'دی',
  'بهمن',
  'اسفند'
];

// ترتیب استاندارد ایام هفته در تقویم ایران (شنبه = ۰ ... جمعه = ۶)
const JS_DAY_TO_PERSIAN_INDEX = {
  6: 0, // Saturday -> شنبه
  0: 1, // Sunday -> یکشنبه
  1: 2, // Monday -> دوشنبه
  2: 3, // Tuesday -> سه‌شنبه
  3: 4, // Wednesday -> چهارشنبه
  4: 5, // Thursday -> پنجشنبه
  5: 6  // Friday -> جمعه
};

const WEEKDAY_NAMES_UTC = [
  'یکشنبه',
  'دوشنبه',
  'سه‌شنبه',
  'چهارشنبه',
  'پنجشنبه',
  'جمعه',
  'شنبه'
];

function generateStudyCalendar() {
  const fmtParts = new Intl.DateTimeFormat('en-US-u-ca-persian', {
    timeZone: 'UTC',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });

  const days = [];
  const dateIndexMap = {};
  const monthsMap = new Map();

  const startUTC = Date.UTC(2026, 10, 19, 12, 0, 0);
  const endUTC = Date.UTC(2028, 4, 25, 12, 0, 0);
  const DAY_MS = 86400000;

  let capturing = false;
  let seqIndex = 0;

  // استخراج تاریخ امروز واقعی به شمسی تا اگر داخل بازه بود، روی امروز فوکوس کند
  // تاریخ محلی دستگاه را مانند سایر روزهای تقویم در ظهر UTC تبدیل می‌کنیم.
  function localDateKey() {
    const now = new Date();
    const localDay = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(), 12);
    const parts = fmtParts.formatToParts(localDay);
    return ['year', 'month', 'day'].map(type => parts.find(p => p.type === type).value).join('/');
  }
  const realTodayJalali = localDateKey();

  for (let ts = startUTC; ts <= endUTC; ts += DAY_MS) {
    const d = new Date(ts);
    const parts = fmtParts.formatToParts(d);
    let jy = 0, jm = 0, jd = 0;
    for (const p of parts) {
      if (p.type === 'year') jy = parseInt(p.value, 10);
      if (p.type === 'month') jm = parseInt(p.value, 10);
      if (p.type === 'day') jd = parseInt(p.value, 10);
    }

    const key = `${jy}/${String(jm).padStart(2, '0')}/${String(jd).padStart(2, '0')}`;
    if (key === '1405/09/01') capturing = true;

    if (capturing) {
      const utcDay = d.getUTCDay();
      const persianWeekdayCol = JS_DAY_TO_PERSIAN_INDEX[utcDay]; // 0=شنبه ... 6=جمعه
      const monthKey = `${jy}/${String(jm).padStart(2, '0')}`;
      const monthLabel = `${JALALI_MONTH_NAMES[jm]} ${toPersianDigits(jy)}`;
      const isoGregorian = d.toISOString().slice(0, 10);

      const dayObj = {
        index: seqIndex,
        dayNumber: seqIndex + 1,
        dateKey: key,
        dateFa: toPersianDigits(key),
        jy,
        jm,
        jd,
        jdFa: toPersianDigits(jd),
        monthKey,
        monthName: JALALI_MONTH_NAMES[jm],
        monthLabel,
        weekdayName: WEEKDAY_NAMES_UTC[utcDay],
        persianWeekdayCol,
        isFriday: utcDay === 5,
        gregorian: isoGregorian,
        prettyLabel: `${WEEKDAY_NAMES_UTC[utcDay]} ${toPersianDigits(jd)} ${JALALI_MONTH_NAMES[jm]} ${toPersianDigits(jy)}`
      };

      days.push(dayObj);
      dateIndexMap[key] = seqIndex;

      if (!monthsMap.has(monthKey)) {
        monthsMap.set(monthKey, {
          monthKey,
          jy,
          jm,
          label: monthLabel,
          days: []
        });
      }
      monthsMap.get(monthKey).days.push(dayObj);

      seqIndex++;
      if (key === '1407/02/31') break;
    }
  }

  const defaultFocusDate =
    realTodayJalali in dateIndexMap ? realTodayJalali :
      (realTodayJalali < days[0].dateKey ? days[0].dateKey : days.at(-1).dateKey);

  return {
    days,
    totalDays: days.length,
    dateIndexMap,
    months: Array.from(monthsMap.values()),
    startDateKey: '1405/09/01',
    endDateKey: '1407/02/31',
    realTodayJalali,
    localDateKey,
    defaultFocusDate
  };
}

/**
 * فرمت‌بندی هوشمند کپی زیرفصل‌ها در کلیپ‌بورد ویژه وب‌اپ، نوشن، تلگرام، تودولیست یا یادداشت‌ها
 */
function formatSubchaptersForCopy(chapter, formatMode = 'checklist_with_header', completedSubNums = []) {
  if (!chapter) return '';
  const subs = chapter.subchapters || [];
  const doneSet = new Set(completedSubNums);

  if (formatMode === 'markdown') {
    const header = `### 📚 ${chapter.bookTitle} — فصل ${chapter.number}: ${chapter.title}`;
    const body = subs
      .map(s => `- [${doneSet.has(s.number) ? 'x' : ' '}] ${s.formatted}`)
      .join('\n');
    return `${header}\n${body}`;
  }

  if (formatMode === 'clean_lines') {
    return subs.map(s => s.formatted).join('\n');
  }

  if (formatMode === 'compact_inline') {
    return `${chapter.bookTitle} (${chapter.fullLabel}): ` + subs.map(s => s.formatted).join(' • ');
  }

  // حالت پیش‌فرض: چک‌لیست شکیل با تیک وضعیت فعلی
  const header = `📚 ${chapter.bookTitle} — فصل ${chapter.number}: ${chapter.title} (${toPersianDigits(subs.length)} زیرفصل)`;
  const body = subs
    .map(s => `${doneSet.has(s.number) ? '✅' : '☐'} ${s.formatted}`)
    .join('\n');
  return `${header}\n${body}`;
}

window.APP_CURRICULUM = parseCurriculum();
window.STUDY_CALENDAR = generateStudyCalendar();
window.CurriculumHelpers = {
  toPersianDigits,
  toEnglishDigits,
  formatSubchaptersForCopy
};
