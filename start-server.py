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

HOST = "127.0.0.1"
PORT = 8080
APP_DIR_NAME = "برنامه"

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
    if not isinstance(values, dict):
        return None
    clean = {}
    for k, v in values.items():
        if isinstance(k, str) and isinstance(v, str):
            clean[k] = v
    return {"page": rel_path, "values": clean}


def save_bucket(rel_path, values):
    path = bucket_path(rel_path)
    backup_once(path)
    atomic_write_json(
        path,
        {
            "page": rel_path,
            "updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "values": values,
        },
    )


def safe_rel_path(page):
    """فقط مسیرهای HTML داخل mindmap / آزمون / برنامه را می‌پذیرد."""
    if not isinstance(page, str) or not page:
        return None
    page = page.replace("\\", "/").lstrip("/")
    norm = os.path.normpath(page).replace("\\", "/")
    if norm in ("", ".", "..") or norm.startswith("../") or os.path.isabs(norm):
        return None
    if not norm.lower().endswith(".html"):
        return None
    allowed = (
        norm.startswith("mindmap/")
        or norm.startswith("آزمون/")
        or norm.startswith(APP_DIR_NAME + "/")
    )
    if not allowed:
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

  var P = Storage.prototype;
  var nGet = P.getItem, nSet = P.setItem, nDel = P.removeItem, nClear = P.clear;
  var mem = Object.create(null);
  var pending = Object.create(null);
  var captured = Object.create(null);
  var inflight = null;
  var timer = null;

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
    pending[key] = value;
    /* مقادیر بزرگ (مثل تصاویر مایندمپ) فوراً فرستاده می‌شوند */
    if (typeof value === 'string' && value.length > 200000) {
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

    var text = JSON.stringify({ page: CFG.page, changes: changes });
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

    fetch('/__storage/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: text
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      inflight = null;
      schedule();
    }).catch(function () {
      if (inflight) mergeBack(changes);
      inflight = null;
      if (timer) { clearTimeout(timer); timer = null; }
      timer = setTimeout(function () { timer = null; flush(false); }, 2000);
    });
  }

  /* ۲) خواندن/نوشتن localStorage با آینه‌سازی روی دیسک */
  P.getItem = function (key) {
    if (this !== LS) return nGet.call(this, key);
    key = safeString(key);
    if (has(mem, key)) return mem[key];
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
        "<script>window.__DISK_STORAGE_ACTIVE__=true;"
        "window.__SERVER_STORAGE__=JSON.parse(" + literal + ");</script>\n"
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
        if path == "/data" or path.lower().startswith("/data/"):
            self.send_error(403, "Data folder is not served")
            return
        self.serve_path()

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def serve_path(self):
        fs_path = self.translate_path(self.path)
        url_path = self.decoded_path()

        if os.path.isdir(fs_path):
            if not url_path.endswith("/"):
                return super().do_GET()
            index = os.path.join(fs_path, "index.html")
            if os.path.isfile(index):
                rel = os.path.relpath(index, ROOT).replace(os.sep, "/")
                if is_injectable(rel):
                    return self.serve_injected(index, rel)
                return super().do_GET()
            return super().do_GET()

        if not os.path.isfile(fs_path):
            return self.send_error(404, "File not found")

        if fs_path.lower().endswith(".html"):
            rel = os.path.relpath(fs_path, ROOT).replace(os.sep, "/")
            if is_injectable(rel):
                return self.serve_injected(fs_path, rel)

        return super().do_GET()

    def serve_injected(self, fs_path, rel):
        try:
            with open(fs_path, "rb") as fh:
                raw = fh.read()
            text = raw.decode("utf-8-sig")
        except (OSError, UnicodeDecodeError):
            return self.serve_raw(fs_path)

        with LOCK:
            bucket = load_bucket(rel)
        snippet = build_bridge_snippet(rel, bucket)
        text = inject_into_html(text, snippet)
        data = text.encode("utf-8")

        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def serve_raw(self, fs_path):
        try:
            with open(fs_path, "rb") as fh:
                data = fh.read()
        except OSError:
            return self.send_error(404, "File not found")
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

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
            if saved:
                save_bucket(page, values)

        self.send_json({"ok": True, "page": page, "saved": saved})

    def handle_storage_clear(self):
        body = self.read_json_body()
        if body is None:
            return
        page = safe_rel_path(body.get("page"))
        if not page:
            return self.send_json({"ok": False, "error": "invalid page"}, 400)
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
