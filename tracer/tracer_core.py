"""Foretally shot tracer: find the ball after the hit, fit its flight, draw the tracer.

Works on a list of video frames (BGR numpy arrays), so it runs the same on a
phone video or on frames from the Pi camera.

Camera setup it expects: behind the tee, looking down the fairway, camera
roughly level, ball visible near the bottom middle of the picture.
"""
import math
import shutil
import subprocess

import cv2
import numpy as np

GOLD = (74, 162, 201)      # Foretally gold, BGR
CREAM = (215, 234, 243)


# ---------------------------------------------------------------- finding the ball on the tee
def bright_blobs(gray, roi=None, thresh=None, min_area=2, max_area=900):
    """Small bright round-ish spots (a golf ball is the brightest small thing around)."""
    x0 = y0 = 0
    if roi:
        x0, y0, x1, y1 = roi
        gray = gray[y0:y1, x0:x1]
    if gray.size == 0:
        return []
    t = thresh if thresh is not None else max(150, int(np.percentile(gray, 99.5)) - 10)
    _, m = cv2.threshold(gray, t, 255, cv2.THRESH_BINARY)
    n, _, stats, cents = cv2.connectedComponentsWithStats(m)
    out = []
    for i in range(1, n):
        a = stats[i, cv2.CC_STAT_AREA]
        w, h = stats[i, cv2.CC_STAT_WIDTH], stats[i, cv2.CC_STAT_HEIGHT]
        if min_area <= a <= max_area and 0.4 <= w / max(h, 1) <= 2.5 and a >= 0.35 * w * h:
            out.append((cents[i][0] + x0, cents[i][1] + y0, a))
    return out


def find_tee_ball(frame):
    """Guess where the ball sits: a bright small blob in the bottom-middle of the picture."""
    H, W = frame.shape[:2]
    g = cv2.GaussianBlur(cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY), (3, 3), 0)
    roi = (int(W * 0.2), int(H * 0.5), int(W * 0.8), H)
    blobs = bright_blobs(g, roi, max_area=int(W * H * 0.0015))
    if not blobs:
        return None
    # prefer the one closest to bottom-centre
    cx, cy = W / 2, H * 0.85
    bx, by, a = min(blobs, key=lambda b: math.hypot(b[0] - cx, (b[1] - cy) * 1.5))
    return bx, by, max(2.0, math.sqrt(a / math.pi))


def find_horizon(frame):
    """Row where sky meets ground: the biggest change in row brightness/blueness in the middle band."""
    H, W = frame.shape[:2]
    band = frame[:, int(W * 0.3):int(W * 0.7)].astype(np.float32)
    b, g, r = band[..., 0].mean(1), band[..., 1].mean(1), band[..., 2].mean(1)
    sig = (b - (r + g) / 2) + 0.5 * (b + g + r) / 3
    sig = cv2.GaussianBlur(sig.reshape(-1, 1), (1, 9), 0).ravel()
    grad = np.abs(np.diff(sig))
    lo, hi = int(H * 0.15), int(H * 0.8)
    return int(lo + np.argmax(grad[lo:hi]))


# ---------------------------------------------------------------- the hit
def find_impact(grays, tee, start=0):
    """First frame where the ball has left the tee (and stays gone)."""
    bx, by, br = tee
    r = int(max(10, br * 3))
    roi = (int(bx - r), int(by - r), int(bx + r), int(by + r))
    ref = grays[start][roi[1]:roi[3], roi[0]:roi[2]].astype(np.int16)
    present = []
    for g in grays:
        patch = g[roi[1]:roi[3], roi[0]:roi[2]]
        present.append(bool(bright_blobs(patch, None, thresh=max(120, int(ref.max()) - 40), max_area=int((br * 4) ** 2))))
    for i in range(start + 1, len(present) - 3):
        if present[i - 1] and not any(present[i:i + 4]):
            return i
    return None


# ---------------------------------------------------------------- following the ball
def track(grays, impact, tee, fps, max_secs=4.0):
    """Follow the ball frame by frame using motion between frames, gated by where it should be."""
    H, W = grays[0].shape
    bx, by, br = tee
    pts = []          # (frame, x, y)
    misses = 0
    max_area = int((br * 6) ** 2) + 20
    end = min(len(grays), impact + int(max_secs * fps))
    for i in range(max(impact, 2), end):
        d1 = cv2.absdiff(grays[i], grays[i - 1])
        d2 = cv2.absdiff(grays[i], grays[i - 2])
        d = cv2.min(d1, d2)
        _, m = cv2.threshold(d, 14, 255, cv2.THRESH_BINARY)
        n, _, stats, cents = cv2.connectedComponentsWithStats(m)
        cands = []
        for k in range(1, n):
            a = stats[k, cv2.CC_STAT_AREA]
            w, h = stats[k, cv2.CC_STAT_WIDTH], stats[k, cv2.CC_STAT_HEIGHT]
            if 1 <= a <= max_area and max(w, h) <= max(6, br * 8):
                cands.append((cents[k][0], cents[k][1]))
        if not pts:
            # first sighting: just above the tee, within a few ball widths
            near = [c for c in cands if c[1] < by - br * 0.5 and abs(c[0] - bx) < max(40, br * 12) and by - c[1] < max(120, br * 40)]
            if near:
                c = min(near, key=lambda c: math.hypot(c[0] - bx, c[1] - by))
                pts.append((i, c[0], c[1]))
            elif i - impact > fps * 0.3:
                break
            continue
        # predict from the last points
        f0, x0, y0 = pts[-1]
        if len(pts) >= 2:
            f1, x1, y1 = pts[-2]
            vx, vy = (x0 - x1) / (f0 - f1), (y0 - y1) / (f0 - f1)
        else:
            vx, vy = (x0 - bx) / max(1, f0 - impact + 1), (y0 - by) / max(1, f0 - impact + 1)
        dt = i - f0
        px, py = x0 + vx * dt, y0 + vy * dt
        gate = max(8.0, 0.6 * math.hypot(vx, vy) * dt + 6 + 3 * dt)
        good = [c for c in cands if math.hypot(c[0] - px, c[1] - py) < gate]
        if not good:
            # small/faint ball far away: search a window around the prediction with a lower threshold
            gx0, gy0 = int(max(0, px - gate)), int(max(0, py - gate))
            gx1, gy1 = int(min(W, px + gate + 1)), int(min(H, py + gate + 1))
            if gx1 - gx0 > 2 and gy1 - gy0 > 2:
                win = cv2.min(cv2.absdiff(grays[i][gy0:gy1, gx0:gx1], grays[i - 1][gy0:gy1, gx0:gx1]),
                              cv2.absdiff(grays[i][gy0:gy1, gx0:gx1], grays[i - 2][gy0:gy1, gx0:gx1]))
                noise = float(np.median(d)) * 1.5 + 1.0
                thr = max(4.0, noise * 3)
                ys, xs = np.nonzero(win > thr)
                if len(xs) and len(xs) <= max_area:
                    wts = win[ys, xs].astype(np.float32)
                    # take the strongest spot (and its neighbours) as the ball
                    k = int(np.argmax(wts))
                    sel = (np.abs(xs - xs[k]) <= 2) & (np.abs(ys - ys[k]) <= 2)
                    good = [(gx0 + float(np.average(xs[sel], weights=wts[sel])),
                             gy0 + float(np.average(ys[sel], weights=wts[sel])))]
        if good:
            c = min(good, key=lambda c: math.hypot(c[0] - px, c[1] - py))
            pts.append((i, c[0], c[1]))
            misses = 0
        else:
            misses += 1
            if misses > max(6, int(fps * 0.15)):
                break
    return pts


# ---------------------------------------------------------------- the flight curve
def fit_flight(pts, impact, fps, tee, horizon_y):
    """Fit a ball-flying-away-from-the-camera model and work out when it lands.

    In the picture: y(t) = horizon + (A + B t + C t^2) / (1 + d t)
    where A = tee_y - horizon (the ball starts on the ground), B < 0 (up), C > 0 (gravity),
    and d is how fast the ball moves away from the camera. Same idea for x with a curve term.
    The ball lands when B t + C t^2 = 0, so t_land = -B / C.
    """
    bx, by, _ = tee
    t0 = impact - 1  # last frame the ball was still on the tee
    t = np.array([(f - t0) / fps for f, _, _ in pts])
    X = np.array([x for _, x, _ in pts])
    Y = np.array([y for _, _, y in pts])
    best = None
    for d in np.geomspace(0.02, 40, 160):
        w = 1 + d * t
        # y: Y*w - by = P t + C t^2
        My = np.stack([t, t * t], 1)
        ry = Y * w - by
        (P, C), *_ = np.linalg.lstsq(My, ry, rcond=None)
        # x: X*w - bx = Q t + F t^2
        (Q, F), *_ = np.linalg.lstsq(My, X * w - bx, rcond=None)
        yh = (by + P * t + C * t * t) / w
        xh = (bx + Q * t + F * t * t) / w
        err = np.mean((yh - Y) ** 2 + (xh - X) ** 2)
        if best is None or err < best[0]:
            best = (err, d, P, C, Q, F)
    err, d, P, C, Q, F = best
    B = P - horizon_y * d
    t_last = t[-1]
    if C > 1e-6 and B < 0:
        t_land = -B / C
    else:
        t_land = t_last * 1.8
    t_land = float(np.clip(t_land, t_last, max(t_last, 9.0)))

    def at(tt):
        w = 1 + d * tt
        return (bx + Q * tt + F * tt * tt) / w, (by + P * tt + C * tt * tt) / w

    return {"at": at, "t_land": t_land, "t_last": float(t_last), "rms": float(math.sqrt(err)), "d": float(d)}


# ---------------------------------------------------------------- physics fit (fly the ball the rest of the way)
G = 9.81
DRAG = 0.0026     # 1/m, typical golf ball in air
LIFT = 0.0032     # backspin lift, fades over the flight


def fly(v0, launch_deg, side_deg, curve=0.0, secs=9.0, dt=1 / 240):
    """3D ball flight from the tee (x right, y up, z down the fairway). Returns times and positions."""
    a, s = math.radians(launch_deg), math.radians(side_deg)
    v = np.array([v0 * math.cos(a) * math.sin(s), v0 * math.sin(a), v0 * math.cos(a) * math.cos(s)])
    p = np.zeros(3)
    ts, ps = [0.0], [p.copy()]
    t = 0.0
    while t < secs:
        sp = float(np.linalg.norm(v))
        acc = -DRAG * sp * v + np.array([curve, LIFT * sp * sp * max(0.0, 1 - t / 6.5) - G, 0.0])
        v = v + acc * dt
        p = p + v * dt
        t += dt
        if p[1] <= 0 and t > 0.2:
            p[1] = 0.0
            ts.append(t); ps.append(p.copy())
            break
        ts.append(t); ps.append(p.copy())
    return np.array(ts), np.array(ps)


class Camera:
    """Pinhole camera set up behind the tee. Works out its own tilt from where the ball sits in the picture."""

    def __init__(self, W, H, tee, fov_h_deg=66.0, height_m=1.5, behind_m=3.0):
        self.f = (W / 2) / math.tan(math.radians(fov_h_deg) / 2)
        self.cx, self.cy = W / 2, H / 2
        self.h, self.D = height_m, behind_m
        tx, ty = tee[0], tee[1]
        self.pitch = math.atan2(height_m, behind_m) - math.atan2(ty - self.cy, self.f)
        self.off_x = -(tx - self.cx) * math.hypot(height_m, behind_m) / self.f

    def project(self, P):
        P = np.atleast_2d(P)
        rx, ry, rz = P[:, 0] - self.off_x, P[:, 1] - self.h, P[:, 2] + self.D
        sp, cp = math.sin(self.pitch), math.cos(self.pitch)
        zc = -ry * sp + rz * cp
        yd = -ry * cp - rz * sp
        zc = np.maximum(zc, 1e-3)
        return np.stack([self.cx + self.f * rx / zc, self.cy + self.f * yd / zc], 1)


def fit_physics(pts, impact, fps, tee, W, H, cam_cfg=None):
    """Find the ball speed, launch angle and direction that best match what the camera saw.

    The camera's distance and lens width are only roughly known (phone videos, a pole set up by eye),
    so the fit is allowed to adjust them too, with a gentle pull toward the settings.
    """
    from scipy.optimize import least_squares
    cc = {"fov_h_deg": 66.0, "height_m": 1.5, "behind_m": 3.0}
    cc.update(cam_cfg or {})
    obs_t = np.array([(f - (impact - 1)) / fps for f, _, _ in pts])
    obs = np.array([(x, y) for _, x, y in pts])
    prior_px = max(2.0, tee[2] * 0.6)

    def cam_for(lsc, fov):
        k = math.exp(lsc)
        return Camera(W, H, tee, fov_h_deg=fov, height_m=cc["height_m"] * k, behind_m=cc["behind_m"] * k)

    def resid(p):
        v0, la, sd, cu, tau, lsc, fov = p
        ts, ps = fly(v0, la, sd, cu, secs=float(obs_t[-1]) + 0.2)
        tt = np.clip(obs_t + tau / fps, 0, ts[-1])
        P = np.stack([np.interp(tt, ts, ps[:, k]) for k in range(3)], 1)
        r = (cam_for(lsc, fov).project(P) - obs).ravel()
        # gentle pulls toward a believable setup and a normal tee shot (drivers ~10-14 deg, irons ~16-24 deg)
        prior = np.array([lsc / 0.6, (fov - cc["fov_h_deg"]) / 18.0, (la - 14.0) / 9.0]) * prior_px
        return np.concatenate([r, prior])

    best = None
    for v0 in (35, 55, 75):
        for la in (8, 16, 26):
            for lsc in (-0.5, 0.0, 0.5):
                try:
                    r = least_squares(resid, [v0, la, 0.0, 0.0, 0.0, lsc, cc["fov_h_deg"]],
                                      bounds=([12, 1, -25, -12, -1, -1.6, 30], [90, 45, 25, 12, 1, 1.6, 110]),
                                      max_nfev=300)
                except Exception:
                    continue
                if best is None or r.cost < best.cost:
                    best = r
    if best is None:
        return None
    v0, la, sd, cu, tau, lsc, fov = best.x
    cam = cam_for(lsc, fov)
    ts, ps = fly(v0, la, sd, cu)
    n = len(obs) * 2
    rms = float(np.sqrt(np.mean(best.fun[:n] ** 2)))
    img = cam.project(ps)

    def at(tt):
        tt = min(max(0.0, tt + tau / fps), ts[-1])
        return (float(np.interp(tt, ts, img[:, 0])), float(np.interp(tt, ts, img[:, 1])))

    return {"at": at, "t_land": float(ts[-1]), "t_last": float(obs_t[-1]), "rms": rms, "speed_mph": v0 * 2.237,
            "launch_deg": la, "side_deg": sd, "carry_yd": float(ps[-1][2]) * 1.094, "kind": "physics",
            "cam_scale": math.exp(lsc), "fov_fit": fov}


# ---------------------------------------------------------------- drawing
def draw_trace(frame, path, scale=1.0):
    if len(path) < 2:
        return frame
    pts = np.array(path, np.float32).reshape(-1, 1, 2)
    pts_i = np.round(pts * 4).astype(np.int32)  # sub-pixel drawing (shift=2)
    glow = frame.copy()
    cv2.polylines(glow, [pts_i], False, GOLD, int(max(6, 9 * scale)), cv2.LINE_AA, shift=2)
    glow = cv2.GaussianBlur(glow, (0, 0), max(2.0, 3 * scale))
    out = cv2.addWeighted(frame, 0.35, glow, 0.65, 0)
    cv2.polylines(out, [pts_i], False, GOLD, int(max(3, 4 * scale)), cv2.LINE_AA, shift=2)
    cv2.polylines(out, [pts_i], False, (255, 255, 255), max(1, int(1.5 * scale)), cv2.LINE_AA, shift=2)
    x, y = path[-1]
    cv2.circle(out, (int(x), int(y)), int(max(3, 4 * scale)), (255, 255, 255), -1, cv2.LINE_AA)
    return out


def draw_label(frame, hole=None, sponsor=None, scale=1.0):
    H, W = frame.shape[:2]
    s = 0.7 * scale
    text = "FORETALLY" + (f"  |  HOLE {hole}" if hole else "")
    (tw, th), _ = cv2.getTextSize(text, cv2.FONT_HERSHEY_DUPLEX, s, 1)
    pad = int(10 * scale)
    y = H - pad * 2
    cv2.rectangle(frame, (pad, y - th - pad), (pad * 3 + tw, y + pad), (30, 44, 24), -1)
    cv2.putText(frame, text, (pad * 2, y), cv2.FONT_HERSHEY_DUPLEX, s, CREAM, 1, cv2.LINE_AA)
    if sponsor:
        t2 = f"Sponsored by {sponsor}"
        (w2, h2), _ = cv2.getTextSize(t2, cv2.FONT_HERSHEY_DUPLEX, s * 0.8, 1)
        cv2.rectangle(frame, (W - w2 - pad * 3, y - h2 - pad), (W - pad, y + pad), (30, 44, 24), -1)
        cv2.putText(frame, t2, (W - w2 - pad * 2, y), cv2.FONT_HERSHEY_DUPLEX, s * 0.8, GOLD, 1, cv2.LINE_AA)
    return frame


# ---------------------------------------------------------------- whole pipeline
def trace_frames(frames, fps, tee=None, horizon_y=None, hole=None, sponsor=None, out_path="shot.mp4",
                 pre_secs=1.0, hold_secs=1.5, max_width=1280, camera=None, log=print):
    """camera: dict(fov_h_deg=66, height_m=1.5, behind_m=3.0) describing how the camera is set up."""
    """Find the shot in the frames, draw the tracer and write an MP4. Returns a result dict."""
    if not frames:
        raise ValueError("no frames")
    grays = [cv2.GaussianBlur(cv2.cvtColor(f, cv2.COLOR_BGR2GRAY), (3, 3), 0) for f in frames]
    tee = tee or find_tee_ball(frames[0])
    if not tee:
        raise RuntimeError("Couldn't find the ball on the tee. Is it visible near the bottom middle?")
    horizon_y = horizon_y if horizon_y is not None else find_horizon(frames[0])
    impact = find_impact(grays, tee)
    if impact is None:
        raise RuntimeError("Couldn't see the ball leave the tee.")
    pts = track(grays, impact, tee, fps)
    log(f"tee at ({tee[0]:.0f},{tee[1]:.0f}) horizon {horizon_y} impact frame {impact} tracked {len(pts)} frames")
    H0, W0 = frames[0].shape[:2]
    fit = None
    if len(pts) >= 5:
        fit = fit_physics(pts, impact, fps, tee, W0, H0, camera)
        if not fit or fit["rms"] > max(2.5, tee[2] * 0.8) or fit["t_land"] < fit["t_last"]:
            log(f"physics fit poor ({fit and round(fit['rms'], 1)}px), using curve fit")
            fit = fit_flight(pts, impact, fps, tee, horizon_y)
            fit["kind"] = "curve"
    if fit:
        log(f"{fit['kind']} fit rms {fit['rms']:.1f}px, tracked {fit['t_last']:.2f}s, lands at {fit['t_land']:.2f}s"
            + (f", est {fit['speed_mph']:.0f} mph, {fit['launch_deg']:.0f} deg, carry {fit['carry_yd']:.0f} yd" if fit.get("kind") == "physics" else ""))

    H, W = frames[0].shape[:2]
    k = min(1.0, max_width / W)
    oW, oH = int(W * k) // 2 * 2, int(H * k) // 2 * 2
    scale = oW / 1280

    first = max(0, impact - int(pre_secs * fps))
    t_end = (fit["t_land"] if fit else 0) + hold_secs
    n_out = max(len(frames) - first, int((impact - first) + t_end * fps))
    ff = shutil.which("ffmpeg")
    if not ff:
        raise RuntimeError("ffmpeg is not installed")
    out_fps = min(fps, 60)
    proc = subprocess.Popen([ff, "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "bgr24",
                             "-s", f"{oW}x{oH}", "-r", str(out_fps), "-i", "-",
                             "-c:v", "libx264", "-preset", "veryfast", "-crf", "24", "-pix_fmt", "yuv420p",
                             "-movflags", "+faststart", out_path], stdin=subprocess.PIPE)
    try:
        for j in range(n_out):
            i = first + j
            src = frames[min(i, len(frames) - 1)]
            fr = cv2.resize(src, (oW, oH), interpolation=cv2.INTER_AREA) if k != 1 else src.copy()
            if fit and i >= impact:
                tt = min((i - impact + 1) / fps, fit["t_land"])
                steps = max(2, int(tt * 120))
                path = [tuple(np.array(fit["at"](s * tt / steps)) * k) for s in range(steps + 1)]
                fr = draw_trace(fr, path, scale)
            draw_label(fr, hole, sponsor, scale)
            proc.stdin.write(fr.tobytes())
    finally:
        proc.stdin.close()
        proc.wait()
    res = {"ok": bool(fit), "impact": impact, "tracked_frames": len(pts), "tee": [float(v) for v in tee],
           "horizon": int(horizon_y), "out": out_path}
    if fit:
        res.update({k: (round(float(v), 2) if isinstance(v, (int, float, np.floating)) else v)
                    for k, v in fit.items() if k != "at"})
    return res


def read_video(path, max_secs=12):
    cap = cv2.VideoCapture(path)
    fps = cap.get(cv2.CAP_PROP_FPS) or 30
    frames = []
    while len(frames) < max_secs * fps:
        ok, f = cap.read()
        if not ok:
            break
        frames.append(f)
    cap.release()
    return frames, fps
