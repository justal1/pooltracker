#!/usr/bin/env python3
"""Adapter for the app's own detector: python3 run_app.py <served gt.html base url> <frames dir> out.json frame,frame,...
Needs headless Chrome and a static server for the page + frames (see the session notes)."""
import json, re, subprocess, sys, tempfile
base, fdir, out, frames = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
CH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
pr = subprocess.run([CH, "--headless=new", "--disable-gpu", "--user-data-dir=" + tempfile.mkdtemp(), "--virtual-time-budget=40000", "--window-size=1400,600", "--dump-dom", f"{base}/gt.html?dir={fdir}&cw=1920&ch=1080&fl={frames}"], capture_output=True, text=True, timeout=300)
m = re.search(r'<pre id="o"[^>]*>(.*?)</pre>', pr.stdout, re.S)
r = json.loads(m.group(1).replace('&quot;', '"').replace('&amp;', '&'))
cm = {'W': 'W', 'R': 'R', 'Y': 'Y', 'B': 'K'}
json.dump({f: [{'px': b['px'], 'py': b['py'], 'cls': cm[b['cls']], 'weak': b['weak']} for b in ds] for f, ds in r.items()}, open(out, 'w'))
