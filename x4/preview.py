"""Run the X4 Pro app off the device and paint what it draws, at the reader's 480 x 800.

The app's Lua runs under Lua 5.5 (the `lupa` package) against a stand-in for the firmware's
host: fonts that measure with a real typeface, storage in memory, a network that answers with
the counts given, and a `g` that records every draw call for PIL to paint. Checks, then writes
x4/dist/preview-app.png and preview-lock.png.

  pip install lupa pillow
  python -I x4/preview.py [progress.json]     # default: made-up counts for this year
"""
import datetime, io, json, os, random, subprocess, sys, tempfile

from lupa import lua55
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.join(HERE, 'progress')
OUT = os.path.join(HERE, 'dist')
W, H = 480, 800
SIZES = {'small': 17, 'medium': 20, 'large': 26}
LINE = {'small': 20, 'medium': 24, 'large': 30}
FONT = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'
_fonts = {}
IMAGES = {}


def font(name):
    if name not in _fonts:
        _fonts[name] = ImageFont.truetype(FONT, SIZES[name])
    return _fonts[name]


def sample(today):
    rnd = random.Random(7)
    days = {}
    d = today - datetime.timedelta(days=399)
    while d <= today:
        if rnd.random() < 0.55:
            days[d.isoformat()] = rnd.choice([120, 300, 420, 640, 800, 1250, 1600, 2300, 3100])
        d += datetime.timedelta(days=1)
    for k in range(5):
        days[(today - datetime.timedelta(days=k)).isoformat()] = 700 + 100 * k
    words = sum(v for k, v in days.items() if k.startswith(str(today.year)))
    return {'today': today.isoformat(), 'year': today.year, 'tz': 'America/New_York', 'words': words,
            'readings': 14, 'essays': 3, 'videos': 1, 'steps': [0, 250, 500, 1000, 2000], 'days': days}


HOST = r'''
local py = ...
rec = {}
__TEST = {}
local function fontobj(name, lh)
  return { name = name, line_height = lh, ascent = lh - 4,
           measure = function(self, s) return py.measure(name, s) end }
end
ctx = {
  fonts = { small = fontobj('small', 20), medium = fontobj('medium', 24), large = fontobj('large', 30) },
  storage = {
    files = {},
    read = function(self, n) local v = self.files[n]; if v == nil then return nil, 'not_found' end; return v end,
    write = function(self, n, s) self.files[n] = s; return true end,
  },
  json = { decode = function(self, s) return py.decode(s) end },
  image = { decode = function(self, bytes)      -- as hex: lupa hands Python text, not bytes
    return py.decode_image((bytes:gsub('.', function(ch) return string.format('%02x', ch:byte()) end)))
  end },
  clock = { now = function(self) return py.clock() end },
  net = {
    keep_wifi = function(self, ms) end,
    request = function(self, opts, fn) py.requests[#py.requests + 1] = { opts = opts, fn = fn }; return {} end,
  },
  lockscreen = { def = false,
    is_default = function(self) return self.def end,
    set_default = function(self) self.def = true end,
    clear_default = function(self) self.def = false end },
  lock = { done_called = false, done = function(self) self.done_called = true end, set_interval = function(self, s) self.iv = s end },
  widget = { publish = function(self, id, snap) py.widget = { id = id, snap = snap }; return true end,
             sizes = function(self) return { ['1x1'] = true, ['2x1'] = true, ['2x2'] = true } end },
  invalidate = function(self) py.invalidated = true end,
}
function storage_hex()
  local out = {}
  for k, v in pairs(ctx.storage.files) do out[k] = (v:gsub('.', function(ch) return string.format('%02x', ch:byte()) end)) end
  return out
end
function storage_load(k, hex)
  ctx.storage.files[k] = (hex:gsub('..', function(h) return string.char(tonumber(h, 16)) end))
end
local function recorder()
  local g = {}
  for _, k in ipairs({ 'clear', 'rect', 'line', 'text', 'image' }) do
    g[k] = function(self, ...) rec[#rec + 1] = table.pack(k, ...) end
  end
  return g
end
G = recorder()
'''


class Host:
    def __init__(self, lua, data, now):
        self.lua, self.data, self.now = lua, data, now
        self.requests = lua.table()
        self.widget = None
        self.invalidated = False

    def decode_image(self, bytes_):
        im = Image.open(io.BytesIO(bytes.fromhex(bytes_))).convert('L')
        key = len(IMAGES)
        IMAGES[key] = im
        return self.lua.table_from({'width': im.size[0], 'height': im.size[1], 'key': key,
                                    'release': lambda *a: None})

    def measure(self, name, s):
        return int(round(font(name).getlength(str(s))))

    def decode(self, s):
        return to_lua(self.lua, json.loads(s))

    def clock(self):
        n = self.now
        epoch = int(n.timestamp())
        local = epoch + int(n.utcoffset().total_seconds())
        return self.lua.table_from({'valid': True, 'year': n.year, 'month': n.month, 'day': n.day,
                                    'hour': n.hour, 'minute': n.minute, 'second': n.second,
                                    'epoch_sec': epoch, 'local_sec': local})


def to_lua(lua, v):
    if isinstance(v, dict):
        return lua.table_from({k: to_lua(lua, x) for k, x in v.items()})
    if isinstance(v, list):
        return lua.table_from([to_lua(lua, x) for x in v])
    return v


def runtime(entry, data, now, store=False):
    lua = lua55.LuaRuntime(unpack_returned_tuples=True)
    assert lua.eval('_VERSION') == 'Lua 5.5', lua.eval('_VERSION')
    host = Host(lua, data, now)
    lua.execute(HOST, host)
    src = open(os.path.join(APP, entry), encoding='utf-8').read()
    if store:   # as export.py builds it for Xteink's store: no widget, no lock-screen network
        import re
        src = re.sub(r'^[ \t]*-- store: cut.*?^[ \t]*-- store: end[^\n]*\n', '', src, flags=re.M | re.S)
        lua.execute('ctx.net = nil; ctx.lock = nil; ctx.widget = nil')
    lua.execute(src)
    return lua, host


def answer(lua, host, body, status=200, png=None):
    """Answer the counts request, then each picture's that follows it (png: view -> bytes)."""
    reqs = list(host.requests.values())
    assert reqs, 'the app asked nothing'
    req = reqs[-1]
    assert req.opts.url.endswith('/api/progress?tz=auto'), req.opts.url
    host.requests = lua.table()
    req.fn(lua.globals().ctx, lua.table_from({'status': status, 'body': body}))
    asked = []
    while True:
        reqs = list(host.requests.values())
        if not reqs:
            break
        host.requests = lua.table()
        url = reqs[-1].opts.url
        assert '/api/progress.png?tz=auto' in url, url
        view = url.split('&view=')[1] if '&view=' in url else 'screen'
        asked.append(view)
        pic = (png or {}).get(view)
        reqs[-1].fn(lua.globals().ctx, lua.table_from({'status': 200 if pic else 502, 'body': pic or 'no'}))
    if status < 400:
        assert 'screen' in asked, asked
    return asked


def render_png(data, view='screen'):
    with tempfile.TemporaryDirectory() as d:
        src, out = os.path.join(d, 'p.json'), os.path.join(d, 'p.png')
        json.dump(data, open(src, 'w'))
        subprocess.run(['node', os.path.join(HERE, 'render.mjs'), src, out, view], check=True)
        return open(out, 'rb').read()


def paint(lua, path):
    im = Image.new('L', (W, H), 255)
    d = ImageDraw.Draw(im)
    n = 0
    for call in lua.globals().rec.values():
        args = [call[i] for i in range(1, call.n + 1)]
        op = args[0]
        n += 1
        if op == 'clear':
            d.rectangle([0, 0, W, H], fill=255)
        elif op == 'rect':
            x, y, w, h = args[1:5]
            opts = args[5] if len(args) > 5 else None
            if opts is not None and opts['fill']:
                d.rectangle([x, y, x + w - 1, y + h - 1], fill=0)
            else:
                d.rectangle([x, y, x + w - 1, y + h - 1], outline=0)
        elif op == 'line':
            d.line(args[1:5], fill=0)
        elif op == 'image':
            img, x, y = args[1], args[2], args[3]
            im.paste(IMAGES[img['key']], (x, y))
        elif op == 'text':
            x, y, s = args[1:4]
            opts = args[4] if len(args) > 4 else None
            f = opts['font'] if opts is not None else None
            name = f['name'] if f is not None else 'medium'
            d.text((x, y + (LINE[name] - SIZES[name]) // 2), str(s), font=font(name), fill=0)
    im.save(path)
    return n


# the Desk widget's cells, as the layouts' own coordinates suggest (the firmware does not say)
WIDGET_PX = {'1x1': (212, 212), '2x1': (440, 204), '2x2': (440, 440)}
STYLE = {'label': 24, 'caption': 17}


def paint_widgets(snap):
    """Each layout filled with the snapshot, as the reader would draw it: one picture each, and all
    three on one sheet (dist/widgets.png)."""
    shots = {}
    for size, (w, h) in WIDGET_PX.items():
        lay = json.load(open(os.path.join(APP, f'writing_{size}.json')))
        assert len(lay['nodes']) <= 48 and len(json.dumps(lay)) <= 8192
        im = Image.new('L', (w, h), 255)
        d = ImageDraw.Draw(im)
        d.rounded_rectangle([1, 1, w - 2, h - 2], radius=12, outline=0, width=2)
        for n in lay['nodes']:
            assert n['x'] + n['w'] <= w and n['y'] + n['h'] <= h, (size, n)
            if n['type'] == 'image':
                img = snap['images'][n['value']]
                assert img is not None, f'{size}: no picture {n["value"]}'
                pic = IMAGES[img['key']]
                assert pic.size == (n['w'], n['h']), (size, pic.size, n)
                im.paste(pic, (n['x'], n['y']))
            elif n['type'] == 'text':
                s = str(snap[n['field']])
                f = ImageFont.truetype(FONT, STYLE[n['style']])
                assert f.getlength(s) <= n['w'] + 2, f'{size}: {n["field"]} {s!r} is wider than its box'
                d.text((n['x'], n['y']), s, font=f, fill=0)
        shots[size] = im
        im.save(os.path.join(OUT, f'widget-{size}.png'))
    sheet = Image.new('L', (440 + 212 + 60, 212 + 440 + 60), 236)
    sheet.paste(shots['1x1'], (20, 20))
    sheet.paste(shots['2x1'], (20 + 212 + 20, 28))
    sheet.paste(shots['2x2'], (20, 20 + 212 + 20))
    sheet.save(os.path.join(OUT, 'widgets.png'))


def main():
    tz = datetime.timezone(datetime.timedelta(hours=-5))
    now = datetime.datetime(2026, 12, 31, 17, 40, tzinfo=tz)
    data = json.load(open(sys.argv[1])) if len(sys.argv) > 1 else sample(now.date())
    body = json.dumps(data)
    os.makedirs(OUT, exist_ok=True)
    png = {v: render_png(data, v) for v in ('screen', '1x1', '2x1', '2x2')}

    # the app: nothing saved yet, so it asks; the answer draws the grid
    lua, host = runtime('index.lua', data, now)
    g = lua.globals()
    g.on_load(g.ctx)
    answer(lua, host, body, png=png)
    assert host.invalidated
    g.on_draw(g.ctx, g.G)
    n = paint(lua, os.path.join(OUT, 'preview-app.png'))
    assert n < 900, f'{n} draw calls: the host draws about 1024 a screen'
    texts = [c[4] for c in g.rec.values() if c[1] == 'text']
    assert any(c[1] == 'image' for c in g.rec.values()), 'the picture was not drawn'
    assert host.widget is not None and host.widget['id'] == 'writing', 'widget not published'
    assert host.widget['snap']['note'] == '', 'a picture was missing'
    assert 'Desk widget ready: 1x1 2x1 2x2' in str(lua.eval('__TEST.api.status()')), 'desk status not shown'
    paint_widgets(host.widget['snap'])
    print('app draw calls:', n)

    # a tap on "Use as lock screen" sets it
    g.on_input(g.ctx, lua.table_from({'type': 'pointer', 'phase': 'up', 'x': 360, 'y': 750}))
    assert g.ctx.lockscreen['def'] is True

    # a failed answer keeps the saved grid and says so
    g.on_input(g.ctx, lua.table_from({'type': 'pointer', 'phase': 'up', 'x': 100, 'y': 750}))
    answer(lua, host, 'oops', 502)
    g.rec = lua.table()
    g.on_draw(g.ctx, g.G)
    texts = [c[4] for c in g.rec.values() if c[1] == 'text']
    assert any('Could not update' in str(t) for t in texts), texts
    assert any(c[1] == 'image' for c in g.rec.values())

    # the lock screen: the saved counts are fresh, so it draws at once and ends the session
    files = dict(g.storage_hex().items())
    lua2, host2 = runtime('lockscreen.lua', data, now)
    g2 = lua2.globals()
    for k, v in files.items():
        g2.storage_load(k, v)
    g2.on_load()
    assert not list(host2.requests.values()), 'fresh counts fetched again'
    g2.on_draw(g2.ctx, g2.G)
    assert g2.ctx.lock.done_called
    n = paint(lua2, os.path.join(OUT, 'preview-lock.png'))
    print('lock draw calls:', n)

    # an hour later it asks first, and ends the session only after the answer
    lua3, host3 = runtime('lockscreen.lua', data, now + datetime.timedelta(hours=2))
    g3 = lua3.globals()
    for k, v in files.items():
        g3.storage_load(k, v)
    g3.on_load()
    assert list(host3.requests.values()), 'stale counts not fetched'
    g3.on_draw(g3.ctx, g3.G)
    assert not g3.ctx.lock.done_called
    answer(lua3, host3, body, png=png)
    g3.on_draw(g3.ctx, g3.G)
    assert g3.ctx.lock.done_called
    assert g3.ctx.lock.iv == 3600

    # the store build's lock screen: stale counts are drawn as they are, nothing asked
    lua4, host4 = runtime('lockscreen.lua', data, now + datetime.timedelta(hours=2), store=True)
    g4 = lua4.globals()
    for k, v in files.items():
        g4.storage_load(k, v)
    g4.on_load()
    g4.on_draw(g4.ctx, g4.G)
    texts = [c[4] for c in g4.rec.values() if c[1] == 'text']
    assert any(c[1] == 'image' for c in g4.rec.values()) and any(str(t).startswith('Updated') for t in texts), texts
    assert not any('error' in str(t) for t in texts), texts

    # New Year's Day before Marginalia answers: the new year, empty, not last year's totals
    lua5, host5 = runtime('lockscreen.lua', data, now + datetime.timedelta(hours=8))
    g5 = lua5.globals()
    for k, v in files.items():
        g5.storage_load(k, v)
    g5.on_draw(g5.ctx, g5.G)
    texts = [c[4] for c in g5.rec.values() if c[1] == 'text']
    assert 'Words written in 2027' in texts and '0 readings    0 essays    0 videos' in texts, texts

    # dates: the Lua calendar against Python's, every day for 60 years
    P = g.__TEST.api.P
    base = datetime.date(1970, 1, 1)
    for k in range(0, 365 * 60, 1):
        dd = base + datetime.timedelta(days=k)
        assert P.day(dd.year, dd.month, dd.day) == k
        assert P.iso(k) == dd.isoformat()
        assert P.monday(k) == k - dd.weekday()
    assert P.num(186432) == '186,432' and P.num(999) == '999' and P.num(1000) == '1,000'
    print('ok: wrote', os.path.join(OUT, 'preview-app.png'), 'and preview-lock.png')


if __name__ == '__main__':
    main()
