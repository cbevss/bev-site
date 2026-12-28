"""Browser check of the Analytics tab on /admin-keys: the graph draws from the times the site hands over, every time filter
counts the right sales, empty stretches show as gaps, and a bar can be read by pointer and by keyboard.

    python3 tools/check_sales_graph.py [folder for screenshots]     (needs: pip install playwright, and Chrome or playwright's chromium)"""
import functools, http.server, json, os, sys, threading, time

SITE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "site")
SHOTS = sys.argv[1] if len(sys.argv) > 1 else None
from playwright.sync_api import sync_playwright              # noqa: E402

ok = fail = 0


def check(name, cond, extra=""):
    global ok, fail
    ok, fail = (ok + 1, fail) if cond else (ok, fail + 1)
    if not cond:
        print("FAIL", name, str(extra)[:300])


NOW = int(time.time())
DAY = 86400
# 3 in the last hour or so, 5 more this week, 10 more this month, 6 more in the last 90 days, 4 more this year, 2 older.
AGES = ([600, 1200, 2400] + [DAY * 2 + 3600 * n for n in range(5)] + [DAY * (10 + n) for n in range(10)] + [DAY * (40 + 7 * n) for n in range(6)]
        + [DAY * (120 + 40 * n) for n in range(4)] + [DAY * 500, DAY * 520])
state = {"sales": sorted(NOW - a for a in AGES), "status": 200, "asked": 0}
OVERVIEW = {"can": {"see": True, "grant": True, "manage": True, "owner": True}, "name": "Breach Plus", "ready": True, "orders": [], "licenses": [], "managers": [],
            "owners": [], "shop": {}, "paypal": {"ready": False, "live": False, "webhook": ""}, "channels": [], "log": []}


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def send_json(self, data, status=200):
        body = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/api/admin/keys/sales":
            state["asked"] += 1
            return self.send_json({"sales": state["sales"], "now": NOW} if state["status"] == 200 else {"error": "database_error"}, state["status"])
        if path == "/api/admin/keys":
            return self.send_json(OVERVIEW)
        if path.startswith("/api/"):
            return self.send_json({"admin": True} if path == "/api/me" else {})
        if path == "/admin-keys":
            self.path = "/admin-keys.html"
        return super().do_GET()


server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=SITE))
threading.Thread(target=server.serve_forever, daemon=True).start()
URL = f"http://127.0.0.1:{server.server_port}/admin-keys"

with sync_playwright() as p:
    try:
        browser = p.chromium.launch()
    except Exception:  # noqa: BLE001  (no bundled chromium: use the Chrome that's installed)
        browser = p.chromium.launch(channel="chrome")
    for width, name in ((1280, "desktop"), (390, "phone")):
        page = browser.new_page(viewport={"width": width, "height": 900})
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        state["status"], state["asked"] = 200, 0
        page.goto(URL)
        page.wait_for_selector("#lkbox:not([hidden])")
        check(f"{name}: sales aren't asked for until the tab is opened", state["asked"] == 0)
        page.click('#lktabs button[data-t="stats"]')
        page.wait_for_selector("#lkchart svg")
        tiles = lambda: page.eval_on_selector_all("#lkstattiles .val", "els => els.map(e => e.textContent)")
        bars = lambda: page.eval_on_selector_all("#lkchart path.bar", "els => els.map(e => e.getAttribute('d') ? 1 : 0)")
        check(f"{name}: it opens on 30 days", page.get_attribute('#lkranges button[data-r="30d"]', "aria-pressed") == "true" and len(bars()) == 30)
        check(f"{name}: 30 days counts 18 sales", tiles()[0] == "18", tiles())
        check(f"{name}: all time is always shown", tiles()[3] == "30", tiles())
        check(f"{name}: days with no sales are gaps, not missing", 0 in bars() and sum(bars()) < 30)
        if SHOTS:
            page.screenshot(path=os.path.join(SHOTS, f"sales-{name}-30d.png"), full_page=True)
        for key, count, n in (("24h", 3, 24), ("7d", 8, 7), ("90d", 24, 90), ("1y", 28, 12)):
            page.click(f'#lkranges button[data-r="{key}"]')
            got = (tiles()[0], len(bars()))
            # a sale right on the edge of a range can fall either side as the clock ticks: the oldest of each is well inside
            check(f"{name}: {key} counts {count} sales in {n} bars", got == (str(count), n), got)
        page.click('#lkranges button[data-r="all"]')
        check(f"{name}: all time counts everything, by month", tiles()[0] == "30" and 17 <= len(bars()) <= 19 and "per month" in page.text_content("#lkstattitle"), (tiles(), len(bars())))
        if SHOTS:
            page.screenshot(path=os.path.join(SHOTS, f"sales-{name}-all.png"), full_page=True)
        total = page.evaluate("() => { var c = 0; document.querySelectorAll('#lkchart path.bar').forEach(function (b) { if (b.getAttribute('d')) c++; }); return c; }")
        check(f"{name}: the bars drawn fit inside the graph", total > 0 and page.evaluate("() => { var s = document.querySelector('#lkchart svg').getBoundingClientRect(), b = document.querySelector('#lkchart').getBoundingClientRect(); return s.width <= b.width + 1; }"))
        check(f"{name}: the page doesn't scroll sideways", page.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth + 1"))
        # reading a bar
        page.click('#lkranges button[data-r="7d"]')
        box = page.locator("#lkchart").bounding_box()
        page.mouse.move(box["x"] + box["width"] - 12, box["y"] + box["height"] / 2)
        check(f"{name}: pointing at today shows its number", page.is_visible("#lktip") and "3 completed sales" in page.text_content("#lktip"), page.text_content("#lktip"))
        if SHOTS:
            page.screenshot(path=os.path.join(SHOTS, f"sales-{name}-7d-tip.png"), full_page=True)
        page.mouse.move(2, 2)
        check(f"{name}: moving away hides it", not page.is_visible("#lktip"))
        page.focus("#lkchart")
        page.keyboard.press("ArrowLeft")
        check(f"{name}: arrow keys read each bar aloud", "0 sales" in page.text_content("#lkstatsay") or "sale" in page.text_content("#lkstatsay"), page.text_content("#lkstatsay"))
        page.keyboard.press("Home")
        check(f"{name}: Home goes to the oldest bar", page.eval_on_selector_all("#lkchart path.bar", "els => els.findIndex(e => e.classList.contains('on'))") == 0)
        # leaving and coming back doesn't ask again within a minute, and other tabs still work
        asked = state["asked"]
        page.click('#lktabs button[data-t="keys"]')
        check(f"{name}: the graph is hidden on other tabs", not page.is_visible("#lkstats") and page.is_visible("#lkfind"))
        page.click('#lktabs button[data-t="stats"]')
        check(f"{name}: coming straight back uses what it has", state["asked"] == asked and page.is_visible("#lkchart svg"))
        check(f"{name}: nothing went wrong in the page", not errors, errors)
        page.close()

    # no sales at all, and a site that can't answer
    page = browser.new_page(viewport={"width": 1000, "height": 800})
    keep, state["sales"] = state["sales"], []
    page.goto(URL); page.wait_for_selector("#lkbox:not([hidden])"); page.click('#lktabs button[data-t="stats"]'); page.wait_for_selector("#lkchart svg")
    check("no sales yet: it says so instead of an empty box", "No completed sales yet" in page.text_content("#lkchart") and page.eval_on_selector_all("#lkstattiles .val", "els => els[0].textContent") == "0")
    page.click('#lkranges button[data-r="all"]')
    check("no sales yet: all time still draws", page.is_visible("#lkchart svg"))
    if SHOTS:
        page.screenshot(path=os.path.join(SHOTS, "sales-empty.png"), full_page=True)
    state["sales"], state["status"] = keep, 503
    page.goto(URL); page.wait_for_selector("#lkbox:not([hidden])"); page.click('#lktabs button[data-t="stats"]')
    page.wait_for_function("() => /couldn't be loaded/.test(document.getElementById('lkstatserr').textContent)")
    check("the site can't answer: it says so, and draws no graph", not page.is_visible("#lkstatsbody"))
    browser.close()

server.shutdown()
print(f"{ok} passed, {fail} failed")
sys.exit(1 if fail else 0)
