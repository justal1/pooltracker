#!/usr/bin/env python3
"""Unpack a PocketBilliards problem report (.zip) for offline replay.

  python3 tools/unpack_report.py report.zip outdir

Writes outdir/f0000.jpg ... (the exact frames the vision saw), outdir/meta.json, and prints the note, the table setup, what the app
believed at the flagged moment, and the average frame rate to replay at. Nothing here needs network access.
"""
import json, sys, zipfile, pathlib

def main(zpath, out):
    out = pathlib.Path(out); out.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(zpath) as z:
        meta = json.loads(z.read('meta.json'))
        for n in z.namelist():
            if n.startswith('frames/') and n.endswith('.jpg'):
                (out / pathlib.Path(n).name).write_bytes(z.read(n))
    (out / 'meta.json').write_text(json.dumps(meta, indent=1))
    fr = meta['frames']; dur = fr[-1]['t'] - fr[0]['t'] if len(fr) > 1 else 0
    fps = (len(fr) - 1) / dur if dur > 0 else 12
    print(f"app {meta.get('app')}  mode {meta.get('mode')}  table {meta.get('table')}  frames {len(fr)} ({dur:.1f}s, {fps:.2f} fps)  image {meta.get('imgW')}x{meta.get('imgH')}")
    print('note:', meta.get('note') or '(none)')
    print('quad:', meta.get('quad'), ' cushion:', meta.get('cushion'))
    print('banner:', meta.get('banner'))
    flag = meta.get('flagAt')
    near = min(fr, key=lambda f: abs(f['t'] - flag)) if flag is not None else fr[-1]
    print(f"believed at the flag (t={near['t']}s): " + ' '.join(f"{t[0]}{t[3]}@({t[1]:.2f},{t[2]:.2f})" + ('?' if t[6] else '') for t in near['s']['tr']))
    print(f"replay: dir={out} fps={fps:.2f} table={meta.get('table')}")
    for l in meta.get('log', [])[-12:]:
        print(f"  {l['t']:.1f}s {l['text']}")

if __name__ == '__main__':
    if len(sys.argv) != 3: sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
