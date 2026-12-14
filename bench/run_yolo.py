#!/usr/bin/env python3
"""Adapter for an Ultralytics YOLO model (pretrained COCO 'sports ball' by default; pass a fine-tuned .pt for colour classes).
python3 run_yolo.py <frames dir> <out.json> <frame,frame,..> [weights.pt] [conf]"""
import json, sys
from ultralytics import YOLO
fdir, out, frames = sys.argv[1], sys.argv[2], sys.argv[3].split(',')
w = sys.argv[4] if len(sys.argv) > 4 else 'yolov8s.pt'; conf = float(sys.argv[5]) if len(sys.argv) > 5 else 0.05
m = YOLO(w); res = {}
X0, Y0, X1, Y1 = 520, 100, 1400, 860          # the table region of this clip's frames
for f in frames:
    r = m.predict(f"{fdir}/f{int(f):04d}.jpg", imgsz=1280, conf=conf, verbose=False)[0]
    ds = []
    for b in r.boxes:
        x0, y0, x1, y1 = b.xyxy[0].tolist(); cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        name = r.names[int(b.cls[0])]
        if X0 < cx < X1 and Y0 < cy < Y1 and (name in ('sports ball',) or len(r.names) < 20): ds.append({'px': round(cx), 'py': round(cy), 'cls': 'U' if name == 'sports ball' else name[0].upper(), 'conf': round(float(b.conf[0]), 2), 'size': round(x1 - x0)})
    res[f] = ds
json.dump(res, open(out, 'w'))
