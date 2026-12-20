# Builds the iPhone app into ./dist from ./src. Run: python3 build.py
import os, shutil, time
here = os.path.dirname(os.path.abspath(__file__))
src, dist = os.path.join(here, 'src'), os.path.join(here, 'dist')
os.makedirs(dist, exist_ok=True)
core = open(os.path.join(src, 'sync-core.js'), encoding='utf-8').read()
html = open(os.path.join(src, 'app.html'), encoding='utf-8').read().replace('/*SYNC_CORE*/', core)
ver = time.strftime('%Y%m%d%H%M%S')
html = html.replace('__VERSION__', ver)
open(os.path.join(dist, 'index.html'), 'w', encoding='utf-8').write(html)
sw = open(os.path.join(src, 'sw.js'), encoding='utf-8').read().replace('__VERSION__', ver)
open(os.path.join(dist, 'sw.js'), 'w', encoding='utf-8').write(sw)
for f in [f for f in ['manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png'] if os.path.exists(os.path.join(src, f))]:
    shutil.copy(os.path.join(src, f), os.path.join(dist, f))
print('built', ver)
