#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
رزیدنت‌پلنر — سرور لوکال با ذخیره‌سازی روی دیسک
=========================================================================
این سرور همان فایل‌های HTML را سرو می‌کند، اما یک قابلیت مهم اضافه دارد:
داده‌هایی که برنامه، مایندمپ‌ها و آزمون‌ها در localStorage مرورگر ذخیره
می‌کنند، به‌صورت خودکار در پوشه data روی دیسک آینه می‌شوند.

بنابراین:
  - با حذف کش/داده مرورگر، اطلاعات از بین نمی‌رود.
  - با عوض کردن مرورگر یا پروفایل هم اطلاعات برمی‌گردد.
  - فایل‌های اصلی HTML دست‌نخورده می‌مانند؛ تزریق فقط هنگام سرو انجام می‌شود.

اجرا:
    python start-server.py
    python start-server.py --no-browser

پوشه داده به‌صورت پیش‌فرض:
    <پوشه رزیدنتی>/data

برای تغییر محل داده (مثلاً برای تست):
    set RESIDENT_PLANNER_DATA=C:\\path\\to\\data
"""

import hashlib
import http.server
import io
import json
import os
import re
import shutil
import sys
import threading
import time
import urllib.parse
import webbrowser
from datetime import datetime, timezone
from pathlib import Path

HOST = "127.0.0.1"
PORT = 8080
APP_DIR_NAME = "برنامه"
PLANNER_PAGE = APP_DIR_NAME + "/index.html"

ROOT = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.abspath(
    os.environ.get("RESIDENT_PLANNER_DATA") or os.path.join(ROOT, "data")
)
STORAGE_DIR = os.path.join(DATA_DIR, "html_storage")
BACKUP_DIR = os.path.join(DATA_DIR, "backups")

MAX_BODY = 200 * 1024 * 1024  # 200 MB
BACKUP_KEEP_DAYS = 30

LOCK = threading.RLock()


# ---------------------------------------------------------------------------
# ابزارهای فایل و JSON
# ---------------------------------------------------------------------------
def ensure_dirs():
    os.makedirs(STORAGE_DIR, exist_ok=True)
    os.makedirs(BACKUP_DIR, exist_ok=True)


def read_json(path, default):
    try:
        with open(path, "r", encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return default


def atomic_write_json(path, obj):
    ensure_dirs()
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(obj, fh, ensure_ascii=False, separators=(",", ":"))
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp, path)


def backup_once(path):
    """یک نسخه روزانه از فایل داده نگه می‌دارد."""
    if not os.path.isfile(path):
        return
    ensure_dirs()
    day = datetime.now().strftime("%Y-%m-%d")
    dest_dir = os.path.join(BACKUP_DIR, day)
    os.makedirs(dest_dir, exist_ok=True)
    dest = os.path.join(dest_dir, os.path.basename(path))
    if not os.path.exists(dest):
        try:
            shutil.copy2(path, dest)
        except OSError:
            pass


def prune_backups():
    cutoff = time.time() - BACKUP_KEEP_DAYS * 86400
    try:
        for name in os.listdir(BACKUP_DIR):
            p = os.path.join(BACKUP_DIR, name)
            if os.path.isdir(p) and os.path.getmtime(p) < cutoff:
                shutil.rmtree(p, ignore_errors=True)
    except OSError:
        pass


def page_hash(rel_path):
    return hashlib.sha1(rel_path.encode("utf-8")).hexdigest()


def bucket_path(rel_path):
    return os.path.join(STORAGE_DIR, page_hash(rel_path) + ".json")


def load_bucket(rel_path):
    obj = read_json(bucket_path(rel_path), None)
    if not isinstance(obj, dict):
        return None
    values = obj.get("values")
    if not isinstance(obj.get("revision", ""), str):
        return None
    if not isinstance(values, dict):
        return None
    clean = {}
    for k, v in values.items():
        if isinstance(k, str) and isinstance(v, str):
            clean[k] = v
    return {"page": rel_path, "values": clean, "revision": obj.get("revision", "")}


def save_bucket(rel_path, values, revision=""):
    path = bucket_path(rel_path)
    backup_once(path)
    atomic_write_json(
        path,
        {
            "page": rel_path,
            "revision": revision,
            "updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "values": values,
        },
    )


def safe_rel_path(page):
    """فقط مسیر فایل موجود در یکی از پوشه‌های محتوای برنامه پذیرفته می‌شود."""
    if not isinstance(page, str) or not page:
        return None
    page = page.replace("\\", "/").lstrip("/")
    norm = os.path.normpath(page).replace("\\", "/")
    if norm in ("", ".", "..") or norm.startswith("../") or os.path.isabs(norm):
        return None
    if not norm.lower().endswith(".html"):
        return None
    if not is_injectable(norm):
        return None
    abs_path = os.path.abspath(os.path.join(ROOT, norm))
    root_abs = os.path.abspath(ROOT)
    try:
        if os.path.commonpath([abs_path, root_abs]) != root_abs:
            return None
    except ValueError:
        return None
    if not os.path.isfile(abs_path):
        return None
    return norm


# ---------------------------------------------------------------------------
# پل ذخیره‌سازی (در ابتدای <head> هر صفحه تزریق می‌شود)
# ---------------------------------------------------------------------------
BRIDGE_JS = r"""
(function () {
  'use strict';
  var CFG = window.__SERVER_STORAGE__ || { page: '', bucketExists: false, values: {} };
  var LS;
  try { LS = window.localStorage; } catch (e) { return; }
  if (!LS) return;
  window.__DISK_STORAGE_ACTIVE__ = true;

  function reportStatus(status) {
    if (window.__DISK_STORAGE_STATUS__ === status) return;
    window.__DISK_STORAGE_STATUS__ = status;
    window.dispatchEvent(new Event('planner-storage-status'));
  }


  var P = Storage.prototype;
  var nGet = P.getItem, nSet = P.setItem, nDel = P.removeItem, nClear = P.clear;
  var mem = Object.create(null);
  var pending = Object.create(null);
  var captured = Object.create(null);
  var inflight = null;
  var timer = null;
  // A tab may retry its own failed/in-flight batch. Another tab must reopen
  // the latest revision before it can replace the planner's full snapshot.
  var revision = CFG.revision;
  var writer = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
  var sequence = 0;
  var conflict = false;

  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function safeString(v) { return String(v); }

  /* ۱) بازگرداندن داده‌های ذخیره‌شده روی دیسک به حافظه مرورگر */
  try {
    for (var k in CFG.values) {
      if (!has(CFG.values, k)) continue;
      mem[k] = safeString(CFG.values[k]);
      try { nSet.call(LS, k, mem[k]); } catch (e) { /* سهمیه پر است؛ در حافظه می‌ماند */ }
    }
  } catch (e) {}

  function schedule() {
    if (timer || inflight) return;
    timer = setTimeout(function () { timer = null; flush(false); }, 200);
  }

  function collect() {
    var changes = [];
    for (var k in pending) {
      if (has(pending, k)) changes.push({ key: k, value: pending[k] });
    }
    return changes;
  }

  function queue(key, value) {
    if (conflict) return;
    pending[key] = value;
    if (window.__DISK_STORAGE_STATUS__ !== 'retry') reportStatus('pending');
    /* مقادیر بزرگ (مثل تصاویر مایندمپ) فوراً فرستاده می‌شوند */
    if (!CFG.planner && typeof value === 'string' && value.length > 200000) {
      if (timer) { clearTimeout(timer); timer = null; }
      flush(false);
      return;
    }
    schedule();
  }

  function mergeBack(changes) {
    for (var i = 0; i < changes.length; i++) {
      var c = changes[i];
      if (!has(pending, c.key)) pending[c.key] = c.value;
    }
  }

  function flush(sync) {
    if (conflict) return;
    if (timer) { clearTimeout(timer); timer = null; }

    if (inflight) {
      if (!sync) return;
      for (var k in inflight) {
        if (has(inflight, k) && !has(pending, k)) pending[k] = inflight[k];
      }
      inflight = null;
    }

    var changes = collect();
    if (!changes.length) return;
    pending = Object.create(null);

    var payload = { page: CFG.page, changes: changes };
    if (CFG.planner) {
      payload.base = revision;
      payload.revision = writer + ':' + (++sequence);
    }
    var text = JSON.stringify(payload);
    var blob = null;
    try { blob = new Blob([text], { type: 'application/json' }); } catch (e) {}

    if (sync) {
      /* اول sendBeacon (مطمئن‌ترین راه هنگام بستن صفحه) */
      if (blob && navigator.sendBeacon) {
        try {
          if (navigator.sendBeacon('/__storage/save', blob)) return;
        } catch (e) {}
      }
      /* برای داده‌های بزرگ، تلاش همگام */
      try {
        var xhr = new XMLHttpRequest();
        xhr.open('POST', '/__storage/save', false);
        xhr.setRequestHeader('Content-Type', 'application/json');
        xhr.send(text);
        return;
      } catch (e) {}
    }

    inflight = Object.create(null);
    for (var i = 0; i < changes.length; i++) inflight[changes[i].key] = changes[i].value;

    var batch = inflight;
    fetch('/__storage/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: text
    }).then(function (r) {
      if (inflight !== batch) return;
      if (CFG.planner && r.status === 409) {
        conflict = true;
        inflight = null;
        pending = Object.create(null);
        reportStatus('conflict');
        return;
      }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      if (CFG.planner) revision = payload.revision;
      inflight = null;
      if (Object.keys(pending).length) schedule();
      else reportStatus('saved');
    }).catch(function () {
      if (inflight !== batch) return;
      mergeBack(changes);
      inflight = null;
      reportStatus('retry');
      if (timer) { clearTimeout(timer); timer = null; }
      timer = setTimeout(function () { timer = null; flush(false); }, 2000);
    });
  }

  /* ۲) خواندن/نوشتن localStorage با آینه‌سازی روی دیسک */
  P.getItem = function (key) {
    if (this !== LS) return nGet.call(this, key);
    key = safeString(key);
    if (has(mem, key)) return mem[key];
    if (CFG.planner && CFG.bucketExists && key.indexOf('residency_') === 0) return null;
    var value = nGet.call(this, key);
    /* اگر هنوز فایلی روی دیسک نبود، داده‌های قبلی مرورگر را یک‌بار بردار */
    if (value !== null && !CFG.bucketExists && !captured[key]) {
      captured[key] = true;
      queue(key, value);
    }
    return value;
  };

  P.setItem = function (key, value) {
    if (this !== LS) return nSet.call(this, key, value);
    key = safeString(key);
    value = safeString(value);
    mem[key] = value;
    try { nSet.call(this, key, value); } catch (e) {}
    queue(key, value);
  };

  P.removeItem = function (key) {
    if (this !== LS) return nDel.call(this, key);
    key = safeString(key);
    delete mem[key];
    try { nDel.call(this, key); } catch (e) {}
    queue(key, null);
  };

  P.clear = function () {
    if (this !== LS) return nClear.call(this);
    if (CFG.planner) {
      // Only remove this page's keys. Use the same revision check as any edit.
      var keys = Object.keys(mem).concat(Object.keys(CFG.values));
      for (var i = 0; i < keys.length; i++) LS.removeItem(keys[i]);
      return;
    }
    for (var k in mem) { if (has(mem, k)) delete mem[k]; }
    try { nClear.call(this); } catch (e) {}
    pending = Object.create(null);
    try {
      var text = JSON.stringify({ page: CFG.page });
      if (navigator.sendBeacon) {
        navigator.sendBeacon('/__storage/clear', new Blob([text], { type: 'application/json' }));
      } else {
        fetch('/__storage/clear', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: text
        });
      }
    } catch (e) {}
  };

  window.addEventListener('pagehide', function () { flush(true); });
  window.addEventListener('beforeunload', function () { flush(true); });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') flush(false);
  });
})();
"""


def build_bridge_snippet(rel_path, bucket):
    values = bucket["values"] if bucket else {}
    cfg = {
        "page": rel_path,
        "bucketExists": bucket is not None,
        "planner": rel_path == PLANNER_PAGE,
        "revision": bucket["revision"] if bucket else "",
        "values": values,
    }
    payload = json.dumps(cfg, ensure_ascii=False, separators=(",", ":"))
    payload = payload.replace("</", "<\\/")
    payload = payload.replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
    # JSON.parse روی یک رشته انجام می‌شود تا کلیدهای عجیب مثل __proto__ هم بی‌خطر باشند
    literal = json.dumps(payload, ensure_ascii=False)
    literal = literal.replace("</", "<\\/")
    literal = literal.replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
    return (
        "<!-- disk-storage-bridge (auto-injected, not written to file) -->\n"
        "<script>window.__SERVER_STORAGE__=JSON.parse(" + literal + ");</script>\n"
        "<script>" + BRIDGE_JS + "</script>\n"
    )


def inject_into_html(text, snippet):
    m = re.search(r"<head\b[^>]*>", text, re.I)
    if m:
        idx = m.end()
    else:
        m = re.search(r"<html\b[^>]*>", text, re.I)
        idx = m.end() if m else 0
    return text[:idx] + "\n" + snippet + text[idx:]


def is_injectable(rel_path):
    return (
        rel_path.lower().endswith(".html")
        and (
            rel_path.startswith("mindmap/")
            or rel_path.startswith("prestudy/")
            or rel_path.startswith("آزمون/")
            or rel_path.startswith(APP_DIR_NAME + "/")
        )
    )


# ---------------------------------------------------------------------------
# هندلر HTTP
# ---------------------------------------------------------------------------
class Handler(http.server.SimpleHTTPRequestHandler):
    server_version = "ResidentPlanner/2.0"

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):
        # لاگ‌های تکراری ذخیره‌سازی و درخواست‌های آگاهانه ۴۰۴ را ساکت کن
        if "/__storage/" in self.path or "/__ping" in self.path or "/tables/" in self.path:
            return
        super().log_message(fmt, *args)

    def decoded_path(self):
        return urllib.parse.unquote(urllib.parse.urlsplit(self.path).path)

    # ------------------------------------------------------------------ GET
    def do_GET(self):
        path = self.decoded_path()
        if path == "/__ping":
            self.send_json({"ok": True, "app": app_url()})
            return
        super().do_GET()

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def send_head(self):
        """Apply the same file policy and HTML transformation for GET and HEAD."""
        path = Path(self.translate_path(self.path))
        root = Path(ROOT).resolve()
        private = (root / "data", root / ".git", Path(DATA_DIR).resolve())

        def blocked(candidate):
            resolved = candidate.resolve()
            return (resolved != root and root not in resolved.parents) or any(
                folder == resolved or folder in resolved.parents for folder in private
            )

        try:
            if blocked(path):
                return self.send_error(403, "Private folder is not served")
            if path.is_dir() and self.decoded_path().endswith("/"):
                for name in ("index.html", "index.htm"):
                    candidate = path / name
                    if candidate.is_file():
                        if blocked(candidate):
                            return self.send_error(403, "Private file is not served")
                        path = candidate
                        break
            if path.is_file() and path.suffix.lower() == ".html":
                rel = path.relative_to(ROOT).as_posix()
                if is_injectable(rel):
                    return self.serve_injected(path, rel)
        except (OSError, ValueError, RuntimeError):
            return self.send_error(404, "File not found")
        return super().send_head()

    def serve_injected(self, fs_path, rel):
        try:
            text = fs_path.read_bytes().decode("utf-8-sig")
        except UnicodeDecodeError:
            return super().send_head()

        with LOCK:
            bucket = load_bucket(rel)
        snippet = build_bridge_snippet(rel, bucket)
        data = inject_into_html(text, snippet).encode("utf-8")

        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        return io.BytesIO(data)

    # ----------------------------------------------------------------- POST
    def do_POST(self):
        if not self.same_origin_request():
            self.send_json({"ok": False, "error": "forbidden origin"}, 403)
            return
        path = self.decoded_path()
        if path == "/__storage/save":
            return self.handle_storage_save()
        if path == "/__storage/clear":
            return self.handle_storage_clear()
        self.send_error(404, "Not found")

    def same_origin_request(self):
        """جلوگیری از ارسال داده به سرور از طرف سایت‌های دیگر."""
        origin = self.headers.get("Origin")
        if not origin:
            return True  # درخواست‌های غیرمرورگری (مثل اسکریپت خودمان)
        host = self.headers.get("Host") or ""
        return origin == "http://" + host

    def read_json_body(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except (TypeError, ValueError):
            length = 0
        if length <= 0 or length > MAX_BODY:
            self.send_json({"ok": False, "error": "invalid body size"}, 400)
            return None
        raw = self.rfile.read(length)
        try:
            obj = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            self.send_json({"ok": False, "error": "invalid json"}, 400)
            return None
        if not isinstance(obj, dict):
            self.send_json({"ok": False, "error": "invalid json object"}, 400)
            return None
        return obj

    @staticmethod
    def planner_revision_allowed(bucket, body):
        current = bucket["revision"] if bucket else ""
        proposed = body.get("revision")
        if not isinstance(proposed, str) or not re.fullmatch(r"[0-9-]{1,60}:[0-9]{1,15}", proposed):
            return False
        if current == body.get("base"):
            return True
        # The response may have been lost. Only a higher sequence number from
        # this same tab can replace a write whose receipt was missed.
        old_writer, _, old_number = current.partition(":")
        writer, number = proposed.split(":")
        return writer == old_writer and old_number.isdigit() and int(number) > int(old_number)

    def handle_storage_save(self):
        body = self.read_json_body()
        if body is None:
            return
        page = safe_rel_path(body.get("page"))
        if not page:
            return self.send_json({"ok": False, "error": "invalid page"}, 400)

        changes = body.get("changes")
        if not isinstance(changes, list):
            return self.send_json({"ok": False, "error": "invalid changes"}, 400)

        saved = 0
        with LOCK:
            bucket = load_bucket(page)
            if page == PLANNER_PAGE:
                if (bucket is None and os.path.exists(bucket_path(page))) or not self.planner_revision_allowed(bucket, body):
                    return self.send_json({"ok": False, "error": "planner snapshot changed or unreadable"}, 409)
            values = dict(bucket["values"]) if bucket else {}
            for ch in changes[:20000]:
                if not isinstance(ch, dict):
                    continue
                key = ch.get("key")
                if not isinstance(key, str) or not key:
                    continue
                value = ch.get("value")
                if value is None:
                    if key in values:
                        del values[key]
                        saved += 1
                elif isinstance(value, str):
                    values[key] = value
                    saved += 1
            if saved or page == PLANNER_PAGE:
                save_bucket(page, values, body["revision"] if page == PLANNER_PAGE else "")

        self.send_json({"ok": True, "page": page, "saved": saved})

    def handle_storage_clear(self):
        body = self.read_json_body()
        if body is None:
            return
        page = safe_rel_path(body.get("page"))
        if not page:
            return self.send_json({"ok": False, "error": "invalid page"}, 400)
        if page == PLANNER_PAGE:
            return self.send_json({"ok": False, "error": "use a versioned save"}, 409)
        with LOCK:
            save_bucket(page, {})
        self.send_json({"ok": True, "page": page})

    def send_json(self, obj, status=200):
        data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)


# ---------------------------------------------------------------------------
# اجرا
# ---------------------------------------------------------------------------
def app_url():
    return f"http://{HOST}:{PORT}/{urllib.parse.quote(APP_DIR_NAME)}/"


def open_browser_later(url):
    time.sleep(1.0)
    try:
        webbrowser.open(url)
    except Exception as exc:  # noqa: BLE001
        print(f"Could not open the browser automatically: {exc}")
        print(f"Open this URL manually: {url}")


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:  # noqa: BLE001
        pass

    try:
        ensure_dirs()
        prune_backups()
    except OSError as exc:
        print("Cannot create the data folder:")
        print(f"  {DATA_DIR}")
        print(f"Reason: {exc}")
        try:
            input("Press Enter to exit...")
        except EOFError:
            pass
        return 1

    try:
        httpd = http.server.ThreadingHTTPServer((HOST, PORT), Handler)
    except OSError as exc:
        print("=" * 66)
        print(f"Cannot start the server on {HOST}:{PORT}")
        print(f"Reason: {exc}")
        print("Another program (or a previous server window) is probably using this port.")
        print("Close the other server window and try again.")
        print("=" * 66)
        try:
            input("Press Enter to exit...")
        except EOFError:
            pass
        return 1

    url = app_url()
    print("=" * 66)
    print("Resident Planner - local server with disk persistence")
    print(f"Root folder : {ROOT}")
    print(f"Data folder : {DATA_DIR}")
    print(f"App URL     : {url}")
    print("Persistence : planner + mindmaps + exams are mirrored to disk")
    print("Stop        : press Ctrl+C in this window")
    print("=" * 66)

    if "--no-browser" not in sys.argv:
        threading.Thread(target=open_browser_later, args=(url,), daemon=True).start()

    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping server...")
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
