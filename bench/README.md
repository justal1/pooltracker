# Detector benchmark

Compare ball detectors (and each hand-coded feature, by switching it off) on the same hand-labelled frames.

- `gt_real1.json`: labels for a few frames of one real clip (image pixel coordinates; R red, Y yellow, P pale = yellow or cue, K black, X not a ball). Only balls the app detected are listed, so recall is not measured yet.
- `score.py gt.json dets.json`: balls found / missed / false detections / class accuracy. A detector's output is `{"<frame>": [{"px","py","cls": "R|Y|W|K|U"}]}` (`U` = no class).
- `run_app.py`: adapter for the app's own detector (headless Chrome + the scratch `gt.html` page).
- `run_yolo.py`: adapter for an Ultralytics model (needs `pip install ultralytics`; run locally, frames never leave the machine).

Results so far (4 frames, 46 labelled balls):

| detector | found | class right | false |
|---|---|---|---|
| app (Hough + colour rules) | 45 / 46 | 43 / 45 (96%) | 2 |
| pretrained YOLOv8s, COCO "sports ball" | 13 / 46 | no classes | 0 |

Next: label more frames (including balls the detector misses), fine-tune a small YOLO on them, try TrackNet on the blurred balls.
