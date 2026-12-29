"""Build the self-contained Super Productivity iframe from the web frontend."""
import json
import sys
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / 'mobile/static'
PLUGIN = ROOT / 'plugin'
manifest = json.loads((ROOT / 'manifest.json').read_text())
version = manifest['version']
page = (WEB / 'index.html').read_text()
js = (WEB / 'app.js').read_text()
css = (WEB / 'style.css').read_text()
entry = 'load();setInterval(tick, 1000);'
assert js.count(entry) == 1 and '</script' not in js.lower()
js = js.replace(entry, '(async()=>{ await startPlugin(); })();')
page = page.replace('<link rel="stylesheet" href="/style.css">', f'<style>\n{css}</style>')
page = page.replace('<script src="/app.js"></script>', f'<script>\n{js}</script>')
assert '<script>' in page and '<style>' in page and f'v{version}' in page
output = PLUGIN / 'index.html'
if '--check' in sys.argv:
    if output.read_text() != page:
        sys.exit('plugin/index.html is stale. Run python3 tools/build.py')
else:
    output.write_text(page)
    archive = ROOT / f"{manifest['id']}-v{version}.zip"
    with ZipFile(archive, 'w') as z:
        for src in [ROOT / 'manifest.json', PLUGIN / 'plugin.js', output, PLUGIN / 'icon.svg']:
            z.writestr(ZipInfo(src.name), src.read_bytes(), compress_type=ZIP_DEFLATED)
    print(archive.name)
