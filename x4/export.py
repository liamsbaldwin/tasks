"""Build the X4 Pro app, two ways. x4/dist/marginalia.xtapp is the SD card package: copy it to
the card, install it from All Files. It is encrypted for the public key the community read out of
XT Licorice (unofficial; tools/xtpack.py, MIT, from omer-faruq-xteink/touch-licorice-apps), and
carries everything: the lock screen that fetches hourly and the Desk widget.

And for Xteink's own XTApp Studio (https://xtapp-ai.xteink.cc): bundle its Lua
(x4/bundle.mjs), check it off the device (x4/preview.py), and write x4/dist/marginalia-studio.zip,
a Studio project backup. In Studio: More (...) > Import backup, then install it on the reader the
way Studio offers (its install code). `npm run bundle` copies the zip to the site as
/x4/marginalia-studio.zip. Also writes x4/dist/marginalia.sources, the hashes of what went in, so
test/x4.test.js can tell a zip that is behind its sources.

The backup format ("xtapp-studio-project-archive" v1) is as the MIT-licensed
omer-faruq-xteink/touch-licorice-apps project documents it in tools/store_export.py:

    xtapp-studio/project.json   name, device, manifest, asset list, source list
    project-files/<path>        manifest.json, index.lua, lockscreen.lua
    assets/xic/icon.xic         the icon, 88x88, 1 bpp;  assets/raw/icon.png  the same as PNG
    presentation/store_icon.png the icon at 512x512

The store's API is narrower than the sideloaded one: no widgets, and a lock screen with no network.
Code between "-- store: cut" and "-- store: end" is left out of this build.

  pip install lupa pillow cryptography
  python -I x4/export.py
"""
import hashlib, io, json, os, re, struct, subprocess, sys, zipfile

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.join(HERE, 'progress')
DIST = os.path.join(HERE, 'dist')
ZIP = os.path.join(DIST, 'marginalia-studio.zip')

# what the zip is made of; test/x4.test.js hashes the same list
SOURCES = ['manifest.json', 'src/grid.lua', 'src/app.lua', 'src/lock.lua', 'icon.png', 'writing_1x1.json', 'writing_2x1.json', 'writing_2x2.json']
XTAPP = os.path.join(DIST, 'marginalia.xtapp')
STORE_API = '2.8'      # 2.4 net:keep_wifi, 2.8 lockscreen:clear_default
STORE_CUT = re.compile(r'^[ \t]*-- store: cut.*?^[ \t]*-- store: end[^\n]*\n', re.M | re.S)
FIELDS = ('api', 'app_id', 'display_name', 'version', 'author', 'description', 'entry', 'requires',
          'permissions', 'lockscreen')
# a fixed time, so the same sources make the same zip
STAMP = (2026, 12, 31, 0, 0, 0)


def xic_1bpp(img):
    """An image as the firmware's XIC: a 24-byte header, then rows of 1 bit a pixel, MSB first,
    a set bit black (docs/firmware-notes.md in touch-licorice-apps)."""
    img = img.convert('1')
    w, h = img.size
    stride = (w + 7) // 8
    px = img.load()
    rows = bytearray(stride * h)
    for y in range(h):
        for x in range(w):
            if px[x, y] == 0:
                rows[y * stride + x // 8] |= 0x80 >> (x % 8)
    head = bytearray(24)
    head[0:4] = b'XIC\0'
    struct.pack_into('<HHBBBB', head, 4, w, h, 1, 1, 1, 0)
    struct.pack_into('<I', head, 16, len(rows))
    return bytes(head) + bytes(rows)


def png(img):
    buf = io.BytesIO()
    img.save(buf, 'PNG')
    return buf.getvalue()


def manifest():
    src = json.load(open(os.path.join(APP, 'manifest.json'), encoding='utf-8'))
    m = {k: src[k] for k in FIELDS if k in src}
    m['api'] = STORE_API
    m['app_icon_s'] = 'icon'
    m['requires'] = sorted(set(m.get('requires', [])) | {'pointer'})
    m['lockscreen'] = {k: src['lockscreen'][k] for k in ('entry', 'interval_sec')}
    return m


def main():
    subprocess.run(['node', os.path.join(HERE, 'bundle.mjs')], check=True)
    subprocess.run([sys.executable, '-I', os.path.join(HERE, 'preview.py')], check=True)
    man = manifest()
    sources = {'manifest.json': json.dumps(man, indent=2, ensure_ascii=False) + '\n'}
    for fn in ('index.lua', 'lockscreen.lua'):
        lua = STORE_CUT.sub('', open(os.path.join(APP, fn), encoding='utf-8').read())
        code = '\n'.join(l.split('--')[0] for l in lua.splitlines())        # comments aside
        assert 'ctx.widget' not in code and 'ctx.lock:' not in code, fn
        sources[fn] = lua
    master = Image.open(os.path.join(APP, 'icon.png')).convert('L')
    icon = master.resize((88, 88), Image.NEAREST).point(lambda v: 0 if v < 128 else 255).convert('1')
    store_icon = Image.new('L', (512, 512), 255)
    store_icon.paste(master.resize((420, 420), Image.NEAREST), (46, 46))
    meta = {'format': 'xtapp-studio-project-archive', 'version': 1,
            'project': {'sourceProjectId': '', 'name': man['display_name'], 'device': 'x4_pro',
                        'manifest': man, 'assetRefs': {'icon': {}}, 'folders': [],
                        'presentation': {'storeCover': None,
                                         'storeIcon': {'key': 'store_icon', 'mime': 'image/png', 'width': 512,
                                                       'height': 512, 'path': 'presentation/store_icon.png'}}},
            'sourceFiles': sorted(sources),
            'assets': [{'key': 'icon', 'width': 88, 'height': 88, 'bpp': 1, 'contentHash': '', 'process': {},
                        'xicPath': 'assets/xic/icon.xic', 'rawPath': 'assets/raw/icon.png',
                        'rawType': 'image/png', 'xicType': 'application/x-xic'}],
            'exportedAt': '2026-12-31T00:00:00+00:00'}
    files = {'xtapp-studio/project.json': (json.dumps(meta, indent=2, ensure_ascii=False) + '\n').encode(),
             'presentation/store_icon.png': png(store_icon),
             'assets/xic/icon.xic': xic_1bpp(icon), 'assets/raw/icon.png': png(icon)}
    files.update({'project-files/' + p: s.encode('utf-8') for p, s in sources.items()})
    os.makedirs(DIST, exist_ok=True)
    with zipfile.ZipFile(ZIP, 'w', zipfile.ZIP_DEFLATED) as z:
        for name in sorted(files):
            z.writestr(zipfile.ZipInfo(name, STAMP), files[name], zipfile.ZIP_DEFLATED)
    # the SD card package: the whole app, lock screen fetching and Desk widget included
    sys.path.insert(0, os.path.join(HERE, 'tools'))
    import xtpack
    xtpack.pack(APP, XTAPP)
    hashes = {n: hashlib.sha256(open(os.path.join(APP, n), 'rb').read()).hexdigest() for n in SOURCES}
    with open(os.path.join(DIST, 'marginalia.sources'), 'w') as f:
        json.dump(hashes, f, indent=2, sort_keys=True)
        f.write('\n')
    print(f'wrote {ZIP} ({os.path.getsize(ZIP)} bytes): ' + ', '.join(sorted(files)))


if __name__ == '__main__':
    main()
