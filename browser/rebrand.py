"""Turn a stock Chromium build into CraftOpenLite.

Only the product name and the product logo change. Every Chromium page
(settings, history, downloads, bookmarks, new tab, about) stays Chromium's own.

usage: python3 rebrand.py <chrome-linux dir> <logo.png> <output dir>
"""
import os
import shutil
import subprocess
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import pak  # noqa: E402

NAME = 'CraftOpenLite'

# Product logo resources in a Chromium 160 Linux build, found by matching
# every packed image against product_logo_48.png.
LOGOS = {
    'resources.pak': {11150: 64, 11151: 128, 11152: 256, 11185: 16, 11186: 24, 11187: 64, 11188: 128},
    'chrome_100_percent.pak': {11278: 32, 37226: 16},
    'chrome_200_percent.pak': {11278: 64, 37226: 32},
}


# images/product-logo.svg of the intro and welcome WebUI pages.
SVG_LOGOS = [11154]


def png(logo, size, tmp):
    out = os.path.join(tmp, f'logo-{size}.png')
    if not os.path.exists(out):
        subprocess.run(['convert', logo, '-resize', f'{size}x{size}', '-strip', out], check=True)
    return open(out, 'rb').read()


def rebrand_strings(path):
    encoding, res, aliases = pak.read(path)
    codec = 'utf-16le' if encoding == 2 else 'utf-8'
    changed = 0
    for rid, data in res.items():
        try:
            text = data.decode(codec)
        except UnicodeDecodeError:
            continue
        if 'Chromium' in text:
            res[rid] = text.replace('Chromium', NAME).encode(codec)
            changed += 1
    pak.write(path, encoding, res, aliases)
    return changed


def main(src, logo, out):
    if os.path.exists(out):
        shutil.rmtree(out)
    shutil.copytree(src, out, symlinks=True)
    total = 0
    loc = os.path.join(out, 'locales')
    for name in sorted(os.listdir(loc)):
        if name.endswith('.pak'):
            total += rebrand_strings(os.path.join(loc, name))
    with tempfile.TemporaryDirectory() as tmp:
        for pack, logos in LOGOS.items():
            path = os.path.join(out, pack)
            encoding, res, aliases = pak.read(path)
            for rid, size in logos.items():
                if rid in res and res[rid][:4] == b'\x89PNG':
                    res[rid] = png(logo, size, tmp)
            pak.write(path, encoding, res, aliases)
        open(os.path.join(out, 'product_logo_48.png'), 'wb').write(png(logo, 48, tmp))
    # The vector product logo used by chrome://intro and the welcome pages.
    svg = os.path.join(os.path.dirname(os.path.abspath(logo)), 'logo.svg')
    if os.path.exists(svg):
        path = os.path.join(out, 'resources.pak')
        encoding, res, aliases = pak.read(path)
        for rid in SVG_LOGOS:
            if rid in res:
                res[rid] = open(svg, 'rb').read()
        pak.write(path, encoding, res, aliases)
    print(f'{NAME}: {total} strings renamed, logos replaced in {out}')


if __name__ == '__main__':
    main(*sys.argv[1:4])
