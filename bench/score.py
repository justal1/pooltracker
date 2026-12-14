#!/usr/bin/env python3
"""Score a detector against hand labels: python3 score.py gt_real1.json dets.json
dets.json: {"<frame>": [{"px":..,"py":..,"cls":"R|Y|W|K"}, ...]}  (cls W is accepted for a P label, as is Y)."""
import json, sys, math
gt = json.load(open(sys.argv[1]))['frames']; dets = json.load(open(sys.argv[2]))
ok = lambda lab, c: c == 'U' or (lab == 'P' and c in 'YW') or lab == c
tot = {'balls': 0, 'matched': 0, 'class_ok': 0, 'missed': 0, 'false_pos': 0}; wrong = []
for fr, labels in gt.items():
    ds = [d for d in dets.get(fr, []) if not d.get('weak')]; used = set()
    for x, y, lab in labels:
        best, bd = None, 14
        for i, d in enumerate(ds):
            e = math.hypot(d['px'] - x, d['py'] - y)
            if e < bd and i not in used: best, bd = i, e
        if lab == 'X':
            if best is not None: tot['false_pos'] += 1; used.add(best)
            continue
        tot['balls'] += 1
        if best is None: tot['missed'] += 1; continue
        used.add(best); tot['matched'] += 1
        if ok(lab, ds[best]['cls']): tot['class_ok'] += 1
        else: wrong.append((fr, (x, y), lab, ds[best]['cls']))
    tot['false_pos'] += len([i for i in range(len(ds)) if i not in used and not any(math.hypot(ds[i]['px'] - x, ds[i]['py'] - y) < 14 for x, y, _ in labels)])
print(tot, 'class accuracy %.0f%%' % (100 * tot['class_ok'] / max(1, tot['matched'])))
for w in wrong: print('  wrong', w)
