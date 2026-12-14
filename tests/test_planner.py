"""Integration tests with an isolated server, fresh Chromium contexts and no external network."""
import json
import os
import runpy
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]
ROWS = "residency_excel_rows_v1"
SETTINGS = "residency_excel_settings_v1"
LINKS = "residency_html_manifest_v1"


class PlannerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        pw = sync_playwright().start()
        cls.addClassCleanup(pw.stop)
        cls.browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"))
        cls.addClassCleanup(cls.browser.close)

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.data = Path(tmp.name)
        with patch.dict(os.environ, RESIDENT_PLANNER_DATA=tmp.name):
            app = runpy.run_path(str(ROOT / "start-server.py"))

        class Handler(app["Handler"]):
            def log_message(self, *args):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.addCleanup(server.server_close)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        self.url = f"http://127.0.0.1:{server.server_port}/برنامه/"
        self.errors = []

    def tearDown(self):
        self.assertEqual(self.errors, [])

    def open(self, suffix="", *, file=False, mobile=False, clock=False):
        context = self.browser.new_context(
            timezone_id="Asia/Tehran", viewport={"width": 390 if mobile else 1366, "height": 844}
        )
        self.addCleanup(context.close)
        page = context.new_page()
        page.set_default_timeout(7000)
        page.on("pageerror", lambda exc: self.errors.append(str(exc)))
        page.on("requestfailed", lambda req: self.errors.append((req.url, req.failure)))
        page.on("response", lambda r: self.errors.append(r.url) if r.status >= 400 and
                not r.url.endswith("/__storage/save") else None)
        page.route("https://**", lambda route: route.abort())
        # 01:00 on the 23rd of Azar in Tehran, while UTC is still on the 22nd.
        if clock:
            page.clock.install(time="2026-12-13T21:30:00Z")
        else:
            page.clock.set_fixed_time("2026-12-13T21:30:00Z")
        base = (ROOT / "برنامه/index.html").as_uri() if file else self.url
        page.goto(base + suffix)
        page.wait_for_function("document.querySelector('#quickDaySelect').value")
        return page

    def stored(self, page, key=ROWS):
        return page.evaluate("k => JSON.parse(localStorage.getItem(k))", key)

    def wait_for_disk(self, page):
        page.wait_for_function("window.__DISK_STORAGE_STATUS__ === 'saved'")

    def import_backup(self, page, data):
        page.set_input_files("#inpImportBackup", {
            "name": "backup.json", "mimeType": "application/json",
            "buffer": json.dumps(data).encode()
        })
        page.wait_for_function("document.querySelector('#inpImportBackup').value === ''")

    def test_private_data_and_daily_backup(self):
        p = self.open()
        for request in [p.request.get, p.request.head]:
            self.assertEqual(request(self.url + "../data/").status, 403)
        p.click("#btnQuickAddChapter")
        self.wait_for_disk(p)
        first = self.stored(p)
        p.click("#todayStudyContainer [data-action=toggle-complete]")
        self.wait_for_disk(p)
        backups = list(self.data.glob("backups/*/*.json"))
        self.assertEqual(len(backups), 1)
        backup = json.loads(backups[0].read_text(encoding="utf-8"))
        self.assertEqual(json.loads(backup["values"][ROWS]), first)
        response = p.request.get(self.url)
        head = p.request.head(self.url)
        self.assertEqual(head.status, 200)
        self.assertEqual(int(head.headers["content-length"]), len(response.body()))

    def test_mobile_calendar_and_offline_assets(self):
        p = self.open("#view-calendar", mobile=True)
        self.assertEqual(p.locator(".app-view:visible").count(), 1)
        self.assertTrue(p.locator("#view-calendar").is_visible())
        self.assertEqual(p.input_value("#quickDaySelect"), "1405/09/23")
        self.assertEqual(p.evaluate("[APP_CURRICULUM.totalChapters, APP_CURRICULUM.totalSubchapters,"
                                    "STUDY_CALENDAR.totalDays, STUDY_CALENDAR.months.length]"),
                         [286, 3947, 546, 18])
        self.assertTrue(p.evaluate("!!Chart.getChart('booksProgressChart')"))
        self.assertTrue(p.evaluate("document.fonts.ready.then(() => document.fonts.check('16px Vazirmatn', 'آذر'))"))
        self.assertEqual(p.locator("#jalaliMonthGrid > [aria-hidden=true]:visible").count(), 1)
        p.click("[data-cal-pick='1405/09/29']")
        p.click("#btnGoToThisDayInToday")
        self.assertEqual(p.input_value("#quickDaySelect"), "1405/09/29")

    def test_end_of_range(self):
        p = self.open()
        p.select_option("#quickMonthSelect", "1407/02")
        p.select_option("#quickDaySelect", "1407/02/30")
        p.click("#btnQuickAddChapter")
        reviews = json.loads(self.stored(p)[0]["custom_reviews"])
        self.assertEqual([r["date"] for r in reviews], ["1407/02/31"])
        self.assertIn("۴ مرور", p.inner_text("#toastContainer"))
        p.click("[data-view=planner]")
        p.click("article [data-offset='7']")
        self.assertEqual(json.loads(self.stored(p)[0]["custom_reviews"]), reviews)
        p.click("#btnOpenSettingsModal")
        p.select_option("#batchBookSelect", "path")
        p.select_option("#batchStartMonth", "1407/02")
        p.select_option("#batchStartDay", "1407/02/31")
        p.click("#btnRunBatchSchedule")
        self.assertEqual(len(self.stored(p)), 1)
        self.assertIn("جا نیست", p.inner_text("#toastContainer"))
        self.wait_for_disk(p)

    def test_batch_and_review_toggle(self):
        p = self.open()
        p.click("#btnOpenSettingsModal")
        p.select_option("#batchBookSelect", "path")
        p.fill("#batchStepDays", "1")
        p.click("#btnRunBatchSchedule")
        days = [r["study_date"] for r in self.stored(p)]
        self.assertEqual(len(set(days)), 14)
        fridays = p.evaluate("STUDY_CALENDAR.days.filter(d => d.isFriday).map(d => d.dateKey)")
        self.assertFalse(set(days) & set(fridays))
        p.locator("article [data-action=toggle-rev]").first.click()
        self.assertTrue(self.stored(p)[0]["rev1_done"])
        self.wait_for_disk(p)

    def test_progress_and_disk_restore(self):
        p = self.open()
        p.fill("#omniChapterInput", "دارودرمانی")
        p.click("[data-omni-pick=psych_ch_23]")
        p.click("#btnQuickAddChapter")
        self.assertEqual(self.stored(p)[0]["subchapter_count"], 69)
        for key in ["prestudy", "textbook", "mindmap", "flashcard", "qbank", "exam"]:
            p.click(f"#todayStudyContainer [data-action=toggle-stage][data-stage={key}]")
        self.assertEqual(self.stored(p)[0]["status"], "تکمیل‌شده")
        p.click("#todayStudyContainer [data-action=toggle-stage][data-stage=exam]")
        self.assertEqual(self.stored(p)[0]["status"], "در حال مطالعه")
        p.click("#todayStudyContainer [data-action=open-subs]")
        p.click("#btnModalToggleAllSubs")
        self.assertEqual(self.stored(p)[0]["status"], "تکمیل‌شده")
        p.locator("[data-sub-check]").first.uncheck()
        self.assertEqual(self.stored(p)[0]["status"], "در حال مطالعه")
        self.wait_for_disk(p)
        restored = self.open("?tab=planner")
        self.assertEqual(self.stored(restored), self.stored(p))
        self.assertEqual(restored.locator("article:visible").count(), 1)

    def test_backup_round_trip_and_invalid_file(self):
        source = self.open(file=True)
        source.click("#btnToggleTheme")
        source.click("#btnQuickAddChapter")
        source.click("#todayStudyContainer [data-action=open-ch-links]")
        source.fill("[data-ch-link-input=prestudy]", "../prestudy/درس.html")
        source.click("#btnSaveChLinksModal")
        source.click("#btnOpenSettingsModal")
        source.select_option("#copyFormatSelect", "markdown")
        with source.expect_download() as downloaded:
            source.click("#btnExportBackup")
        data = json.loads(downloaded.value.path().read_text(encoding="utf-8"))
        self.assertEqual(data["manifestOverrides"]["epi_ch_1"]["prestudy"], "../prestudy/درس.html")
        p = self.open()
        p.click("#btnOpenSettingsModal")
        self.import_backup(p, data)
        self.import_backup(p, data)
        self.assertEqual(self.stored(p), data["rows"])
        self.assertEqual(self.stored(p, SETTINGS), data["settings"])
        self.assertEqual(self.stored(p, LINKS), data["manifestOverrides"])
        self.assertEqual(p.input_value("#copyFormatSelect"), "markdown")
        self.assertTrue(p.evaluate("document.documentElement.classList.contains('dark')"))
        another = dict(data["rows"][0], id="new")
        self.import_backup(p, {"rows": [another, None], "settings": {"theme": "light"}})
        self.assertEqual(self.stored(p), data["rows"])
        self.assertEqual(self.stored(p, SETTINGS)["theme"], "dark")
        self.import_backup(p, {"rows": [another, another]})
        self.assertEqual(len(self.stored(p)), 2)
        self.wait_for_disk(p)

    def test_pomodoro_elapsed_time_and_pause(self):
        p = self.open(clock=True)
        p.click("#pomoDisplay")
        self.assertEqual(p.inner_text("#pomoDisplay"), "25:00")
        p.click("#btnPomoStartPause")
        p.clock.fast_forward(60000)
        self.assertEqual(p.inner_text("#pomoDisplay"), "24:00")
        p.click("#btnPomoStartPause")
        p.clock.fast_forward(60000)
        self.assertEqual(p.inner_text("#pomoDisplay"), "24:00")
        p.click("#btnPomoStartPause")
        p.clock.fast_forward(24 * 60000)
        self.assertIn("۲۵ دقیقه مطالعه", p.inner_text("#toastContainer"))
        self.assertEqual(p.inner_text("#pomoDisplay"), "25:00")

    def test_clipboard_search_and_study_details(self):
        p = self.open()
        p.context.grant_permissions(["clipboard-read", "clipboard-write"])
        p.click("#btnQuickCopySubs")
        p.wait_for_selector("#btnQuickCopySubs.copied")
        self.assertEqual(p.locator("#quickSubCountBadge").count(), 1)
        p.fill("#omniChapterInput", "abcdefg")
        self.assertTrue(p.is_disabled("#btnQuickAddChapter"))
        p.fill("#omniChapterInput", "روانپزشكي فصل 23")
        p.click("[data-omni-pick=psych_ch_23]")
        self.assertEqual(p.inner_text("#quickSubCountBadge"), "(۶۹)")
        p.click("#btnQuickCopySubs")
        p.wait_for_function("async () => (await navigator.clipboard.readText()).includes('دارودرمانی')")
        p.click("#btnQuickAddChapter")
        p.click("[data-view=planner]")
        p.click("article [data-action=toggle-expand]")
        for field, value in [("test_accuracy", "150"), ("study_minutes", "-5"), ("test_count", "8")]:
            p.fill(f"input[data-field={field}]", value)
            p.press(f"input[data-field={field}]", "Tab")
        row = self.stored(p)[0]
        self.assertEqual((row["test_accuracy"], row["study_minutes"], row["test_count"]), (0, 0, 8))
        self.wait_for_disk(p)

    def test_smart_study_preview_confirm_undo_and_save(self):
        p = self.open("?tab=dashboard")
        p.click("#view-dashboard [data-smart=study]")
        p.click("#pickAll")
        self.assertTrue(p.is_disabled("#applySmart"))
        p.check("#smartChoices input[value=psych]")
        p.select_option("#smartSpan", "7")
        p.fill("#daily_target_hours", "4")
        p.click("#moreParams summary")
        p.fill("#chapter_limit", "1")
        self.assertIsNone(self.stored(p))
        self.assertGreater(p.locator(".sp-task").count(), 0)
        self.assertLessEqual(p.locator(".sp-task").count(), 6)
        p.click("#applySmart")
        rows = self.stored(p)
        self.assertEqual(len(set(r["study_date"] for r in rows)), len(rows))
        self.assertTrue(all(r["book_id"] == "psych" for r in rows))
        friday = p.evaluate("STUDY_CALENDAR.days.filter(d => d.isFriday).map(d => d.dateKey)")
        for r in rows:
            self.assertNotIn(r["study_date"], friday)
            for rv in json.loads(r["custom_reviews"]):
                self.assertNotIn(rv["date"], friday)
        p.click("#view-dashboard [data-undo-plan]")
        self.assertEqual(self.stored(p), [])
        self.assertEqual(self.stored(p, SETTINGS)["chapter_limit"], 1)
        p.click("#view-dashboard [data-smart=study]")
        p.click("#applySmart")
        self.wait_for_disk(p)
        restored = self.open("?tab=dashboard")
        self.assertEqual(self.stored(p), self.stored(restored))
        self.assertEqual(self.stored(restored, SETTINGS)["daily_target_hours"], 4)
        self.assertFalse(restored.locator("[data-undo-plan]").is_visible())

    def test_selected_overdue_preserves_dates_and_status(self):
        p = self.open()
        p.click("#btnOpenSettingsModal")
        reviews = [
            {"id": "done", "label": "done", "date": "1405/09/04", "done": True},
            {"id": "older", "label": "old", "date": "1405/09/05", "done": False},
            {"id": "second", "label": "2", "date": "1405/09/07", "done": False},
            {"id": "leave", "label": "3", "date": "1405/09/09", "done": False},
            {"id": "future", "label": "next", "date": "1405/09/24", "done": False}
        ]
        self.import_backup(p, {"rows": [{"id": "a", "chapter_key": "card_ch_1",
            "status": "تکمیل‌شده", "study_date": "1405/09/01", "custom_reviews": json.dumps(reviews)}]})
        p.click("#btnCloseSettingsModal")
        before = self.stored(p)
        p.click("#btnBringOverdueToToday")
        p.select_option("#smartSpan", "3")
        p.uncheck("#smartChoices input[value='2']")
        self.assertEqual(p.locator(".sp-task").count(), 2)
        self.assertEqual(self.stored(p), before)
        p.click("#applySmart")
        row = self.stored(p)[0]
        after = {r["id"]: r for r in json.loads(row["custom_reviews"])}
        self.assertEqual(after["done"], reviews[0])
        self.assertEqual(after["leave"], reviews[3])
        self.assertEqual(after["future"], reviews[4])
        self.assertEqual(after["older"]["date"], "1405/09/23")
        self.assertEqual(after["second"]["date"], "1405/09/25")
        self.assertEqual(after["older"]["original_date"], "1405/09/05")
        self.assertEqual(row["rev3_date"], "1405/09/23")
        self.assertEqual(row["status"], "تکمیل‌شده")
        p.click("#dayPlanBar [data-undo-plan]")
        self.assertEqual(self.stored(p), before)
        self.wait_for_disk(p)

    def test_dashboard_interactions_mobile(self):
        p = self.open("#view-dashboard", mobile=True)
        self.assertFalse(p.is_visible("#quickBar"))
        p.click("[data-period='30']")
        p.click("[data-metric=tests]")
        self.assertEqual(p.evaluate("Chart.getChart('studyTrend').data.datasets[0].label"), "تست")
        p.select_option("#bookRanking", "weak")
        p.click("#view-dashboard [data-smart=goal]")
        p.select_option("#goalMonth", "1406/02")
        p.select_option("#goalDay", "1406/02/15")
        p.fill("#daily_target_hours", "0")
        self.assertTrue(p.is_disabled("#applySmart"))
        p.fill("#daily_target_hours", "5.5")
        p.click("#jumpPreview")
        p.click("#saveCapacity")
        self.assertEqual(self.stored(p, SETTINGS)["target_date"], "1406/02/15")
        self.assertEqual(self.stored(p), [])
        self.assertIn("اردیبهشت", p.inner_text("[data-smart=goal]"))
        p.click("[data-go-book=psych]")
        self.assertTrue(p.is_visible("#view-bank"))
        self.assertEqual(p.locator("[data-bank-add]").count(), 25)
        p.click("[data-view=dashboard]")
        p.click(".pr-load:nth-of-type(2)")
        self.assertEqual(p.input_value("#quickDaySelect"), "1405/09/24")
        self.assertTrue(p.is_visible("#view-today"))
        self.wait_for_disk(p)


    def test_disk_save_retry(self):
        p = self.open()
        p.route("**/__storage/save", lambda route: route.fulfill(status=503, json={"ok": False}), times=1)
        p.click("#btnQuickAddChapter")
        p.wait_for_selector("#saveStatusBadge.save-error")
        self.assertIn("تلاش مجدد", p.inner_text("#saveStatusBadge"))
        p.click("#todayStudyContainer [data-action=toggle-complete]")
        self.wait_for_disk(p)
        self.assertEqual(p.inner_text("#saveStatusBadge").strip(), "ذخیره روی دیسک")
        self.assertEqual(self.stored(self.open())[0]["status"], "تکمیل‌شده")

    def test_future_day_is_not_today_or_overdue(self):
        p = self.open()
        p.click("#btnQuickAddChapter")
        p.select_option("#focusDaySelect", "1405/09/27")
        self.assertFalse(p.is_visible("#overdueAlertBox"))
        self.assertEqual(p.inner_text("#badgeTodayTasks"), "۱")
        p.click("#dayPlanBar [data-smart=study]")
        self.assertEqual(p.input_value("#smartDay"), "1405/09/27")
        p.click("[data-mode=recover]")
        self.assertEqual(p.locator("#smartChoices input").count(), 0)
        self.assertTrue(p.is_disabled("#applySmart"))
        p.click("#smartClose")
        p.click("[data-view=planner]")
        self.assertEqual(p.locator(".rev-tag.overdue").count(), 0)
        p.click("[data-view=today]")
        self.assertEqual(p.input_value("#focusDaySelect"), "1405/09/23")
        self.wait_for_disk(p)

    def test_midnight_and_manual_browse(self):
        p = self.open(clock=True)
        p.click("#btnQuickAddChapter")
        self.wait_for_disk(p)
        p.click("#dayPlanBar [data-smart=study]")
        p.clock.fast_forward(23 * 3600000 + 500)
        self.assertFalse(p.is_visible("#smartDialog"))
        self.assertEqual(p.input_value("#focusDaySelect"), "1405/09/24")
        self.assertEqual(p.input_value("#quickDaySelect"), "1405/09/24")
        self.assertIn("۱ از ۱", p.inner_text("#todayReviewCount"))
        p.click("[data-view=dashboard]")
        p.click("[data-open-missed]")
        self.assertTrue(p.is_visible("#missedStudies button"))
        p.click("#missedStudies button")
        self.assertEqual(p.input_value("#focusDaySelect"), "1405/09/23")
        p.clock.fast_forward(24 * 3600000)
        self.assertEqual(p.input_value("#focusDaySelect"), "1405/09/23")
        p.click("[data-view=today]")
        self.assertEqual(p.input_value("#focusDaySelect"), "1405/09/25")
        self.assertEqual(p.inner_text("#overdueCountText"), "۱")

    def test_manual_review_dates_duplicates_and_intervals(self):
        p = self.open()
        p.click("#btnOpenSettingsModal")
        p.fill("#inpGlobalIntervals", "۷، ١، ۳، ۳")
        p.click("#btnSaveGlobalIntervals")
        self.assertEqual(p.input_value("#inpGlobalIntervals"), "1, 3, 7")
        for text in ["1.5, 3", "-5", "۴, bad", "1, 0", "700"]:
            p.fill("#inpGlobalIntervals", text)
            p.click("#btnSaveGlobalIntervals")
            self.assertEqual(self.stored(p, SETTINGS)["default_intervals_json"], "[1,3,7]")
        p.click("#btnCloseSettingsModal")
        p.click("#btnQuickAddChapter")
        p.click("#btnQuickAddChapter")
        self.assertEqual(len(self.stored(p)), 1)
        p.click("[data-view=planner]")
        p.click("[data-offset='1']")
        self.assertEqual(p.locator(".rev-tag").count(), 3)
        p.click("article [data-action=open-rev-modal]")
        for day in ("22", "23", "24", "25", "25"):
            p.select_option("#revDirectDay", "1405/09/" + day)
            p.click("#btnAddDirectDateRev")
        self.assertEqual([r["date"] for r in json.loads(self.stored(p)[0]["custom_reviews"])],
                         ["1405/09/24", "1405/09/25", "1405/09/26", "1405/09/30"])
        self.wait_for_disk(p)

    def test_planner_distinguishes_sessions_from_chapters(self):
        p = self.open()
        p.click("#btnQuickAddChapter")
        p.click("#todayStudyContainer [data-action=toggle-complete]")
        p.click("#btnFocusNextDay")
        p.click("#btnQuickAddChapter")
        p.click("[data-view=planner]")
        self.assertEqual(p.locator("article").count(), 2)
        self.assertIn("۱ فصل از ۶۹ · ۲ نوبت", p.inner_text("#plannerListContainer"))
        p.click("[data-view=calendar]")
        self.assertEqual(p.inner_text("#statPlanned"), "۱")
        self.assertEqual(p.inner_text("#statCompleted"), "۱")
        p.click("[data-cal-pick='1405/09/29']")
        self.assertEqual(p.input_value("#quickDaySelect"), "1405/09/29")
        p.click("#btnOpenSettingsModal")
        self.assertEqual(p.input_value("#batchStartDay"), "1405/09/29")
        self.wait_for_disk(p)

    def test_incomplete_over_budget_never_displays_free(self):
        p = self.open()
        p.click("#btnQuickAddChapter")
        p.click("[data-view=planner]")
        p.click("[data-action=toggle-expand]")
        p.fill("[data-field=test_count]", "1.5")
        p.press("[data-field=test_count]", "Tab")
        self.assertEqual(self.stored(p)[0]["test_count"], 0)
        p.fill("[data-field=study_minutes]", "510")
        p.press("[data-field=study_minutes]", "Tab")
        p.click("[data-view=dashboard]")
        self.assertIn("ناتمام", p.locator(".pr-load").first.inner_text())
        self.assertTrue(p.locator(".pr-load").first.locator(".pr-red").is_visible())
        p.click("[data-view=today]")
        self.assertIn("ناتمام", p.inner_text("#dayPlanBar"))
        self.wait_for_disk(p)

    def test_invalid_import_is_atomic_and_legacy_checklist_is_normalized(self):
        p = self.open()
        p.click("#btnOpenSettingsModal")
        row = dict(id="old", chapter_key="card_ch_1", study_date="1405/09/03")
        for bad in [dict(test_count=-1), dict(test_accuracy=103), dict(completed_subs="[3000]"),
                    dict(custom_reviews=[dict(date="1405/09/04", done="false")]),
                    dict(stages_done='{"exam":"no"}')]:
            self.import_backup(p, {"rows": [row, dict(row, id="bad", **bad)]})
            self.assertIsNone(self.stored(p))
        self.import_backup(p, {"rows": [row], "settings": {"rest_days": "0123456"}})
        self.assertIsNone(self.stored(p))
        self.import_backup(p, {"rows": [dict(row, completed_subs=[1, "۱", "2"])]})
        self.assertEqual(json.loads(self.stored(p)[0]["completed_subs"]), ["۱", "۲"])
        self.wait_for_disk(p)

    def test_old_tab_cannot_overwrite_saved_work_and_can_download_its_copy(self):
        p = self.open()
        old = self.open()
        p.click("#btnQuickAddChapter")
        self.wait_for_disk(p)
        old.click("#btnToggleTheme")
        old.wait_for_selector("#storageConflict:visible")
        self.assertEqual(old.evaluate("window.__DISK_STORAGE_STATUS__"), "conflict")
        with old.expect_download() as downloaded:
            old.click("#btnBackupConflict")
        self.assertEqual(json.loads(downloaded.value.path().read_text())["settings"]["theme"], "dark")
        fresh = self.open()
        self.assertEqual(self.stored(fresh), self.stored(p))
        self.assertEqual(self.stored(fresh, SETTINGS)["theme"], "light")

    def test_lost_receipt_can_retry_same_tab(self):
        p = self.open()
        def lose_receipt(route):
            self.assertTrue(route.fetch().ok)
            route.fulfill(status=503, json={"ok": False})
        p.route("**/__storage/save", lose_receipt, times=1)
        p.click("#btnQuickAddChapter")
        p.wait_for_selector("#saveStatusBadge.save-error")
        p.click("#todayStudyContainer [data-action=toggle-complete]")
        self.wait_for_disk(p)
        self.assertEqual(self.stored(self.open())[0]["status"], "تکمیل‌شده")

    def test_mobile_readable_bank_and_calendar(self):
        p = self.open("?tab=bank", mobile=True)
        p.set_viewport_size({"width": 330, "height": 780})
        p.locator("[data-bank-add]").first.click()
        self.assertTrue(p.evaluate("""() => [...document.querySelectorAll('#bankChaptersList > div')]
            .every(card => card.firstElementChild.clientWidth >= 200 &&
                           card.scrollWidth <= card.clientWidth + 1)"""))
        p.click("[data-view=calendar]")
        self.assertTrue(p.is_visible(".cal-key"))
        self.assertIn("۱ نوبت مطالعه", p.get_attribute("[data-cal-pick='1405/09/23']", "aria-label"))
        p.click("[data-view=planner]")
        self.assertTrue(p.evaluate("""() => document.querySelector('article').scrollWidth <=
            document.querySelector('article').clientWidth + 1"""))
        self.wait_for_disk(p)

    def test_book_links_distinguish_address_from_verified_content(self):
        p = self.open("?tab=bank")
        for book, ch, visible in [("uro", "uro_ch_14", True), ("card", "card_ch_34", True),
                                   ("card", "card_ch_33", False)]:
            p.click(f"[data-bank-book={book}]")
            p.click(f"[data-bank-links={ch}]")
            self.assertEqual(p.is_visible("#chapterLinkNote"), visible)
            p.click("#btnCloseChLinksModal")
        p.click("#btnOpenSettingsModal")
        self.assertIn("۴۸۸ نشانی", p.inner_text("#linkedChaptersCountBadge"))

    def test_legacy_unversioned_disk_file_can_be_updated(self):
        p = self.open()
        p.click("#btnQuickAddChapter")
        self.wait_for_disk(p)
        bucket, = (self.data / "html_storage").glob("*.json")
        content = json.loads(bucket.read_text())
        del content["revision"]
        bucket.write_text(json.dumps(content))
        p = self.open()
        p.click("#todayStudyContainer [data-action=toggle-complete]")
        self.wait_for_disk(p)
        self.assertEqual(self.stored(self.open())[0]["status"], "تکمیل‌شده")

    def test_complete_plan_is_saved_together_with_preferences(self):
        p = self.open("?tab=dashboard")
        p.click("#view-dashboard [data-smart=study]")
        p.select_option("#smartSpan", "546")
        p.fill("#daily_target_hours", "9")
        self.assertEqual(p.locator(".sp-task").count(), 286)
        p.click("#applySmart")
        self.wait_for_disk(p)
        saved = self.open("?tab=dashboard")
        self.assertEqual(self.stored(saved, SETTINGS)["daily_target_hours"], 9)
        rows = self.stored(saved)
        self.assertEqual(len(rows), 286)
        self.assertEqual(sum(len(json.loads(r["custom_reviews"])) for r in rows), 1430)
        self.assertEqual(self.stored(p), rows)


if __name__ == "__main__":
    unittest.main()
