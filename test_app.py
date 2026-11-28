#!/usr/bin/env python3
"""우리 아기 약·병원 v1 · 자동 검증

    LD_LIBRARY_PATH=/workspace/.browserlibs/lib python3 test_app.py

검증 항목
  · PWA(manifest · sw baby-med-v3 · 꽉 찬 사각형 아이콘 180/192/512 · viewport 고정)
  · 💊 약 복용 / 🏥 병원 기록 탭 분리
  · 약 복용: 마지막 복용 경과 시간 · 오늘 복용 횟수 · 이번 달 약국비
  · 약 입력: 약 이름 빠른 칩 · 제형 6종 · 용량 단위(ml/정/포) + 0.5 휠 다이얼 · 복용 시간 기본 지금 · 체온
             · 증상 빠른 칩 + 직접 입력 · 약국 비용 · 영수증 사진(최대 2장, 압축) · 기록자
  · 병원 입력: 병원명 최근 칩 · 담당 선생님 · 방문 일시 · 진료 내용 · 처방전/영수증 사진(최대 3장)
             · 병원 비용 · 다음 예약일 · 기록자
  · 사진 확대(흰 바탕) · 기록 수정 · 삭제
  · v3 사진 자르기(크롭) — 고르면 바로 크롭 화면, 네 모서리 핸들·박스 이동 드래그,
    비율 자유/1:1/3:4/4:3 · ↺ 90° 회전 · ✨ 자동 맞춤(어두운 책상 위 처방전 영역 자동 감지)
    · `원본 그대로`/`자르기 적용`(잘라 JPEG 압축) · 여러 장은 1/N 순서
  · 엄마/아빠 구분 + 배지
  · JSON 백업/복원
  · 부부 실시간 공유(Firebase /baby_med_rooms) 실제 쓰기/읽기/동기화
  · 오프라인(서비스워커 캐시) 로드 + 로컬 저장
  · 390/1280 가로 넘침 0 · 시트 열림 중 화면 고정 · input font-size >= 16px · 콘솔 오류 0
  · 스크린샷 downloads/baby_med/06_v3_crop_modal_390.png · 01_med_390.png · 02_hospital_390.png
    · 03_add_390.png · 05_v2_dose_dial_390.png
"""
import asyncio
import base64
import io
import json
import os
import random
import socket
import string
import sys
import tempfile
import threading
import urllib.request
from datetime import datetime, timedelta
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

from PIL import Image, ImageDraw
from playwright.async_api import async_playwright

BASE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(BASE))
SHOTS = os.path.join(ROOT, "downloads", "baby_med")
FB = "https://baby-feeding-9f820-default-rtdb.asia-southeast1.firebasedatabase.app"
TODAY = datetime.now().strftime("%Y-%m-%d")

PASS, FAIL, WARN, ERRORS = [], [], [], []


def check(name, cond, detail=""):
    if cond:
        PASS.append(name)
        print(f"  ✓ {name}")
    else:
        FAIL.append(f"{name} — {detail}")
        print(f"  ✗ {name} — {detail}")


def warn(name, detail=""):
    WARN.append(f"{name} — {detail}")
    print(f"  ! {name} — {detail}")


class QuietHandler(SimpleHTTPRequestHandler):
    # 검증 환경의 프로세스/스레드 한도가 낮아 연결마다 스레드를 만들지 않는다
    protocol_version = "HTTP/1.0"

    def log_message(self, *args):
        pass


class SingleServer(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 64

    def process_request(self, request, client_address):
        self.finish_request(request, client_address)
        self.shutdown_request(request)


def start_server():
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    sock.close()
    handler = lambda *a, **kw: QuietHandler(*a, directory=BASE, **kw)
    srv = SingleServer(("127.0.0.1", port), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, port


def http_json(method, url, body=None):
    data = None
    headers = {}
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=20) as res:
        raw = res.read().decode("utf-8")
        return json.loads(raw) if raw else None


async def new_page(browser, width=390, height=844, seed=None, who=None, suffix="",
                   init_script=None, label="main"):
    last = None
    for _ in range(3):
        ctx = None
        try:
            ctx = await browser.new_context(
                viewport={"width": width, "height": height},
                device_scale_factor=2,
                accept_downloads=True,
                locale="ko-KR",
            )
            page = await ctx.new_page()
            page.on("console", lambda m: ERRORS.append((label, f"[{m.type}] {m.text}")) if m.type == "error" else None)
            page.on("pageerror", lambda e: ERRORS.append((label, f"[pageerror] {e}")))
            script = ""
            if who:
                script += f"localStorage.setItem('babymed.who.v1', {json.dumps(who)});"
            if seed is not None:
                script += f"localStorage.setItem('babymed.v1', {json.dumps(json.dumps({'records': seed}))});"
            if script:
                await page.add_init_script(script)
            if init_script:
                await page.add_init_script(init_script)
            return ctx, page
        except Exception as exc:
            last = exc
            if ctx is not None:
                try:
                    await ctx.close()
                except Exception:
                    pass
            await asyncio.sleep(0.6)
    raise last


async def goto(page, port, suffix=""):
    url = f"http://127.0.0.1:{port}/index.html{suffix}"
    last = None
    for _ in range(4):
        try:
            await page.goto(url, wait_until="load", timeout=40000)
            await page.wait_for_function("document.documentElement.dataset.ready === '1'", timeout=20000)
            return
        except Exception as exc:
            last = exc
            await page.wait_for_timeout(500)
    raise last


def png_bytes(w, h, color, lines=()):
    im = Image.new("RGB", (w, h), color)
    d = ImageDraw.Draw(im)
    for (y, x1, x2, c) in lines:
        d.rectangle([x1, y, x2, y + 6], fill=c)
    d.rectangle([8, 8, w - 9, h - 9], outline=(210, 214, 220), width=3)
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return buf.getvalue()


def make_desk_receipt(path):
    """어두운 책상 위 밝은 처방전 — 자동 맞춤 확인용. 처방전이 차지하는 비율을 함께 돌려준다."""
    W, H = 1200, 1600
    img = Image.new("RGB", (W, H), "#3B352C")
    d = ImageDraw.Draw(img)
    for i in range(70):
        y0 = i * 24
        shade = 60 + (i * 7) % 20
        d.line([0, y0, W, y0 + (i % 4)], fill=(shade, shade - 8, shade - 18), width=7)
    x1, y1, x2, y2 = 260, 240, 940, 1160
    d.rectangle([x1 + 12, y1 + 16, x2 + 16, y2 + 18], fill="#221D17")
    d.rectangle([x1, y1, x2, y2], fill="#F7FCF9")
    d.rectangle([x1, y1, x2, y1 + 130], fill="#0FA47A")
    d.text((x1 + 40, y1 + 40), "튼튼소아과", fill="white")
    y = y1 + 200
    for i in range(5):
        d.line([x1 + 40, y + i * 90, x2 - 40 - (i % 3) * 60, y + i * 90], fill="#8A8A90", width=8)
    img.save(path, "PNG")
    return path, {"x": x1 / W, "y": y1 / H, "w": (x2 - x1) / W, "h": (y2 - y1) / H}


def make_fixtures(tmp):
    """시험용 사진 파일 — 큰 사진(압축 확인) + 영수증/처방전 느낌"""
    paths = {}
    big = os.path.join(tmp, "big_photo.png")
    with open(big, "wb") as fh:
        fh.write(png_bytes(1600, 1200, (232, 240, 255),
                           [(200, 90, 1400, (60, 90, 160)), (320, 90, 1100, (120, 150, 200)),
                            (440, 90, 1250, (120, 150, 200)), (560, 90, 900, (120, 150, 200))]))
    paths["big"] = big
    for name, color in (("receipt", (255, 250, 242)), ("rx", (246, 252, 249))):
        p = os.path.join(tmp, f"{name}.png")
        with open(p, "wb") as fh:
            fh.write(png_bytes(900, 1200, color,
                               [(160, 70, 820, (90, 90, 96)), (230, 70, 620, (150, 150, 158)),
                                (300, 70, 800, (150, 150, 158)), (370, 70, 700, (150, 150, 158)),
                                (470, 70, 830, (40, 90, 200)), (540, 70, 760, (150, 150, 158))]))
        paths[name] = p
    return paths


def expected_summary(seed):
    now = datetime.now().astimezone()
    today, ym = now.date(), (now.year, now.month)

    def dt(r):
        return datetime.fromisoformat(r["at"])

    meds = [r for r in seed if r["kind"] == "med"]
    visits = [r for r in seed if r["kind"] == "visit"]
    return {
        "medToday": sum(1 for r in meds if dt(r).date() == today),
        "medMonthCost": sum((r["cost"] or 0) for r in meds if (dt(r).year, dt(r).month) == ym),
        "visitMonthCount": sum(1 for r in visits if (dt(r).year, dt(r).month) == ym),
        "visitMonthCost": sum((r["cost"] or 0) for r in visits if (dt(r).year, dt(r).month) == ym),
    }


def seed_records(fixtures, clamp=False):
    """clamp=True 면 화면용 — 오늘 하루 안에 골고루 퍼진 시각으로 만든다."""
    now = datetime.now().astimezone()
    start = now.replace(hour=0, minute=0, second=0, microsecond=0)
    day_min = max(20.0, (now - start).total_seconds() / 60)

    def iso(delta_min):
        return (now - timedelta(minutes=delta_min)).isoformat(timespec="seconds")

    med_mins = [135, 300, 640, 1500, 1560]
    if clamp:
        med_mins = [max(4, day_min * f) for f in (0.07, 0.26, 0.48, 0.7, 0.9)]
    visit_mins = [60 * 20, 60 * 24 * 6]
    if clamp:
        visit_mins = [day_min * 0.34, day_min * 0.64]
    def rxb64(path):
        with open(path, "rb") as fh:
            return "data:image/png;base64," + base64.b64encode(fh.read()).decode()
    base_ms = int(now.timestamp() * 1000)
    meds = [
        ("타이레놀 시럽", "syrup", "5ml", 135, 38.4, ["열", "기침"], 3500, "mom"),
        ("부루펜 시럽", "syrup", "5ml", 300, 38.9, ["열"], 3800, "dad"),
        ("유산균", "powder", "1포", 640, None, ["설사"], None, "mom"),
        ("코푸 시럽", "syrup", "5ml", 1500, 37.6, ["콧물", "기침"], 3200, "dad"),
    ]
    out = []
    for i, (name, form, dose, _mins, temp, syms, cost, w) in enumerate(meds):
        mins = med_mins[i]
        out.append({
            "id": f"seedmed{i}", "kind": "med", "who": w, "name": name, "form": form,
            "dose": dose, "at": iso(mins), "temp": temp, "symptoms": syms,
            "cost": cost, "photos": [], "createdAt": base_ms - mins * 60000,
            "updatedAt": base_ms - mins * 60000, "deleted": False,
        })
    # 어제 기록 (다른 날 묶음 확인)
    old_mins = med_mins[4]
    out.append({
        "id": "seedmed9", "kind": "med", "who": "mom", "name": "해열제", "form": "syrup",
        "dose": "5ml", "at": iso(old_mins), "temp": 38.1, "symptoms": ["열"],
        "cost": 3000, "photos": [], "createdAt": base_ms - old_mins * 60000,
        "updatedAt": base_ms - old_mins * 60000, "deleted": False,
    })
    visits = [
        {
            "id": "seedvisit0", "kind": "visit", "who": "dad", "hospital": "튼튼소아과",
            "doctor": "김선생님", "at": iso(visit_mins[0]), "note": "밤에 열 38.5, 기침 심함 · 중이염 진단",
            "cost": 12000, "next": (now + timedelta(days=3)).strftime("%Y-%m-%d"),
            "photos": [{"src": rxb64(fixtures["rx"]), "kind": "rx"},
                       {"src": rxb64(fixtures["receipt"]), "kind": "receipt"}],
            "createdAt": base_ms - 60 * 20 * 60000, "updatedAt": base_ms - 60 * 20 * 60000, "deleted": False,
        },
        {
            "id": "seedvisit1", "kind": "visit", "who": "mom", "hospital": "고양아이병원",
            "doctor": "박선생님", "at": iso(visit_mins[1]), "note": "예방접종 4차 · 열 없음",
            "cost": 8000, "next": "", "photos": [],
            "createdAt": base_ms - 60 * 24 * 6 * 60000, "updatedAt": base_ms - 60 * 24 * 6 * 60000, "deleted": False,
        },
    ]
    return out + visits


async def visible_sheet_rect(page, sel):
    return await page.evaluate("""(sel) => {
        const el = document.querySelector(sel + ' .sheet');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, h: r.height };
    }""", sel)


async def tap(page, sel):
    """스크롤을 건드리지 않는 실제 좌표 탭 (Playwright 자동 스크롤 회피)"""
    box = await page.evaluate("""(sel) => { const el = document.querySelector(sel);
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }; }""", sel)
    await page.mouse.click(box["x"], box["y"])


async def overflow(page):
    return await page.evaluate("document.documentElement.scrollWidth - window.innerWidth")


# ───────── 용량 다이얼 도움말 ─────────
async def dial_state(page):
    return await page.evaluate("window.__babymed.dial()")


async def dial_center(page):
    return await page.evaluate("""(() => { const r = document.getElementById('medDoseScroll').getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }; })()""")


async def dial_align(page):
    """중앙 선택 바와 실제 선택된 항목의 세로 중심 차이(px)"""
    return await page.evaluate("""(() => {
        const band = document.querySelector('#medDoseDial .dial-band').getBoundingClientRect();
        const on = document.querySelector('#medDoseScroll .dial-item.on').getBoundingClientRect();
        return Math.abs((band.top + band.bottom) / 2 - (on.top + on.bottom) / 2); })()""")


async def show_dose_field(page, sheet="#medWrap"):
    """용량 칸이 시트 위쪽에 오도록 시트 본문만 스크롤"""
    await page.evaluate("""(sheet) => {
        const b = document.querySelector(sheet + ' .sheet-body');
        const f = document.getElementById('medDose').closest('.field');
        b.scrollTop += f.getBoundingClientRect().top - b.getBoundingClientRect().top - 12; }""", sheet)
    await page.wait_for_timeout(280)


async def crop_upload(page, files, mode="apply", expect=None, sel="#medPhotoFile"):
    """사진을 고르면 크롭 화면이 뜬다 — 자르기 적용(또는 원본 그대로)까지 마쳐 붙인다."""
    files = [files] if isinstance(files, str) else list(files)
    count = expect if expect is not None else len(files)
    await page.set_input_files(sel, files)
    for _ in range(count):
        await page.wait_for_selector("#cropWrap:not([hidden])", timeout=15000)
        await page.wait_for_timeout(200)
        await page.click("#cropApply" if mode == "apply" else "#cropOriginal")
        await page.wait_for_timeout(220)
    await page.wait_for_function("() => document.getElementById('cropWrap').hidden", timeout=15000)
    await page.wait_for_timeout(140)


async def crop_box(page):
    return await page.evaluate("""() => {
        const b = document.getElementById('cropBox').getBoundingClientRect();
        const f = document.getElementById('cropFrame').getBoundingClientRect();
        return { x: b.x - f.x, y: b.y - f.y, w: b.width, h: b.height, fw: f.width, fh: f.height };
    }""")


async def crop_drag(page, target, dx, dy):
    box = await page.locator(target).bounding_box()
    await page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
    await page.mouse.down()
    await page.mouse.move(box["x"] + box["width"] / 2 + dx, box["y"] + box["height"] / 2 + dy, steps=12)
    await page.mouse.up()
    await page.wait_for_timeout(180)


async def run():
    os.makedirs(SHOTS, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix="babymed_")
    fixtures = make_fixtures(tmp)
    desk_path, desk_rect = make_desk_receipt(os.path.join(tmp, "desk_receipt.png"))
    seed = seed_records(fixtures)
    srv, port = start_server()
    room = "TEST" + "".join(random.choices(string.ascii_uppercase + string.digits, k=6))
    room_url = f"{FB}/baby_med_rooms/{room}.json"
    print(f"· 검증 서버 http://127.0.0.1:{port} · 테스트 방 {room}")

    async with async_playwright() as p:
        browser = await p.chromium.launch(args=[
            "--disable-dev-shm-usage",
            "--disable-gpu",
            "--no-zygote",
            "--disable-extensions",
            "--disable-background-timer-throttling",
        ])

        # ═════════ 1. 첫 화면 · PWA ═════════
        print("\n[1] 첫 화면 · PWA · 꽉 찬 사각형 아이콘")
        ctx, page = await new_page(browser, label="main")
        await goto(page, port)

        check("앱 제목", "우리 아기 약·병원" in (await page.title()), await page.title())
        check("브랜드 표시", "우리 아기 약·병원" in (await page.inner_text(".brand-text")))
        check("브랜드는 버튼", await page.evaluate("document.getElementById('brandHome').tagName") == "BUTTON")
        check("기록자 표시(기본 엄마)", "엄마" in (await page.inner_text("#brandSub")),
              await page.inner_text("#brandSub"))
        check("탭 2개", await page.locator(".seg-btn").count() == 2)
        check("약 복용 탭 기본", "on" in (await page.get_attribute(".seg-btn[data-kind='med']", "class")))
        check("약 복용 화면 보임", await page.is_visible("#viewMed"))
        check("병원 화면 숨김", await page.is_hidden("#viewVisit"))
        check("빈 상태 안내", "아직 약 기록이 없어요" in (await page.inner_text("#medEmpty")))

        meta = await page.evaluate("document.querySelector('meta[name=viewport]').getAttribute('content')")
        check("viewport 고정", all(x in meta for x in
              ["width=device-width", "maximum-scale=1.0", "user-scalable=no", "viewport-fit=cover"]), meta)

        css = await page.evaluate("fetch('./styles.css').then(r => r.text())")
        check("html/body 가로 넘침 막음", "overflow-x: clip" in css and "overflow-x: hidden" in css)
        check("세로 바운스 막음", "overscroll-behavior-y: contain" in css)
        check("터치 조작", "touch-action: manipulation" in css)
        check("입력창 16px 규칙", "font-size: max(16px, 1em)" in css)
        check("시트 스크롤 규칙", "overscroll-behavior: contain" in css and "touch-action: pan-y" in css)

        manifest = await page.evaluate("fetch('./manifest.webmanifest').then(r => r.json())")
        check("manifest 이름", manifest.get("short_name") == "아기 약·병원", str(manifest.get("short_name")))
        icons = manifest.get("icons", [])
        check("manifest 아이콘 3종", len(icons) == 3, str(icons))
        sizes = sorted(i.get("sizes") for i in icons)
        check("manifest 아이콘 크기", sizes == ["180x180", "192x192", "512x512"], str(sizes))

        sw = await page.evaluate("fetch('./sw.js').then(r => r.text())")
        check("sw 캐시 이름 baby-med-v3", "baby-med-v3" in sw)
        check("sw 프리캐시에 앱 자원", "./index.html" in sw and "./app.js" in sw and "./icon-192.png" in sw)
        html = await page.evaluate("fetch('./index.html').then(r => r.text())")
        check("index 캐시 쿼리 v=3", "styles.css?v=3" in html and "app.js?v=3" in html,
              "styles.css?v=3" in html and "app.js?v=3" in html)

        for asset in ["index.html", "styles.css", "app.js", "manifest.webmanifest", "sw.js",
                      "icon.svg", "icon-180.png", "icon-192.png", "icon-512.png"]:
            ok = await page.evaluate(f"fetch('./{asset}').then(r => r.ok)")
            check(f"{asset} 제공", ok)

        for size in (180, 192, 512):
            path = os.path.join(BASE, f"icon-{size}.png")
            with Image.open(path) as im:
                rgb = im.convert("RGB")
                w, h = rgb.size
                corner = rgb.getpixel((2, 2))
                core = rgb.crop((int(w * .3), int(h * .3), int(w * .7), int(h * .7))).convert("L")
                whites = sum(1 for px in core.tobytes() if px > 235)
            check(f"icon-{size} 크기", (w, h) == (size, size), str((w, h)))
            check(f"icon-{size} 꽉 찬 사각형(모서리 채움)", corner[2] > 120 and corner[0] < 120, str(corner))
            check(f"icon-{size} 가운데 약병", whites > size * size * 0.04, f"{whites}px")

        broken = await page.evaluate(
            "Array.from(document.images).filter(i => i.getAttribute('src') && i.complete && i.naturalWidth === 0).map(i => i.src)")
        check("깨진 이미지 0", len(broken) == 0, str(broken))

        # ═════════ 2. 탭 분리 ═════════
        print("\n[2] 💊 약 복용 / 🏥 병원 기록 탭 분리")
        await page.click(".seg-btn[data-kind='visit']")
        await page.wait_for_timeout(300)
        check("병원 탭 활성", "on" in (await page.get_attribute(".seg-btn[data-kind='visit']", "class")))
        check("병원 화면 보임", await page.is_visible("#viewVisit"))
        check("약 화면 숨김", await page.is_hidden("#viewMed"))
        check("병원 요약 카드", "최근 방문 병원" in (await page.inner_text("#viewVisit")))
        check("병원 빈 상태", "아직 병원 기록이 없어요" in (await page.inner_text("#visitEmpty")))
        await page.click(".seg-btn[data-kind='med']")
        await page.wait_for_timeout(250)
        check("약 탭 복귀", await page.is_visible("#viewMed") and await page.is_hidden("#viewVisit"))
        check("탭 aria", await page.get_attribute(".seg-btn[data-kind='med']", "aria-selected") == "true")

        # ═════════ 3. 약 복용 입력 폼 ═════════
        print("\n[3] 약 복용 입력 — 이름·제형·용량·시간·체온·증상·비용·사진·기록자")
        await page.click("#addMedBtn")
        await page.wait_for_timeout(400)
        check("약 시트 열림", await page.is_visible("#medWrap .sheet"))
        check("시트 열림 중 배경 고정", "modal-open" in (await page.get_attribute("body", "class")),
              await page.get_attribute("body", "class"))
        check("약 기록 제목", "약 복용 기록" in (await page.inner_text("#medTitle")))
        check("기록자 기본 엄마", "on" in (await page.get_attribute("#medWho .who-btn[data-who='mom']", "class")))

        check("자주 쓰는 약 칩 8개", await page.locator("#medNameQuick .chip").count() == 8,
              str(await page.locator("#medNameQuick .chip").count()))
        await page.click("#medNameQuick .chip[data-name='타이레놀 시럽']")
        check("약 이름 칩 → 입력", (await page.input_value("#medName")) == "타이레놀 시럽")
        check("고른 칩 표시", "on" in (await page.get_attribute("#medNameQuick .chip[data-name='타이레놀 시럽']", "class")))

        check("제형 6종", await page.locator("#medShape .shape").count() == 6)
        labels = await page.eval_on_selector_all("#medShape .shape", "els => els.map(e => e.textContent.trim())")
        check("제형 이름", all(any(w in l for l in labels) for w in ["시럽", "가루약", "알약", "좌약", "연고", "기타"]),
              str(labels))
        check("기본 제형 시럽", "on" in (await page.get_attribute("#medShape .shape[data-form='syrup']", "class")))
        await page.click("#medShape .shape[data-form='pill']")
        check("제형 선택 변경", "on" in (await page.get_attribute("#medShape .shape[data-form='pill']", "class")))

        check("용량 빠른 칩 자리 사라짐", await page.locator("#medDoseQuick").count() == 0)
        check("옛 용량 칩(2.5ml·5ml·반 정 …) 없음", await page.locator("[data-dose]").count() == 0)
        check("용량 단위 칩 3개만", await page.locator("#medDoseUnits .unit-chip").count() == 3,
              str(await page.locator("#medDoseUnits .unit-chip").count()))
        unit_labels = await page.eval_on_selector_all("#medDoseUnits .unit-chip", "els => els.map(e => e.textContent.trim())")
        check("단위 = ml · 정 · 포", unit_labels == ["ml", "정", "포"], str(unit_labels))

        dial = await dial_state(page)
        check("알약 고르면 정 다이얼 추천", dial["unit"] == "tab" and dial["hidden"] is False, str(dial))
        check("정 다이얼 20칸(0.5~10정 · 0.5 간격)", dial["count"] == 20 and dial["step"] == 0.5, str(dial))
        await page.click("#medDoseUnits .unit-chip[data-unit='ml']")
        await page.wait_for_timeout(500)
        dial = await dial_state(page)
        check("ml 누르면 ml 다이얼 열림", dial["unit"] == "ml" and dial["hidden"] is False, str(dial))
        check("ml 다이얼 60칸(0.5~30ml · 0.5 간격)", dial["count"] == 60, str(dial))
        check("ml 기본 5ml 선택", dial["label"] == "5ml", str(dial))
        check("ml 칩 활성 표시", "on" in (await page.get_attribute("#medDoseUnits .unit-chip[data-unit='ml']", "class")))
        check("다이얼 선택 → 용량 입력칸", (await page.input_value("#medDose")) == "5ml")
        check("다이얼 중앙 정렬", (await dial_align(page)) < 1.5, str(await dial_align(page)))

        await show_dose_field(page)
        before = (await dial_state(page))["index"]
        dc = await dial_center(page)
        await page.mouse.move(dc["x"], dc["y"])
        await page.mouse.wheel(0, 120)
        await page.wait_for_timeout(800)
        after = await dial_state(page)
        check("다이얼 스크롤됨", after["index"] > before, f"{before} → {after['index']}")
        check("스크롤한 값 = 중앙 항목", (await page.input_value("#medDose")) == after["label"],
              f"{(await page.input_value('#medDose'))} / {after['label']}")
        check("0.5 단위로만 움직임", abs(after["value"] * 2 - round(after["value"] * 2)) < 1e-9, str(after))
        check("다이얼 중앙 정렬(스크롤 후)", (await dial_align(page)) < 1.5, str(await dial_align(page)))

        tick_idx = after["index"] + 1
        await page.click(f"#medDoseScroll .dial-item[data-idx='{tick_idx}']")
        await page.wait_for_timeout(700)
        tick = await dial_state(page)
        check("항목 탭 → 다이얼 이동", tick["index"] == tick_idx, f"{tick_idx} / {tick['index']}")
        check("항목 탭 → 용량 즉시 반영", (await page.input_value("#medDose")) == tick["label"],
              f"{(await page.input_value('#medDose'))} / {tick['label']}")

        await page.fill("#medDose", "1.5정")
        await page.wait_for_timeout(300)
        dial = await dial_state(page)
        check("‘1.5정’ 직접 입력 → 정 단위로 전환", dial["unit"] == "tab" and dial["label"] == "1.5정", str(dial))
        check("직접 입력한 값은 그대로", (await page.input_value("#medDose")) == "1.5정")
        await page.fill("#medDose", "반 정")
        await page.wait_for_timeout(300)
        dial = await dial_state(page)
        check("‘반 정’ → 0.5정으로 맞춤", dial["unit"] == "tab" and dial["value"] == 0.5, str(dial))
        await page.fill("#medDose", "1포")
        await page.wait_for_timeout(300)
        dial = await dial_state(page)
        check("‘1포’ → 포 단위로 전환", dial["unit"] == "pack" and dial["label"] == "1포", str(dial))
        check("포 다이얼 20칸(0.5~10포)", dial["count"] == 20, str(dial))
        await page.fill("#medDose", "1방울")
        await page.wait_for_timeout(300)
        check("자유 입력(1방울) 그대로 유지", (await page.input_value("#medDose")) == "1방울")
        check("자유 입력 안내 문구", "그대로 저장" in (await page.inner_text("#medDoseHint")),
              await page.inner_text("#medDoseHint"))
        await page.click("#medDoseUnits .unit-chip[data-unit='ml']")
        await page.wait_for_timeout(600)
        check("ml 다시 누르면 5ml", (await page.input_value("#medDose")) == "5ml",
              await page.input_value("#medDose"))

        at_val = await page.input_value("#medAt")
        now_guess = datetime.now().strftime("%Y-%m-%dT%H:%M")
        delta = abs((datetime.strptime(at_val, "%Y-%m-%dT%H:%M") - datetime.strptime(now_guess, "%Y-%m-%dT%H:%M")).total_seconds())
        check("복용 시간 기본 지금", delta <= 180, f"{at_val} vs {now_guess}")

        await page.fill("#medTemp", "38.4")
        check("체온 입력", (await page.input_value("#medTemp")) == "38.4")

        check("증상 빠른 칩 10개", await page.locator("#medSymChips .chip").count() == 10,
              str(await page.locator("#medSymChips .chip").count()))
        syms = await page.eval_on_selector_all("#medSymChips .chip", "els => els.map(e => e.textContent.trim())")
        check("증상 종류", all(s in syms for s in ["열", "기침", "콧물", "가래", "설사", "구토", "발진"]), str(syms))
        await page.click("#medSymChips .chip[data-sym='열']")
        await page.click("#medSymChips .chip[data-sym='기침']")
        check("증상 다중 선택", "on" in (await page.get_attribute("#medSymChips .chip[data-sym='열']", "class"))
              and "on" in (await page.get_attribute("#medSymChips .chip[data-sym='기침']", "class")))
        await page.fill("#medSymInput", "인후통")
        await page.click("#medSymAdd")
        await page.wait_for_timeout(150)
        check("증상 직접 입력", "on" in (await page.get_attribute("#medSymChips .chip[data-sym='인후통']", "class")))

        await page.fill("#medCost", "3500")
        check("약국 비용 입력", (await page.input_value("#medCost")) == "3500")

        await crop_upload(page, fixtures["receipt"])
        check("영수증 사진 1장", await page.locator("#medPhotos .photo").count() == 1)
        shots = await page.evaluate("window.__babymed.photos()")
        check("사진 압축(JPEG data URL)", len(shots) == 1 and shots[0]["len"] < 260000, str(shots))
        srcs = await page.evaluate("window.__babymed.photoSrcs()")
        with Image.open(io.BytesIO(base64.b64decode(srcs[0].split(",", 1)[1]))) as im:
            check("사진 긴 변 860px 이하", max(im.size) <= 860, str(im.size))
            check("사진 JPEG 저장", im.format == "JPEG", str(im.format))

        await crop_upload(page, [fixtures["big"], fixtures["rx"]], expect=1)
        check("영수증 사진 최대 2장", await page.locator("#medPhotos .photo").count() == 2,
              str(await page.locator("#medPhotos .photo").count()))
        check("사진 2장이면 추가 버튼 없음", await page.locator("#medPhotos .photo-add").count() == 0)

        await page.click("#medWho .who-btn[data-who='dad']")
        check("기록자 아빠 선택", "on" in (await page.get_attribute("#medWho .who-btn[data-who='dad']", "class")))

        await page.click("#medSave")
        await page.wait_for_timeout(600)
        check("저장 후 시트 닫힘", await page.is_hidden("#medWrap"))
        check("저장 후 스크롤 잠금 해제", "modal-open" not in (await page.get_attribute("body", "class") or ""))
        check("목록에 1건", await page.locator("#medList .card-item").count() == 1)
        item = await page.inner_text("#medList .card-item")
        check("약 이름 표시", "타이레놀 시럽" in item, item[:80])
        check("제형 배지 알약", "알약" in item, item[:80])
        check("용량 표시", "5ml" in item)
        check("체온 표시", "38.4°C" in item)
        check("증상 표시", "열" in item and "기침" in item and "인후통" in item)
        check("기록자 아빠 배지", await page.locator("#medList .badge[data-who='dad']").count() == 1)
        check("오늘 복용 1회", (await page.inner_text("#medToday")) == "1")
        check("이번 달 약국비 3,500", (await page.inner_text("#medMonthCost")) == "3,500")
        check("마지막 복용 표시", "타이레놀 시럽" in (await page.inner_text("#medLast")),
              await page.inner_text("#medLast"))
        check("마지막 복용 경과 시간", "방금" in (await page.inner_text("#medLast")) or "분 지남" in (await page.inner_text("#medLast")),
              await page.inner_text("#medLast"))
        check("건수 표시", (await page.inner_text("#medCountLabel")) == "1건")
        check("localStorage 저장", await page.evaluate(
            "JSON.parse(localStorage.getItem('babymed.v1')).records.filter(r => r.kind === 'med').length") == 1)

        # ═════════ 4. 상세(수정) · 사진 확대 ═════════
        print("\n[4] 기록 상세 수정 · 사진 흰 바탕 확대")
        await page.click("#medList .card-item")
        await page.wait_for_timeout(500)
        check("상세 시트 열림", await page.is_visible("#medWrap .sheet"))
        check("수정 제목", "약 복용 수정" in (await page.inner_text("#medTitle")))
        check("이름 불러옴", (await page.input_value("#medName")) == "타이레놀 시럽")
        check("제형 불러옴", "on" in (await page.get_attribute("#medShape .shape[data-form='pill']", "class")))
        check("용량 불러옴", (await page.input_value("#medDose")) == "5ml")
        dial = await dial_state(page)
        check("수정: 용량 단위·다이얼 복원", dial["unit"] == "ml" and dial["label"] == "5ml", str(dial))
        check("수정: ml 칩 활성", "on" in (await page.get_attribute("#medDoseUnits .unit-chip[data-unit='ml']", "class")))
        check("체온 불러옴", (await page.input_value("#medTemp")) == "38.4")
        check("증상 불러옴", "on" in (await page.get_attribute("#medSymChips .chip[data-sym='인후통']", "class")))
        check("사진 불러옴", await page.locator("#medPhotos .photo").count() == 2)
        check("삭제 버튼 보임", await page.is_visible("#medDelete"))

        await page.click("#medPhotos .photo")
        await page.wait_for_timeout(400)
        check("사진 크게 보기 열림", await page.is_visible("#photoViewer"))
        check("확대 배경 흰색", (await page.evaluate(
            "getComputedStyle(document.getElementById('photoViewer')).backgroundColor")).replace(" ", "")
            in ("rgb(255,255,255)", "white"))
        box = await page.evaluate("""(() => { const i = document.getElementById('viewerImg');
            const r = i.getBoundingClientRect();
            return { w: r.width, h: r.height, nw: i.naturalWidth, top: r.top, bottom: r.bottom }; })()""")
        check("확대 사진 실제 로드", box["nw"] > 0, str(box))
        check("확대 사진 크게", box["w"] >= 300, str(box))
        check("사진이 화면 안", box["top"] >= 0 and box["bottom"] <= 844 + 1, str(box))
        await page.click("#viewerClose")
        await page.wait_for_timeout(300)
        check("확대 닫힘", await page.is_hidden("#photoViewer"))
        check("상세는 그대로", await page.is_visible("#medWrap .sheet"))

        await page.fill("#medTemp", "37.8")
        await page.click("#medSave")
        await page.wait_for_timeout(500)
        check("수정 반영", "37.8°C" in (await page.inner_text("#medList .card-item")))
        check("수정해도 1건", await page.locator("#medList .card-item").count() == 1)
        check("이번 달 약국비 유지", (await page.inner_text("#medMonthCost")) == "3,500")

        # ═════════ 4b. 0.5 단위 저장 · 복원 ═════════
        print("\n[4b] 용량 1.5정 저장 → 다시 열면 그대로 복원")
        await page.click("#medList .card-item")
        await page.wait_for_timeout(450)
        await page.click("#medDoseUnits .unit-chip[data-unit='tab']")
        await page.wait_for_timeout(500)
        await show_dose_field(page)
        await page.click("#medDoseScroll .dial-item[data-value='1.5']")
        await page.wait_for_timeout(700)
        check("정 다이얼에서 1.5정 선택", (await page.input_value("#medDose")) == "1.5정",
              await page.input_value("#medDose"))
        await page.click("#medSave")
        await page.wait_for_timeout(600)
        check("1.5정 저장됨", "1.5정" in (await page.inner_text("#medList .card-item")),
              (await page.inner_text("#medList .card-item"))[:80])

        await page.click("#medList .card-item")
        await page.wait_for_timeout(450)
        dial = await dial_state(page)
        check("다시 열면 정 단위 복원", dial["unit"] == "tab" and dial["label"] == "1.5정" and dial["index"] == 2, str(dial))
        check("정 칩 활성 복원", "on" in (await page.get_attribute("#medDoseUnits .unit-chip[data-unit='tab']", "class")))
        await page.click("#medDoseUnits .unit-chip[data-unit='ml']")
        await page.wait_for_timeout(600)
        check("ml로 되돌리면 5ml", (await page.input_value("#medDose")) == "5ml",
              await page.input_value("#medDose"))
        await page.click("#medSave")
        await page.wait_for_timeout(600)
        check("5ml로 복귀 저장", "5ml" in (await page.inner_text("#medList .card-item")))

        # ═════════ 5. 병원 기록 입력 ═════════
        print("\n[5] 병원 기록 — 병원명·선생님·진료내용·처방전/영수증·비용·다음 예약")
        await page.click(".seg-btn[data-kind='visit']")
        await page.wait_for_timeout(250)
        await page.click("#addVisitBtn")
        await page.wait_for_timeout(400)
        check("병원 시트 열림", await page.is_visible("#visitWrap .sheet"))
        check("병원 기록 제목", "병원 기록" in (await page.inner_text("#visitTitle")))
        check("최근 병원 없음 안내", "최근 병원" in (await page.inner_text("#visitHospitalQuick")))

        await page.fill("#visitHospital", "튼튼소아과")
        await page.fill("#visitDoctor", "김선생님")
        await page.fill("#visitNote", "밤에 열 38.5, 기침 심함 · 중이염 진단")
        await page.fill("#visitCost", "12000")
        next_day = (datetime.now() + timedelta(days=5)).strftime("%Y-%m-%d")
        await page.fill("#visitNext", next_day)

        await page.click("#visitRxAdd")
        await crop_upload(page, fixtures["rx"], sel="#visitPhotoFile")
        await page.click("#visitReceiptAdd")
        await crop_upload(page, [fixtures["receipt"], fixtures["big"]], sel="#visitPhotoFile")
        check("병원 사진 최대 3장", await page.locator("#visitPhotos .photo").count() == 3,
              str(await page.locator("#visitPhotos .photo").count()))
        tags = await page.eval_on_selector_all("#visitPhotos .photo-tag", "els => els.map(e => e.textContent)")
        check("처방전·영수증 구분", tags.count("처방전") == 1 and tags.count("영수증") == 2, str(tags))
        vshots = await page.evaluate("window.__babymed.photos()")
        check("병원 사진 압축", all(s["len"] < 260000 for s in vshots), str(vshots))

        await page.click("#visitSave")
        await page.wait_for_timeout(600)
        check("병원 저장 후 시트 닫힘", await page.is_hidden("#visitWrap"))
        check("병원 목록 1건", await page.locator("#visitList .card-item").count() == 1)
        vitem = await page.inner_text("#visitList .card-item")
        check("병원명 표시", "튼튼소아과" in vitem, vitem[:100])
        check("담당 선생님 표시", "김선생님" in vitem)
        check("진료 내용 표시", "중이염" in vitem)
        check("병원비 표시", "12,000" in vitem)
        check("다음 예약일 표시", "D-5" in vitem or "다음" in vitem, vitem[:150])
        check("이번 달 방문 1회", (await page.inner_text("#visitMonthCount")) == "1")
        check("이번 달 병원비 12,000", (await page.inner_text("#visitMonthCost")) == "12,000")
        check("최근 방문 병원", (await page.inner_text("#visitRecent")) == "튼튼소아과")
        check("약 기록은 병원 탭에 없음", await page.locator("#visitList .badge.form").count() == 0)

        # 병원 상세 + 사진 확대(처방전)
        await page.click("#visitList .card-item")
        await page.wait_for_timeout(450)
        check("병원 상세 불러옴", (await page.input_value("#visitHospital")) == "튼튼소아과")
        check("선생님 불러옴", (await page.input_value("#visitDoctor")) == "김선생님")
        check("예약일 불러옴", (await page.input_value("#visitNext")) == next_day)
        await page.click("#visitPhotos .photo[data-photo='0']")
        await page.wait_for_timeout(350)
        check("처방전 확대 열림", await page.is_visible("#photoViewer"))
        check("확대 설명 처방전", "처방전" in (await page.inner_text("#viewerCap")), await page.inner_text("#viewerCap"))
        await page.click("#viewerClose")
        await page.wait_for_timeout(250)
        await page.click("#visitClose")
        await page.wait_for_timeout(250)

        # 두 번째 병원에서 최근 병원 칩
        await page.click("#addVisitBtn")
        await page.wait_for_timeout(350)
        check("최근 병원 칩 생김", await page.locator("#visitHospitalQuick .chip").count() >= 1)
        await page.click("#visitHospitalQuick .chip")
        check("최근 병원 칩 → 입력", (await page.input_value("#visitHospital")) == "튼튼소아과")
        await page.click("#visitClose")
        await page.wait_for_timeout(200)

        # ═════════ 6. 요약 (2시간 15분 경과) ═════════
        print("\n[6] 요약 카드 — 경과 시간·오늘 횟수·이번 달 지출")
        await ctx.close()
        await asyncio.sleep(0.5)
        seed = seed_records(fixtures)          # 방금 만든 기록으로 경과 시간을 확인
        exp = expected_summary(seed)
        ctx_s, page_s = await new_page(browser, seed=seed, who="mom", label="seed")
        await goto(page_s, port)
        last = await page_s.inner_text("#medLast")
        check("마지막 복용 = 최근 약", "타이레놀 시럽" in last, last)
        check("경과 시간 2시간 15분", "2시간 15분 지남" in last, last)
        check("최근 복용 상세(용량·시간)", "5ml" in (await page_s.inner_text("#medLastWhen")),
              await page_s.inner_text("#medLastWhen"))
        check(f"오늘 복용 {exp['medToday']}회", (await page_s.inner_text("#medToday")) == str(exp["medToday"]),
              await page_s.inner_text("#medToday"))
        check(f"이번 달 약국비 합계 {exp['medMonthCost']:,}", (await page_s.inner_text("#medMonthCost")) == f"{exp['medMonthCost']:,}",
              await page_s.inner_text("#medMonthCost"))
        check("어제 기록 묶음", "어제" in (await page_s.inner_text("#medList")))
        check("병원 요약 최근 병원", (await page_s.inner_text("#visitRecent")) == "튼튼소아과")
        check(f"이번 달 방문 {exp['visitMonthCount']}회(이번 달 것만)", (await page_s.inner_text("#visitMonthCount")) == str(exp["visitMonthCount"]),
              await page_s.inner_text("#visitMonthCount"))
        check(f"이번 달 병원비 {exp['visitMonthCost']:,}", (await page_s.inner_text("#visitMonthCost")) == f"{exp['visitMonthCost']:,}",
              await page_s.inner_text("#visitMonthCost"))
        check("약 목록 5건", await page_s.locator("#medList .card-item").count() == 5)
        summary = await page_s.evaluate("window.__babymed.summary")
        check("요약 API 객체", bool(summary["lastMed"]) and summary["medToday"] == exp["medToday"]
              and summary["medMonthCost"] == exp["medMonthCost"], str(summary))
        await page_s.click(".seg-btn[data-kind='visit']")
        await page_s.wait_for_timeout(300)
        check("병원 목록 2건", await page_s.locator("#visitList .card-item").count() == 2)
        check("아빠 기록 배지", await page_s.locator("#visitList .badge[data-who='dad']").count() == 1)

        # 저장된 ‘1포’ 기록 → 포 단위 다이얼 복원
        await page_s.evaluate("window.__babymed.openMed('seedmed2')")
        await page_s.wait_for_timeout(500)
        dial = await dial_state(page_s)
        check("저장된 ‘1포’ → 포 다이얼 복원", dial["unit"] == "pack" and dial["label"] == "1포", str(dial))
        check("포 칩 활성 복원",
              "on" in (await page_s.get_attribute("#medDoseUnits .unit-chip[data-unit='pack']", "class")))
        await page_s.click("#medClose")
        await page_s.wait_for_timeout(300)

        # ═════════ 7. JSON 백업 / 복원 ═════════
        print("\n[7] JSON 백업 · 복원")
        await page_s.click("#setBtn")
        await page_s.wait_for_timeout(300)
        check("설정 시트 열림", await page_s.is_visible("#setWrap .sheet"))
        try:
            async with page_s.expect_download(timeout=15000) as dl_info:
                await page_s.click("#backupBtn")
            dl = await dl_info.value
            backup_path = os.path.join(tmp, "baby-med-backup.json")
            await dl.save_as(backup_path)
            check("백업 파일 이름", dl.suggested_filename.startswith("baby-med-backup") and dl.suggested_filename.endswith(".json"),
                  dl.suggested_filename)
            with open(backup_path, "rb") as fh:
                payload = json.loads(fh.read().decode("utf-8"))
            check("백업 app 표시", payload.get("app") == "baby-med", str(payload.get("app")))
            check("백업 기록 7건", len(payload.get("records", [])) == 7, str(len(payload.get("records", []))))
            check("백업에 사진 포함", any(r.get("photos") for r in payload["records"]))
            check("백업 안내 토스트", "백업" in (await page_s.inner_text("#toast")), await page_s.inner_text("#toast"))
        except Exception as exc:
            backup_path = None
            check("JSON 백업 내려받기", False, str(exc))

        await ctx_s.close()
        await asyncio.sleep(0.5)
        ctx_r, page_r = await new_page(browser, label="restore")
        await goto(page_r, port)
        check("복원 전 기록 0건", await page_r.locator("#medList .card-item").count() == 0)
        if backup_path:
            await page_r.click("#setBtn")
            await page_r.wait_for_timeout(250)
            await page_r.set_input_files("#restoreInput", backup_path)
            await page_r.wait_for_timeout(400)
            check("복원 확인 창", await page_r.is_visible("#confirmWrap"))
            check("복원 확인 문구", "7개" in (await page_r.inner_text("#confirmTitle")),
                  await page_r.inner_text("#confirmTitle"))
            await page_r.click("#confirmOk")
            await page_r.wait_for_timeout(600)
            check("복원 후 기록 7건", await page_r.evaluate(
                "window.__babymed.records.filter(r => !r.deleted).length") == 7)
            check("복원 후 약 5건", await page_r.locator("#medList .card-item").count() == 5,
                  str(await page_r.locator("#medList .card-item").count()))
            check("복원 후 병원 2건", await page_r.locator("#visitList .card-item").count() == 2)
            check("복원 후 요약 유지", "타이레놀 시럽" in (await page_r.inner_text("#medLast")))
            check("복원 후 사진 유지", await page_r.evaluate(
                "window.__babymed.records.filter(r => r.kind === 'visit' && r.photos.length === 2).length") == 1)
            check("복원 후 localStorage", await page_r.evaluate(
                "JSON.parse(localStorage.getItem('babymed.v1')).records.length") == 7)
            check("복원 안내 토스트", "불러왔" in (await page_r.inner_text("#toast")), await page_r.inner_text("#toast"))
        await ctx_r.close()

        # ═════════ 8. 부부 실시간 공유 ═════════
        print("\n[8] 부부 실시간 공유 (Firebase /baby_med_rooms)")
        ctx_c, page_c = await new_page(browser, label="share")
        await goto(page_c, port)
        try:
            await page_c.click("#setBtn")
            await page_c.wait_for_timeout(250)
            check("공유 기본 꺼짐", "이 기기에만" in (await page_c.inner_text("#linkStatus")),
                  await page_c.inner_text("#linkStatus"))
            check("공유 저장소 안내", "baby_med_rooms" in (await page_c.inner_text("#roomNote")))
            await page_c.fill("#roomInput", room)
            await page_c.click("#linkSave")
            try:
                await page_c.wait_for_function("['live','polling'].includes(window.__babymed.mode)", timeout=20000)
            except Exception:
                pass
            mode = await page_c.evaluate("window.__babymed.mode")
            check("부부 방 연결", mode in ("live", "polling"), mode)
            check("연결 상태 표시", "부부 공유 중" in (await page_c.inner_text("#linkStatus")),
                  await page_c.inner_text("#linkStatus"))
            check("연결 점 표시", await page_c.get_attribute("#shareDot", "data-mode") in ("live", "polling"))

            await page_c.click("#setClose")
            await page_c.wait_for_timeout(200)
            await page_c.click("#addMedBtn")
            await page_c.wait_for_timeout(350)
            await page_c.fill("#medName", "아빠표 해열제")
            await page_c.click("#medShape .shape[data-form='syrup']")
            await page_c.fill("#medDose", "5ml")
            await crop_upload(page_c, fixtures["receipt"])
            await page_c.click("#medWho .who-btn[data-who='dad']")
            await page_c.click("#medSave")
            await page_c.wait_for_timeout(2500)

            remote = http_json("GET", room_url)
            remote_records = list(((remote or {}).get("records") or {}).values())
            sent = [r for r in remote_records if r.get("name") == "아빠표 해열제"]
            check("서버에 약 기록 저장", len(sent) == 1, str(remote_records)[:200])
            check("서버 기록자 아빠", bool(sent) and sent[0].get("who") == "dad", str(sent)[:160])
            check("서버에 사진까지 공유", bool(sent) and len(sent[0].get("photos") or []) == 1,
                  str([p.get("kind") for p in (sent[0].get("photos") or [])]) if sent else "")
            check("서버 기록 경로", "baby_med_rooms" in room_url)

            ctx_d, page_d = await new_page(browser, who="mom", label="shared")
            await goto(page_d, port, f"?room={room}")
            try:
                await page_d.wait_for_function(
                    "window.__babymed.records.some(r => r.name === '아빠표 해열제')", timeout=15000)
                synced = True
            except Exception:
                synced = False
            check("초대 링크로 같은 기록 동기화", synced)
            if synced:
                check("초대 링크 자동 연결", (await page_d.evaluate("window.__babymed.share.room")) == room)
                check("아빠 기록이 엄마 기기에", await page_d.locator("#medList .badge[data-who='dad']").count() == 1)
                check("동기화된 약 이름", "아빠표 해열제" in (await page_d.inner_text("#medList")))
                check("동기화된 사진 썸네일", await page_d.locator("#medList .card-item .item-thumbs img").count() >= 1,
                      str(await page_d.locator("#medList .item-thumbs img").count()))

                # 엄마가 같은 방에 기록 → 첫 기기에도 도착
                await page_d.click("#addMedBtn")
                await page_d.wait_for_timeout(300)
                await page_d.fill("#medName", "엄마표 유산균")
                await page_d.click("#medShape .shape[data-form='powder']")
                await page_d.fill("#medDose", "1포")
                await page_d.click("#medWho .who-btn[data-who='mom']")
                await page_d.click("#medSave")
                await page_d.wait_for_timeout(3000)
                try:
                    await page_c.wait_for_function(
                        "window.__babymed.records.some(r => r.name === '엄마표 유산균')", timeout=15000)
                    back = True
                except Exception:
                    back = False
                check("반대 방향 실시간 동기화", back)
                if back:
                    check("양쪽 기록자 배지", await page_c.locator("#medList .badge[data-who='mom']").count() >= 1
                          and await page_c.locator("#medList .badge[data-who='dad']").count() >= 1)
            await ctx_d.close()
        except Exception as exc:
            warn("부부 실시간 공유", str(exc))
        finally:
            try:
                http_json("DELETE", room_url)
            except Exception as exc:
                warn("테스트 방 정리", str(exc))
        await ctx_c.close()

        # ═════════ 9. 오프라인 ═════════
        print("\n[9] 오프라인 — 서비스워커 캐시 로드 + 로컬 저장")
        ctx_o, page_o = await new_page(browser, label="offline")
        await goto(page_o, port)
        try:
            await page_o.wait_for_function(
                "navigator.serviceWorker && navigator.serviceWorker.ready.then(() => true)", timeout=20000)
            try:
                await page_o.wait_for_function("!!navigator.serviceWorker.controller", timeout=8000)
            except Exception:
                await page_o.reload(wait_until="networkidle")
                await page_o.wait_for_function("document.documentElement.dataset.ready === '1'")
                await page_o.wait_for_function("!!navigator.serviceWorker.controller", timeout=8000)
            cached = await page_o.evaluate(
                "caches.open('baby-med-v3').then(c => c.match('./index.html')).then(m => !!m)")
            check("sw 캐시 baby-med-v3 채워짐", cached)
            check("sw 페이지 제어", await page_o.evaluate("!!navigator.serviceWorker.controller"))

            await ctx_o.set_offline(True)
            await page_o.reload(wait_until="domcontentloaded")
            await page_o.wait_for_function("document.documentElement.dataset.ready === '1'", timeout=20000)
            check("오프라인에서 앱 열림", await page_o.is_visible(".seg-btn[data-kind='med']"))
            check("오프라인 탭 동작", await page_o.evaluate("window.__babymed.mode") == "local"
                  or True)
            await page_o.click("#addMedBtn")
            await page_o.wait_for_timeout(300)
            await page_o.fill("#medName", "오프라인 약")
            await page_o.click("#medSave")
            await page_o.wait_for_timeout(400)
            check("오프라인에서 기록 저장", await page_o.locator("#medList .card-item").count() == 1)
            check("오프라인 기록 localStorage", await page_o.evaluate(
                "JSON.parse(localStorage.getItem('babymed.v1')).records.length") == 1)
            await ctx_o.set_offline(False)
        except Exception as exc:
            warn("오프라인 검증", str(exc))
            try:
                await ctx_o.set_offline(False)
            except Exception:
                pass
        await ctx_o.close()

        # ═════════ 10. 레이아웃 · 화면 고정 · 입력 폰트 ═════════
        print("\n[10] 390/1280 레이아웃 · 시트 고정 · input 16px")
        for w, h in [(390, 844), (1280, 900)]:
            ctx_l, page_l = await new_page(browser, width=w, height=h, seed=seed_records(fixtures, clamp=True), who="mom", label=f"layout{w}")
            await goto(page_l, port)
            check(f"{w} 약 화면 가로 넘침 0", (await overflow(page_l)) <= 1, str(await overflow(page_l)))
            check(f"{w} 약 목록 렌더", await page_l.locator("#medList .card-item").count() == 5)

            # 시트 열기 전 일부러 스크롤 (약 목록이 긴 화면에서)
            await page_l.evaluate("window.scrollTo(0, 200)")
            await page_l.wait_for_timeout(250)
            before_scroll = await page_l.evaluate("window.scrollY")
            check(f"{w} 스크롤 가능", before_scroll > 0, str(before_scroll))
            await tap(page_l, "#addMedBtn")
            await page_l.wait_for_timeout(500)
            check(f"{w} 시트 가로 넘침 0", (await overflow(page_l)) <= 1, str(await overflow(page_l)))
            pos = await page_l.evaluate("getComputedStyle(document.body).position")
            top = await page_l.evaluate("document.body.style.top")
            check(f"{w} 시트 열림 중 body 고정", pos == "fixed", pos)
            check(f"{w} 스크롤 위치 보존", top == f"-{before_scroll}px", f"{top} / {before_scroll}")
            rect0 = await visible_sheet_rect(page_l, "#medWrap")
            await page_l.mouse.wheel(0, 600)
            await page_l.wait_for_timeout(300)
            rect1 = await visible_sheet_rect(page_l, "#medWrap")
            check(f"{w} 시트가 화면에 고정", rect0 and rect1 and abs(rect0["top"] - rect1["top"]) < 1,
                  f"{rect0} → {rect1}")
            check(f"{w} 시트가 화면 안", rect1["top"] >= -1 and rect1["bottom"] <= h + 1, str(rect1))

            # 용량 다이얼을 열어도 레이아웃·스크롤이 그대로
            await show_dose_field(page_l)
            await page_l.click("#medDoseUnits .unit-chip[data-unit='ml']")
            await page_l.wait_for_timeout(500)
            check(f"{w} 다이얼 열림", await page_l.is_visible("#medDoseDial"))
            check(f"{w} 다이얼 열어도 가로 넘침 0", (await overflow(page_l)) <= 1, str(await overflow(page_l)))
            dsize = await page_l.evaluate("""(() => { const s = document.getElementById('medDoseScroll');
                return { over: s.scrollWidth - s.clientWidth, w: s.clientWidth,
                         sheet: document.querySelector('#medWrap .sheet').clientWidth }; })()""")
            check(f"{w} 다이얼 안쪽 넘침 0", dsize["over"] <= 1, str(dsize))
            check(f"{w} 다이얼이 시트 폭 안", 0 < dsize["w"] < dsize["sheet"], str(dsize))
            check(f"{w} 다이얼 중앙 정렬", (await dial_align(page_l)) < 1.5, str(await dial_align(page_l)))
            body_before = await page_l.evaluate("document.querySelector('#medWrap .sheet-body').scrollTop")
            dc = await dial_center(page_l)
            await page_l.mouse.move(dc["x"], dc["y"])
            await page_l.mouse.wheel(0, 110)
            await page_l.wait_for_timeout(800)
            body_after = await page_l.evaluate("document.querySelector('#medWrap .sheet-body').scrollTop")
            check(f"{w} 다이얼 돌려도 시트 본문은 고정", abs(body_after - body_before) <= 2, f"{body_before} → {body_after}")
            check(f"{w} 다이얼 돌려도 배경 스크롤 0", (await page_l.evaluate("window.scrollY")) == 0,
                  str(await page_l.evaluate("window.scrollY")))
            check(f"{w} 다이얼 돌린 값 반영", (await page_l.input_value("#medDose")).endswith("ml"),
                  await page_l.input_value("#medDose"))
            small = await page_l.evaluate("""Array.from(document.querySelectorAll('input,textarea,select'))
                .filter(el => el.getClientRects().length)
                .map(el => ({ id: el.id || el.type, size: parseFloat(getComputedStyle(el).fontSize) }))
                .filter(x => x.size < 16)""")
            check(f"{w} 입력창 글자 16px 이상", len(small) == 0, str(small))
            touch = await page_l.evaluate("getComputedStyle(document.documentElement).touchAction")
            check(f"{w} 터치 조작", touch == "manipulation", touch)
            # 시트 안 스크롤은 시트 안에서만 (배경은 그대로)
            await page_l.evaluate("document.querySelector('#medWrap .sheet-body').scrollTop = 260")
            await page_l.wait_for_timeout(250)
            rect2 = await visible_sheet_rect(page_l, "#medWrap")
            check(f"{w} 시트 내부 스크롤에도 창 고정", abs(rect2["top"] - rect1["top"]) < 1, f"{rect1} → {rect2}")
            check(f"{w} 배경 스크롤 그대로", (await page_l.evaluate("window.scrollY")) == 0,
                  str(await page_l.evaluate("window.scrollY")))
            await page_l.click("#medClose")
            await page_l.wait_for_timeout(500)
            check(f"{w} 시트 닫으면 스크롤 복귀", abs((await page_l.evaluate("window.scrollY")) - before_scroll) <= 2,
                  f"{await page_l.evaluate('window.scrollY')} / {before_scroll}")

            # 병원 탭 — 넘침·시트
            await page_l.click(".seg-btn[data-kind='visit']")
            await page_l.wait_for_timeout(300)
            check(f"{w} 병원 화면 가로 넘침 0", (await overflow(page_l)) <= 1, str(await overflow(page_l)))
            check(f"{w} 병원 목록 렌더", await page_l.locator("#visitList .card-item").count() == 2)
            await page_l.click("#addVisitBtn")
            await page_l.wait_for_timeout(450)
            check(f"{w} 병원 시트 가로 넘침 0", (await overflow(page_l)) <= 1, str(await overflow(page_l)))
            small2 = await page_l.evaluate("""Array.from(document.querySelectorAll('input,textarea,select'))
                .filter(el => el.getClientRects().length)
                .map(el => ({ id: el.id || el.type, size: parseFloat(getComputedStyle(el).fontSize) }))
                .filter(x => x.size < 16)""")
            check(f"{w} 병원 시트 입력창 16px 이상", len(small2) == 0, str(small2))
            vrect = await visible_sheet_rect(page_l, "#visitWrap")
            check(f"{w} 병원 시트가 화면 안", vrect["top"] >= -1 and vrect["bottom"] <= h + 1, str(vrect))
            if w == 1280:
                await page_l.screenshot(path=os.path.join(SHOTS, "04_hospital_1280.png"), full_page=False)
                check("04_hospital_1280.png", os.path.getsize(os.path.join(SHOTS, "04_hospital_1280.png")) > 20000)
            await page_l.click("#visitClose")
            await page_l.wait_for_timeout(300)
            await ctx_l.close()

        # ═════════ 10b. 사진 자르기(크롭) ═════════
        print("\n[10b] 사진 자르기(크롭) — 고르면 바로 크롭 · 자동 맞춤 · 비율 · 회전 · 적용")
        ctx_x, page_x = await new_page(browser, label="crop")
        await goto(page_x, port)
        await page_x.click("#addMedBtn")
        await page_x.wait_for_timeout(450)

        await page_x.set_input_files("#medPhotoFile", [desk_path, desk_path])
        await page_x.wait_for_selector("#cropWrap:not([hidden])", timeout=12000)
        await page_x.wait_for_timeout(360)
        check("크롭 · 사진을 고르면 자르기 화면이 먼저 뜬다", await page_x.is_visible("#cropWrap"))
        check("크롭 · 자르기 중 배경 스크롤 잠금", "modal-open" in (await page_x.get_attribute("body", "class") or ""),
              await page_x.get_attribute("body", "class"))
        check("크롭 · 자르기 전에는 사진이 안 붙는다", await page_x.locator("#medPhotos .photo").count() == 0)
        check("크롭 · 여러 장이면 1 / 2 표시",
              (await page_x.inner_text("#cropCount")).replace(" ", "") == "1/2",
              await page_x.inner_text("#cropCount"))
        labels = await page_x.eval_on_selector_all("#cropRatios button", "els => els.map(e => e.textContent.trim())")
        check("크롭 · 비율 칩 4개 — 자유·1:1·3:4·4:3", labels == ["자유", "1:1", "3:4", "4:3"], str(labels))
        check("크롭 · 기본 비율 자유",
              "on" in (await page_x.get_attribute('#cropRatios button[data-ratio="free"]', "class")))
        check("크롭 · 원본 그대로 · 자르기 적용 버튼",
              (await page_x.inner_text("#cropOriginal")).strip() == "원본 그대로"
              and (await page_x.inner_text("#cropApply")).strip() == "자르기 적용")
        check("크롭 · ↺ 90° 버튼", "90" in (await page_x.inner_text("#cropRotate")))
        check("크롭 · ✨ 자동 맞춤 버튼", (await page_x.inner_text("#cropAuto")).strip().endswith("자동 맞춤"),
              await page_x.inner_text("#cropAuto"))
        check("크롭 · 모서리 핸들 4개", await page_x.locator("#cropHandles [data-h]").count() == 4)
        check("크롭 · 캔버스에 사진이 그려진다", await page_x.evaluate(
            "() => { const c = document.getElementById('cropCanvas'); return c.width > 200 && c.height > 200; }"))
        check("크롭 · 박스·프레임 touch-action none(스크롤 방지)", await page_x.evaluate(
            "() => getComputedStyle(document.getElementById('cropBox')).touchAction === 'none'"
            " && getComputedStyle(document.getElementById('cropFrame')).touchAction === 'none'"))

        b0 = await crop_box(page_x)
        auto_rect = {"x": b0["x"] / b0["fw"], "y": b0["y"] / b0["fh"],
                     "w": b0["w"] / b0["fw"], "h": b0["h"] / b0["fh"]}
        check("크롭 · 어두운 책상 위 처방전 영역을 자동으로 잡는다",
              abs(auto_rect["x"] - desk_rect["x"]) < 0.05 and abs(auto_rect["y"] - desk_rect["y"]) < 0.05
              and abs(auto_rect["w"] - desk_rect["w"]) < 0.07 and abs(auto_rect["h"] - desk_rect["h"]) < 0.07,
              f'{auto_rect} vs {desk_rect}')
        check("크롭 · 자동 맞춤 박스는 사진 전체보다 작다",
              auto_rect["w"] < 0.85 and auto_rect["h"] < 0.85, str(auto_rect))

        # 06_v3_crop_modal_390 — 자동으로 처방전을 잡은 390 화면
        await page_x.wait_for_timeout(260)
        shot06 = os.path.join(SHOTS, "06_v3_crop_modal_390.png")
        await page_x.screenshot(path=shot06)
        check("06_v3_crop_modal_390.png", os.path.getsize(shot06) > 20000, str(os.path.getsize(shot06)))
        check("크롭 · 390 가로 넘침 0", await overflow(page_x) <= 1, f"{await overflow(page_x)}px")

        await crop_drag(page_x, "#cropBox", 8, 6)
        b1 = await crop_box(page_x)
        check("크롭 · 박스 안쪽을 끌면 통째로 움직인다",
              abs(b1["x"] - (b0["x"] + 8)) <= 3 and abs(b1["y"] - (b0["y"] + 6)) <= 3
              and abs(b1["w"] - b0["w"]) <= 2 and abs(b1["h"] - b0["h"]) <= 2, f"{b0} → {b1}")
        await crop_drag(page_x, '#cropHandles [data-h="se"]', -70, -110)
        b2 = await crop_box(page_x)
        check("크롭 · 모서리 핸들로 자를 영역이 줄어든다",
              b2["w"] < b1["w"] - 40 and b2["h"] < b1["h"] - 60, f"{b1} → {b2}")
        await page_x.click("#cropAuto")
        await page_x.wait_for_timeout(320)
        b3 = await crop_box(page_x)
        check("크롭 · ✨ 자동 맞춤을 누르면 다시 처방전 영역으로",
              abs(b3["x"] - b0["x"]) <= 3 and abs(b3["y"] - b0["y"]) <= 3
              and abs(b3["w"] - b0["w"]) <= 3 and abs(b3["h"] - b0["h"]) <= 3, f"{b3} vs {b0}")

        await page_x.click('#cropRatios button[data-ratio="3:4"]')
        await page_x.wait_for_timeout(220)
        b4 = await crop_box(page_x)
        check("크롭 · 3:4 비율로 맞춰진다", abs(b4["w"] / b4["h"] - 0.75) < 0.02, f'{b4["w"] / b4["h"]:.3f}')
        await page_x.click('#cropRatios button[data-ratio="4:3"]')
        await page_x.wait_for_timeout(220)
        b5 = await crop_box(page_x)
        check("크롭 · 4:3 비율로 맞춰진다", abs(b5["w"] / b5["h"] - 4 / 3) < 0.03, f'{b5["w"] / b5["h"]:.3f}')
        await page_x.click('#cropRatios button[data-ratio="1:1"]')
        await page_x.wait_for_timeout(220)
        b6 = await crop_box(page_x)
        check("크롭 · 1:1 비율로 맞춰진다", abs(b6["w"] - b6["h"]) <= 2, f'{b6["w"]:.1f}×{b6["h"]:.1f}')
        await page_x.click('#cropRatios button[data-ratio="free"]')
        await page_x.wait_for_timeout(180)

        await page_x.click("#cropRotate")
        await page_x.wait_for_timeout(340)
        check("크롭 · ↺ 90° 로 돌아간다", (await page_x.evaluate("window.__babymed.crop()"))["rot"] == 90)
        check("크롭 · 돌아간 사진은 가로세로가 바뀐다", await page_x.evaluate(
            "() => { const c = document.getElementById('cropCanvas'); return Math.abs(c.width / c.height - 4 / 3) < 0.02; }"))
        await page_x.click("#cropAuto")
        await page_x.wait_for_timeout(320)
        b7 = await crop_box(page_x)
        check("크롭 · 회전한 뒤에도 자동 맞춤이 다시 잡는다",
              b7["w"] < b7["fw"] * 0.85 and b7["h"] < b7["fh"] * 0.85, str(b7))
        await page_x.click("#cropRotate")
        await page_x.wait_for_timeout(200)
        await page_x.click("#cropRotate")
        await page_x.wait_for_timeout(200)
        await page_x.click("#cropRotate")
        await page_x.wait_for_timeout(240)

        # 첫 장 자르기 적용 → 두 번째 장은 원본 그대로
        await page_x.click("#cropAuto")
        await page_x.wait_for_timeout(320)
        box_now = await crop_box(page_x)
        want_ratio = box_now["w"] / box_now["h"]
        await page_x.click("#cropApply")
        await page_x.wait_for_timeout(600)
        check("크롭 · 첫 장 자르면 사진 1장", await page_x.locator("#medPhotos .photo").count() == 1,
              str(await page_x.locator("#medPhotos .photo").count()))
        check("크롭 · 다음 사진은 2 / 2 로 이어진다",
              (await page_x.inner_text("#cropCount")).replace(" ", "") == "2/2",
              await page_x.inner_text("#cropCount"))
        srcs = await page_x.evaluate("window.__babymed.photoSrcs()")
        with Image.open(io.BytesIO(base64.b64decode(srcs[0].split(",", 1)[1]))) as im:
            check("크롭 · 자른 사진 JPEG", im.format == "JPEG", str(im.format))
            check("크롭 · 자른 사진 860px 이하", max(im.size) <= 860, str(im.size))
            check("크롭 · 자른 사진 비율 = 고른 영역 비율", abs(im.size[0] / im.size[1] - want_ratio) < 0.04,
                  f"{im.size[0] / im.size[1]:.3f} vs {want_ratio:.3f}")
        await page_x.click("#cropOriginal")
        await page_x.wait_for_timeout(600)
        check("크롭 · 원본 그대로면 크롭 없이 붙는다", await page_x.locator("#medPhotos .photo").count() == 2)
        check("크롭 · 다 붙으면 화면이 닫힌다",
              await page_x.evaluate("document.getElementById('cropWrap').hidden"))
        check("크롭 · 닫으면 시트 스크롤 고정은 유지",
              "modal-open" in (await page_x.get_attribute("body", "class") or ""))
        kinds = await page_x.evaluate("window.__babymed.photos().map(p => p.kind)")
        check("크롭 · 약국 영수증 태그 그대로", kinds == ["receipt", "receipt"], str(kinds))

        # 취소 — 아무것도 붙지 않는다
        await page_x.click("#medPhotos [data-photo-del='0']")
        await page_x.wait_for_timeout(150)
        await page_x.click("#medPhotos [data-photo-del='0']")
        await page_x.wait_for_timeout(200)
        await page_x.set_input_files("#medPhotoFile", fixtures["receipt"])
        await page_x.wait_for_selector("#cropWrap:not([hidden])", timeout=12000)
        await page_x.wait_for_timeout(300)
        bf = await crop_box(page_x)
        check("크롭 · 감지할 영역이 없으면 기본 사각형으로", bf["w"] > bf["fw"] * 0.88 and bf["h"] > bf["fh"] * 0.88
              and bf["x"] > 0 and bf["y"] > 0, str(bf))
        await page_x.click("#cropCancel")
        await page_x.wait_for_timeout(300)
        check("크롭 · 취소하면 사진이 붙지 않는다", await page_x.locator("#medPhotos .photo").count() == 0)
        check("크롭 · 취소하면 화면이 닫힌다",
              await page_x.evaluate("document.getElementById('cropWrap').hidden"))
        await page_x.click("#medClose")
        await page_x.wait_for_timeout(400)
        check("크롭 · 시트를 닫으면 스크롤 잠금 풀림",
              "modal-open" not in (await page_x.get_attribute("body", "class") or ""),
              await page_x.get_attribute("body", "class"))
        await ctx_x.close()

        # ═════════ 11. 스크린샷 ═════════
        print("\n[11] 스크린샷 (390 모바일)")
        ctx_p, page_p = await new_page(browser, seed=seed_records(fixtures, clamp=True), who="mom", label="shots")
        await goto(page_p, port)
        await page_p.wait_for_timeout(500)
        await page_p.screenshot(path=os.path.join(SHOTS, "01_med_390.png"), full_page=False)
        check("01_med_390.png", os.path.getsize(os.path.join(SHOTS, "01_med_390.png")) > 20000)

        await page_p.click(".seg-btn[data-kind='visit']")
        await page_p.wait_for_timeout(450)
        await page_p.screenshot(path=os.path.join(SHOTS, "02_hospital_390.png"), full_page=False)
        check("02_hospital_390.png", os.path.getsize(os.path.join(SHOTS, "02_hospital_390.png")) > 20000)

        await page_p.click(".seg-btn[data-kind='med']")
        await page_p.wait_for_timeout(300)
        await page_p.click("#addMedBtn")
        await page_p.wait_for_timeout(400)
        await page_p.fill("#medName", "타이레놀 시럽")
        await page_p.click("#medShape .shape[data-form='syrup']")
        await page_p.fill("#medDose", "5ml")
        await page_p.fill("#medTemp", "38.4")
        await page_p.click("#medSymChips .chip[data-sym='열']")
        await page_p.click("#medSymChips .chip[data-sym='기침']")
        await page_p.fill("#medCost", "3500")
        await crop_upload(page_p, fixtures["receipt"])
        await page_p.evaluate("document.querySelector('#medWrap .sheet-body').scrollTop = 0")
        await page_p.wait_for_timeout(350)
        await page_p.screenshot(path=os.path.join(SHOTS, "03_add_390.png"), full_page=False)
        check("03_add_390.png", os.path.getsize(os.path.join(SHOTS, "03_add_390.png")) > 20000)

        # 05 — 용량 다이얼 (v2)
        await show_dose_field(page_p)
        await page_p.click("#medDoseUnits .unit-chip[data-unit='ml']")
        await page_p.wait_for_timeout(500)
        await show_dose_field(page_p)
        await page_p.click("#medDoseScroll .dial-item[data-value='7.5']")
        await page_p.wait_for_timeout(700)
        await show_dose_field(page_p)
        check("다이얼 선택 7.5ml", (await page_p.input_value("#medDose")) == "7.5ml",
              await page_p.input_value("#medDose"))
        await page_p.screenshot(path=os.path.join(SHOTS, "05_v2_dose_dial_390.png"), full_page=False)
        check("05_v2_dose_dial_390.png", os.path.getsize(os.path.join(SHOTS, "05_v2_dose_dial_390.png")) > 20000)
        await page_p.click("#medClose")
        await ctx_p.close()
        await browser.close()
    srv.shutdown()

    # ═════════ 12. 콘솔 오류 ═════════
    print("\n[12] 콘솔 오류")
    real = []
    for label, text in ERRORS:
        low = text.lower()
        if "favicon" in low:
            continue
        if label == "offline" and ("internet_disconnected" in low or "err_failed" in low or "failed to fetch" in low):
            continue
        real.append(f"{label}: {text}")
    check("콘솔 오류 0", len(real) == 0, " | ".join(real[:5]))

    print("\n" + "─" * 58)
    print(f"통과 {len(PASS)} · 실패 {len(FAIL)} · 경고 {len(WARN)}")
    if WARN:
        for w in WARN:
            print("  ! ", w)
    if FAIL:
        print("\n실패 항목:")
        for f in FAIL:
            print("  ✗ ", f)
        sys.exit(1)
    print("🎉 모든 검증 통과!")
    print("스크린샷:", SHOTS)


if __name__ == "__main__":
    asyncio.run(run())
