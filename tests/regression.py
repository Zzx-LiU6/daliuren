"""Run with Python, Playwright and Chromium. See README for the command."""

import os
import subprocess
import tempfile
import threading
import unittest
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
BASELINE = '6b0d85b326764f6b3d0c56148e49f047f86f43e4'
CDN = 'https://esm.sh/liuren-ts-lib@3.0.0'
LIBRARY_MODULE = CDN + '/es2022/liuren-ts-lib.mjs'
SAMPLE = '2025-03-20T07:00'
PALACE_IDS = ('displayDiPan', 'displayTianPan', 'displayTianJiang')
LESSON_IDS = ('ke1', 'ke2', 'ke3', 'ke4')
TRANSMISSION_IDS = ('chuChuan', 'zhongChuan', 'moChuan')
TEXT_IDS = ('displayDate', 'displayBazi', 'displayYueJiang', 'displayKong',
            'displayKeTi', *LESSON_IDS, *TRANSMISSION_IDS)


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


class Regression(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        directory = tempfile.TemporaryDirectory()
        cls.addClassCleanup(directory.cleanup)
        assets = Path(directory.name)
        baseline = assets / 'baseline'
        baseline.mkdir()
        for name in ('index.html', 'app.js', 'style.css'):
            (assets / name).write_bytes((ROOT / name).read_bytes())
            (baseline / name).write_bytes(subprocess.check_output(
                ['git', 'show', f'{BASELINE}:{name}'], cwd=ROOT
            ))
        server = ThreadingHTTPServer(('127.0.0.1', 0), partial(QuietHandler, directory=assets))
        cls.addClassCleanup(server.server_close)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        cls.addClassCleanup(server.shutdown)
        cls.url = f'http://127.0.0.1:{server.server_port}'
        playwright = sync_playwright().start()
        cls.addClassCleanup(playwright.stop)
        cls.browser = playwright.chromium.launch(executable_path=os.getenv('R1_CHROMIUM'))
        cls.addClassCleanup(cls.browser.close)

    def page(self, *, timezone='Asia/Shanghai', open_page=True, width=None):
        options = {'timezone_id': timezone}
        if width:
            options.update(viewport={'width': width, 'height': 850},
                           is_mobile=True, has_touch=True)
        page = self.browser.new_page(**options)
        page.set_default_timeout(8_000)
        self.addCleanup(page.context.close)
        if open_page:
            self.ready(page)
        return page

    def ready(self, page, path='/'):
        page.goto(self.url + path)
        expect(page.locator('#loadingStatus')).to_contain_text('加载成功')
        expect(page.locator('#paiPanBtn')).to_be_enabled()

    def chart(self, page, time=SAMPLE, keyboard=False):
        page.locator('#datetimeInput').fill(time)
        if keyboard:
            page.locator('#datetimeInput').press('Enter')
        else:
            page.locator('#paiPanBtn').click()

    def assert_cleared(self, page):
        expect(page.locator('#resultArea')).to_be_hidden()
        expect(page.locator('#outputText')).to_have_value('')
        expect(page.locator('#copyBtn')).to_be_disabled()
        expect(page.locator('#copyBtn')).to_have_text('📋 复制')
        expect(page.locator('#platformInline')).to_be_hidden()
        expect(page.locator('#stepGuideContainer .step-block')).to_have_count(0)

    def assert_clipboard(self, page, *, touch=False):
        page.context.grant_permissions(['clipboard-read', 'clipboard-write'], origin=self.url)
        button = page.locator('#copyBtn')
        (button.tap if touch else button.click)()
        expect(button).to_contain_text('已复制')
        expect(page.locator('#platformInline')).to_be_visible()
        self.assertEqual(page.evaluate('navigator.clipboard.readText()'),
                         page.locator('#outputText').input_value())

    def test_cdn_and_baseline_results(self):
        old = self.page(open_page=False)
        self.ready(old, '/baseline/')
        page = self.page(open_page=False)
        responses = {}
        page.on('response', lambda response: responses.update({response.url: response.status}))
        self.ready(page)
        self.assertEqual(responses.get(CDN), 200)
        self.assertEqual(responses.get(LIBRARY_MODULE), 200)
        for time in (SAMPLE, '2025-03-21T21:00', '2025-06-15T14:30'):
            with self.subTest(time=time):
                self.chart(old, time)
                self.chart(page, time, keyboard=True)
                expect(page.locator('#resultArea')).to_be_visible()
                expect(page.locator('#displayTimeContext')).to_have_text('Asia/Shanghai · UTC+08:00')
                for field in TEXT_IDS:
                    self.assertEqual(page.locator('#' + field).text_content(),
                                     old.locator('#' + field).text_content())
                for field in PALACE_IDS:
                    self.assertEqual(page.locator(f'#{field} span').all_text_contents(),
                                     old.locator(f'#{field} span').all_text_contents())
                guide = page.locator('#stepGuideContainer .step-result')
                expect(guide).to_have_count(7)
                old_guide = old.locator('#stepGuideContainer .step-result')
                self.assertEqual([x.split() for x in guide.all_text_contents()],
                                 [x.split() for x in old_guide.all_text_contents()])
                output = page.locator('#outputText').input_value()
                self.assertIn('时区：Asia/Shanghai · UTC+08:00', output)
                self.assertEqual(output.replace('时区：Asia/Shanghai · UTC+08:00\n', ''),
                                 old.locator('#outputText').input_value())

    def test_cdn_failure_retry(self):
        for blocked_url in (CDN, LIBRARY_MODULE):
            with self.subTest(url=blocked_url):
                page = self.page(open_page=False)
                page.route(blocked_url, lambda route: route.abort())
                page.goto(self.url)
                expect(page.locator('#loadingStatus')).to_have_attribute('data-state', 'failed')
                expect(page.locator('#paiPanBtn')).to_be_disabled()
                page.locator('#datetimeInput').fill(SAMPLE)
                page.locator('#datetimeInput').press('Enter')
                self.assert_cleared(page)
                page.locator('#nowBtn').click()
                expect(page.locator('#toast')).to_contain_text('当前时间')
                page.locator('#resetBtn').click()
                expect(page.locator('#toast')).to_contain_text('已重置')
                page.unroute(blocked_url)
                page.locator('#retryLibraryBtn').click()
                expect(page.locator('#loadingStatus')).to_have_attribute('data-state', 'ready')
                expect(page.locator('#retryLibraryBtn')).to_be_hidden()
                self.chart(page)
                expect(page.locator('#resultArea')).to_be_visible()

    def test_invalidation_error_and_reset(self):
        page = self.page()
        self.chart(page)
        page.locator('#datetimeInput').dispatch_event('change')
        expect(page.locator('#resultArea')).to_be_visible()
        page.locator('#datetimeInput').fill('2025-03-20T08:00')
        self.assert_cleared(page)
        self.chart(page)
        self.chart(page, '')
        expect(page.locator('#toast')).to_contain_text('请选择日期时间')
        self.assert_cleared(page)
        self.chart(page)
        page.locator('#nowBtn').click()
        self.assert_cleared(page)
        self.chart(page)
        self.chart(page, '1582-10-10T12:00')
        expect(page.locator('#toast')).to_contain_text('illegal solar day')
        self.assert_cleared(page)
        self.chart(page)
        page.locator('#viewGuideBtn').click()
        page.locator('#resetBtn').click()
        self.assert_cleared(page)
        self.chart(page)
        expect(page.locator('#viewResultContent')).to_be_visible()
        expect(page.locator('#viewGuideContent')).to_be_hidden()
        page.evaluate("document.getElementById('displayTianPan').remove()")
        page.locator('#paiPanBtn').click()
        expect(page.locator('#toast')).to_contain_text('排盘失败')
        self.assert_cleared(page)
        expect(page.locator('#displayDate')).to_have_text('')

    def test_clipboard_outcomes(self):
        page = self.page()
        self.chart(page)
        self.assert_clipboard(page)
        self.assert_clipboard(page)
        self.chart(page, '2025-03-20T08:00')
        expect(page.locator('#copyBtn')).to_have_class('btn btn-primary')
        expect(page.locator('#platformInline')).to_be_hidden()

        cases = (
            ('rejected then fallback success', "({writeText: () => Promise.reject(new Error('denied'))})",
             'true', True),
            ('no API and false fallback', 'undefined', 'false', False),
            ('rejected and throwing fallback', "({writeText: () => Promise.reject(new Error('denied'))})",
             "(() => { throw new Error('denied'); })()", False),
        )
        for name, clipboard, fallback, success in cases:
            with self.subTest(name=name):
                self.chart(page)
                page.evaluate(f"""() => {{
                    window.copyCommands = [];
                    Object.defineProperty(navigator, 'clipboard', {{ configurable: true, value: {clipboard} }});
                    document.execCommand = command => {{ copyCommands.push(command); return {fallback}; }};
                }}""")
                page.locator('#copyBtn').click()
                expect(page.locator('#toast')).to_contain_text('已复制' if success else '复制失败')
                self.assertEqual(page.evaluate('copyCommands'), ['copy'])
                self.assertEqual(page.locator('#platformInline').is_visible(), success)
                if not success:
                    self.assertTrue(page.locator('#outputText').input_value())
                    expect(page.locator('#copyBtn')).to_be_enabled()

    def test_browser_fallback_writes_the_clipboard(self):
        page = self.page()
        page.context.grant_permissions(['clipboard-read', 'clipboard-write'], origin=self.url)
        page.evaluate("""() => {
            window.readClipboard = navigator.clipboard.readText.bind(navigator.clipboard);
            Object.defineProperty(navigator, 'clipboard', {value: undefined});
        }""")
        self.chart(page)
        page.locator('#copyBtn').click()
        expect(page.locator('#toast')).to_contain_text('已复制')
        self.assertEqual(page.evaluate('readClipboard()'), page.locator('#outputText').input_value())
        page.locator('#datetimeInput').fill('2025-03-21T21:00')
        self.assert_cleared(page)
        expect(page.locator('#toast')).to_be_empty()

    def test_pending_copy_cannot_restore_previous_state(self):
        page = self.page()
        self.chart(page)
        page.evaluate("""() => Object.defineProperty(navigator, 'clipboard', {
            value: {writeText: () => new Promise(resolve => { window.finishCopy = resolve; })}
        })""")
        page.locator('#copyBtn').click()
        expect(page.locator('#copyBtn')).to_be_disabled()
        self.chart(page, '2025-03-21T21:00')
        page.evaluate('finishCopy()')
        expect(page.locator('#copyBtn')).to_have_class('btn btn-primary')
        expect(page.locator('#platformInline')).to_be_hidden()
        expect(page.locator('#toast')).to_contain_text('排盘完成')

    def test_timezone_dst_midnight_and_upstream_rule(self):
        for zone, gap, repeat, offset in (
            ('America/New_York', '2025-03-09T02:30', '2025-11-02T01:30', 'UTC-04:00'),
            ('Australia/Lord_Howe', '2025-10-05T02:15', '2025-04-06T01:45', 'UTC+11:00'),
        ):
            with self.subTest(zone=zone):
                page = self.page(timezone=zone)
                expect(page.locator('#localTimezone')).to_have_text(zone)
                self.chart(page, gap[:11] + '04:00')
                expect(page.locator('#displayTimeContext')).to_contain_text(offset)
                self.assertIn(offset, page.locator('#outputText').input_value())
                for value, error in ((gap, '不存在'), (repeat, '重复出现')):
                    self.chart(page, value)
                    expect(page.locator('#toast')).to_contain_text(error)
                    self.assert_cleared(page)
        page = self.page()
        for time, day_pillar, moon in (
            ('2025-03-19T22:59', '丁亥', '亥'),
            ('2025-03-19T23:59', '戊子', '亥'),
            ('2025-03-20T00:00', '戊子', '戌'),
            ('2025-03-20T17:02', '戊子', '戌'),
        ):
            with self.subTest(time=time):
                self.chart(page, time)
                self.assertEqual(page.locator('#displayBazi').inner_text().split()[2], day_pillar)
                expect(page.locator('#displayYueJiang')).to_have_text(moon)
        expect(page.locator('#timeRules')).to_contain_text('未细分到交节时刻')

    def test_palace_keys_text_escaping_and_missing_data(self):
        page = self.page(open_page=False)
        literal = """<b data-r1-probe>测试 & "引号" '</b>"""
        page.route(CDN, lambda route: route.fulfill(
            content_type='application/javascript',
            headers={'Access-Control-Allow-Origin': '*'},
            body=f"""
                import {{ getLiuRenByDate as original }} from {LIBRARY_MODULE!r};
                export function getLiuRenByDate(date) {{
                    const result = original(date);
                    for (const table of [
                        result.tianDiPan, result.yinYangGuiRen
                    ]) {{
                        for (const key of Object.keys(table)) {{
                            table[key] = Object.fromEntries(Object.entries(table[key]).reverse());
                        }}
                    }}
                    result.dunGan = Object.fromEntries(Object.entries(result.dunGan).reverse());
                    result.shenSha[0].name = {literal!r};
                    result.tianDiPan.tianJiang.zi = {literal!r};
                    result.dateInfo.yuejiang = {literal!r};
                    if (date.getHours() === 8) delete result.tianDiPan.tianPan.zi;
                    if (date.getHours() === 9) result.siKe.ke1.pop();
                    return result;
                }}
            """,
        ))
        self.ready(page)
        self.chart(page)
        expect(page.locator('#resultArea')).to_be_visible()
        expect(page.locator('[data-r1-probe]')).to_have_count(0)
        expect(page.locator('#displayYueJiang')).to_have_text(literal)
        expect(page.locator('#displayTianJiang span').first).to_have_text(literal)
        expect(page.locator('#displayShenSha .shensha-name').first).to_have_text(literal)
        self.assertEqual(page.locator('#displayDiPan span').all_text_contents(), list('子丑寅卯辰巳午未申酉戌亥'))
        self.assertEqual(page.locator('#displayTianPan span').all_text_contents(), list('午未申酉戌亥子丑寅卯辰巳'))
        page.locator('#viewGuideBtn').click()
        guide = page.locator('#stepGuideContainer')
        expect(guide).to_contain_text(literal)
        expect(guide).to_contain_text('子: 戊、丑: 己')
        expect(guide).to_contain_text('阴贵人：天后、贵人')
        expect(guide).to_contain_text('阳贵人：白虎、天空')
        self.assertIn(literal, page.locator('#outputText').input_value())
        for time, error in (('2025-03-20T08:00', '天盘的子宫'), ('2025-03-20T09:00', '第一课')):
            self.chart(page, time)
            expect(page.locator('#toast')).to_contain_text(error)
            self.assert_cleared(page)

    def test_mobile_and_desktop_layout_and_interaction(self):
        for width in (320, 375, 390, 1280):
            with self.subTest(width=width):
                mobile = width < 600
                page = self.page(width=width if mobile else None)
                if not mobile:
                    page.set_viewport_size({'width': width, 'height': 900})
                page.locator('#datetimeInput').fill(SAMPLE)
                def activate(selector):
                    button = page.locator(selector)
                    (button.tap if mobile else button.click)()

                activate('#paiPanBtn')
                expect(page.locator('#resultArea')).to_be_visible()
                activate('#viewGuideBtn')
                expect(page.locator('#viewGuideContent')).to_be_visible()
                activate('#viewResultBtn')
                expect(page.locator('#viewResultContent')).to_be_visible()
                self.assert_clipboard(page, touch=mobile)
                self.assertEqual(page.evaluate('document.documentElement.scrollWidth'), width)
                expect(page.locator('#platformInline button')).to_have_count(4)
                fits = page.locator('#platformInline button').evaluate_all("""buttons => buttons.every(button => {
                    const range = document.createRange();
                    range.selectNodeContents(button);
                    const text = range.getBoundingClientRect();
                    const bounds = button.getBoundingClientRect();
                    return text.left >= bounds.left && text.right <= bounds.right;
                })""")
                self.assertTrue(fits)
                activate('#resetBtn')
                self.assert_cleared(page)

    def test_documented_rules_and_footer(self):
        page = self.page()
        footer = page.locator('.footer-credit')
        expect(footer).to_have_text('Made by LiU')
        expect(footer).to_have_css('font-size', '11px')
        expect(footer).to_have_css('margin-top', '8px')
        expect(footer.locator('span')).to_have_css('font-weight', '600')
        expect(footer.locator('span')).to_have_css('color', 'rgb(88, 166, 255)')
        expect(footer.locator('a')).to_have_count(0)
        self.assertEqual(page.locator('.input-row input').count(), 1)
        readme = (ROOT / 'README.md').read_text()
        for text in ('点击「排盘」', '晚子时', '精确交节时刻', '2025 年 3 月 20 日 00:00',
                     'Apache-2.0', 'MIT', '6tail', 'python3 -m http.server', '通过外部 CDN'):
            self.assertIn(text, readme)


if __name__ == '__main__':
    unittest.main(verbosity=2)
