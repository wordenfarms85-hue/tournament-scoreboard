#!/usr/bin/env python3
"""Foretally tee-box tracer.

  python3 tracer.py video my_drive.mp4        trace a video file (phone video works) -> my_drive_traced.mp4
  python3 tracer.py video my_drive.mp4 --upload   ...and send it to the hole board
  python3 tracer.py live                       watch the tee with the Pi camera, trace and send every shot

Settings live in config.json next to this file (copy config.example.json to start).
While running "live", open http://<pi address>:8080 on your phone to see what the camera sees.
"""
import argparse
import collections
import http.server
import json
import os
import socketserver
import sys
import threading
import time

import cv2

import tracer_core as tc

HERE = os.path.dirname(os.path.abspath(__file__))
CLIPS = os.path.join(HERE, "clips")


def load_config(path=None):
    path = path or os.path.join(HERE, "config.json")
    if not os.path.exists(path):
        path = os.path.join(HERE, "config.example.json")
    with open(path) as f:
        return json.load(f)


# ---------------------------------------------------------------- sending clips to Foretally
def upload(cfg, mp4, result, log=print):
    import requests
    url = cfg["supabase_url"].rstrip("/") + "/functions/v1/shot-upload"
    meta = {k: result.get(k) for k in ("speed_mph", "launch_deg", "side_deg", "carry_yd", "t_land", "rms", "kind", "club_mph", "smash", "speed_src", "total_yd", "apex_ft", "spin_est", "carry_src")}
    for attempt in range(3):
        try:
            with open(mp4, "rb") as fh:
                r = requests.post(url, timeout=60,
                                  headers={"apikey": cfg["supabase_key"], "Authorization": "Bearer " + cfg["supabase_key"],
                                           "x-device-key": cfg["device_key"]},
                                  data={"event": cfg["event"], "hole": str(cfg["hole"]), "meta": json.dumps(meta)},
                                  files={"clip": (os.path.basename(mp4), fh, "video/mp4")})
            if r.ok:
                log("sent to board: " + r.text[:200])
                return r.json()
            log(f"upload failed ({r.status_code}): {r.text[:200]}")
            if r.status_code in (400, 401, 403, 404):
                return None
        except Exception as e:
            log(f"upload error: {e}")
        time.sleep(3 * (attempt + 1))
    return None


def process(cfg, frames, fps, name, log=print, send=True):
    os.makedirs(CLIPS, exist_ok=True)
    out = os.path.join(CLIPS, name + ".mp4")
    try:
        res = tc.trace_frames(frames, fps, hole=cfg.get("hole"), sponsor=cfg.get("sponsor"), out_path=out,
                              camera=cfg.get("camera"), horizon_y=cfg.get("horizon_y"), log=log)
    except Exception as e:
        log(f"no shot traced: {e}")
        return None
    if not res["ok"]:
        log("ball not tracked well enough; clip kept locally, not sent")
        return res
    # radar running too (radar.py live)? its reading beats the camera's speed estimate
    try:
        with open(os.path.join(HERE, "last_radar_shot.json")) as f:
            rs = json.load(f)
        if time.time() - rs.get("epoch", 0) < 20:
            res["speed_mph"] = rs["ball_mph"]; res["club_mph"] = rs.get("club_mph"); res["smash"] = rs.get("smash"); res["speed_src"] = "radar"
            log(f"radar: ball {rs['ball_mph']} mph" + (f", club {rs['club_mph']}" if rs.get("club_mph") else ""))
    except (OSError, ValueError, KeyError):
        rs = None
    # distance: radar ball speed (or the camera's) + the camera's launch and side angles through the ball-flight model
    try:
        import flight
        fl = cfg.get("flight", {})
        launch, src_l = res.get("launch_deg"), "camera"
        if launch is None and res.get("speed_mph"):   # camera couldn't fit a launch angle: typical launch for the club
            sm = res.get("smash"); launch = 12 if (sm or 1.45) >= 1.43 else 13.5 if sm >= 1.37 else 17 if sm >= 1.28 else 26; src_l = "typical launch"
        if res.get("speed_mph") and launch is not None:
            f = flight.fly(res["speed_mph"], launch, res.get("side_deg") or 0, alt_ft=fl.get("alt_ft", 4170),
                           temp_f=fl.get("temp_f", 70), wind_mph=fl.get("wind_mph", 0), smash=res.get("smash"))
            if f:
                res.update(carry_yd=f["carry_yd"], total_yd=f["total_yd"], apex_ft=f["apex_ft"], spin_est=f["spin_rpm"],
                           side_yd=f["side_yd"], carry_src=("radar+camera" if src_l == "camera" else "radar estimate") if res.get("speed_src") == "radar" else "camera")
                log(f"distance: {f['carry_yd']} carry, {f['total_yd']} total ({res['carry_src']})")
                if rs is not None and time.time() - rs.get("epoch", 0) < 20:   # show it on the radar phone page too
                    rs.update(carry_yd=f["carry_yd"], total_yd=f["total_yd"], launch_deg=res.get("launch_deg"), carry_src=res["carry_src"])
                    with open(os.path.join(HERE, "last_radar_shot.json"), "w") as fh:
                        json.dump(rs, fh)
    except Exception as e:
        log(f"distance model skipped: {e}")
    with open(out[:-4] + ".json", "w") as f:
        json.dump(res, f, indent=1)
    if send and cfg.get("device_key"):
        upload(cfg, out, res, log)
    return res


# ---------------------------------------------------------------- video file mode
def run_video(cfg, path, send):
    frames, fps = tc.read_video(path)
    if not frames:
        sys.exit("Couldn't read that video.")
    print(f"{len(frames)} frames at {fps:.0f} fps")
    name = os.path.splitext(os.path.basename(path))[0] + "_traced"
    res = process(cfg, frames, fps, name, send=send)
    if res and res.get("ok"):
        print("saved", res["out"])


# ---------------------------------------------------------------- live camera mode
class Status:
    jpeg = b""
    last_clip = None
    log = collections.deque(maxlen=40)


def status_server(port=8080):
    class H(http.server.BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_GET(self):
            if self.path.startswith("/aim.jpg"):
                body, ctype = Status.jpeg, "image/jpeg"
            elif self.path.startswith("/last.mp4") and Status.last_clip and os.path.exists(Status.last_clip):
                body, ctype = open(Status.last_clip, "rb").read(), "video/mp4"
            else:
                logs = "<br>".join(reversed(Status.log))
                body = (f"<html><head><meta name=viewport content='width=device-width'><meta http-equiv=refresh content=2>"
                        f"<title>Tracer</title></head><body style='font-family:sans-serif;background:#13201a;color:#f3ead7'>"
                        f"<h3>Foretally tracer</h3><img src='/aim.jpg?{time.time()}' style='width:100%'>"
                        f"<p><a style='color:#c9a24a' href='/last.mp4'>Last clip</a></p><small>{logs}</small></body></html>").encode()
                ctype = "text/html"
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    socketserver.TCPServer.allow_reuse_address = True
    srv = socketserver.ThreadingTCPServer(("", port), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()


def run_live(cfg):
    from picamera2 import Picamera2

    def log(msg):
        line = time.strftime("%H:%M:%S ") + msg
        print(line, flush=True)
        Status.log.append(line)

    fps = int(cfg.get("fps", 60))
    W, H = cfg.get("size", [1456, 1088])
    pre, post = float(cfg.get("pre_secs", 1.5)), float(cfg.get("post_secs", 5.0))
    cam = Picamera2()
    conf = cam.create_video_configuration(main={"size": (W, H), "format": "RGB888"},
                                          controls={"FrameRate": fps}, buffer_count=6)
    cam.configure(conf)
    cam.start()
    if cfg.get("exposure_us"):
        cam.set_controls({"ExposureTime": int(cfg["exposure_us"])})
    status_server(int(cfg.get("status_port", 8080)))
    log(f"camera on: {W}x{H} @ {fps} fps, hole {cfg.get('hole')}, event {cfg.get('event')}")

    buf = collections.deque(maxlen=int((pre + post) * fps))
    tee, tee_seen, last_tee_check = None, 0, 0
    present_run, absent_run, armed = 0, 0, False
    busy = threading.Event()
    n = 0
    while True:
        frame = cam.capture_array("main")
        buf.append(frame)
        n += 1
        now = time.time()
        # find / re-check the ball on the tee about twice a second while waiting
        if not armed and now - last_tee_check > 0.5:
            last_tee_check = now
            t = tc.find_tee_ball(frame)
            if t and tee and abs(t[0] - tee[0]) < 6 and abs(t[1] - tee[1]) < 6:
                tee_seen += 1
            else:
                tee_seen = 1 if t else 0
            tee = t
            if tee and tee_seen >= 3:
                armed, present_run = True, 0
                log(f"ball on tee at ({tee[0]:.0f},{tee[1]:.0f}), ready")
        if n % max(1, fps // 4) == 0:
            aim = frame.copy()
            if tee:
                cv2.circle(aim, (int(tee[0]), int(tee[1])), int(tee[2] * 4), (0, 200, 0) if armed else (0, 200, 255), 2)
            aim = cv2.resize(aim, (640, int(640 * H / W)))
            Status.jpeg = cv2.imencode(".jpg", aim, [cv2.IMWRITE_JPEG_QUALITY, 70])[1].tobytes()
        if not armed:
            continue
        # is the ball still sitting there?
        bx, by, br = tee
        r = int(max(10, br * 3))
        patch = cv2.cvtColor(frame[int(by - r):int(by + r), int(bx - r):int(bx + r)], cv2.COLOR_BGR2GRAY)
        here = bool(tc.bright_blobs(patch, None, max_area=int((br * 4) ** 2)))
        if here:
            present_run, absent_run = present_run + 1, 0
            continue
        absent_run += 1
        if absent_run < 4:
            continue
        # ball gone: keep recording the flight, then trace it in the background
        armed, tee_seen = False, 0
        log("hit! recording flight")
        for _ in range(int(post * fps)):
            buf.append(cam.capture_array("main"))
        frames = list(buf)
        if busy.is_set():
            log("still working on the last shot; skipping this one")
            continue
        name = f"hole{int(cfg.get('hole', 0)):02d}_" + time.strftime("%Y%m%d_%H%M%S")

        def work(frames=frames, name=name):
            busy.set()
            try:
                res = process(cfg, frames, fps, name, log=log)
                if res and res.get("ok"):
                    Status.last_clip = res["out"]
            finally:
                busy.clear()
        threading.Thread(target=work, daemon=True).start()


def main():
    ap = argparse.ArgumentParser(description="Foretally tee-box tracer")
    ap.add_argument("mode", choices=["video", "live"])
    ap.add_argument("file", nargs="?")
    ap.add_argument("--upload", action="store_true", help="send the traced clip to the hole board")
    ap.add_argument("--config")
    ap.add_argument("--hole", type=int)
    a = ap.parse_args()
    cfg = load_config(a.config)
    if a.hole:
        cfg["hole"] = a.hole
    if a.mode == "video":
        if not a.file:
            sys.exit("Give a video file: python3 tracer.py video my_drive.mp4")
        run_video(cfg, a.file, a.upload)
    else:
        run_live(cfg)


if __name__ == "__main__":
    main()
