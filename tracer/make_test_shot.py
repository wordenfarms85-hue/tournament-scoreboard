"""Make a fake tee-shot video (camera behind the tee) to test the tracer without a real camera."""
import math
import sys

import cv2
import numpy as np


def simulate(v0=63.0, launch=11.0, side=2.0, fps=60, secs=8.0):
    g, k = 9.81, 0.0026
    a, s = math.radians(launch), math.radians(side)
    v = np.array([v0 * math.cos(a) * math.sin(s), v0 * math.sin(a), v0 * math.cos(a) * math.cos(s)])
    p = np.zeros(3)
    out = [p.copy()]
    dt = 1 / fps
    for i in range(int(secs * fps)):
        sp = np.linalg.norm(v)
        lift = 0.0032 * sp * sp * np.array([0, 1, 0]) * max(0.0, 1 - i * dt / 6.5)
        acc = -k * sp * v + lift + np.array([0.4, -g, 0])  # slight fade
        v = v + acc * dt
        p = p + v * dt
        if p[1] < 0:
            p[1] = 0
            v[:] = 0
        out.append(p.copy())
    return np.array(out)


def main(path="test_shot.mp4", W=1280, H=720, fps=60, seed=1, cloudy=False):
    rng = np.random.default_rng(seed)
    f, cam_h, cam_back = 760.0, 1.5, 4.0
    cx, cy = W / 2, H * 0.42  # horizon row
    def proj(P):
        z = P[2] + cam_back
        return cx + f * P[0] / z, cy + f * (cam_h - P[1]) / z, f * 0.0213 / z

    # background: sky gradient (+ clouds), green ground with texture
    bg = np.zeros((H, W, 3), np.float32)
    for y in range(H):
        if y < cy:
            t = y / cy
            bg[y] = (235 - 40 * t, 190 - 20 * t, 120 + 40 * t)  # BGR blue sky
        else:
            t = (y - cy) / (H - cy)
            bg[y] = (40 + 20 * t, 110 + 40 * t, 50 + 20 * t)
    if cloudy:
        noise = cv2.GaussianBlur(rng.random((H // 8, W // 8)).astype(np.float32), (0, 0), 3)
        noise = cv2.resize(noise, (W, H))
        cl = np.clip((noise - 0.5) * 6, 0, 1)[..., None] * (np.arange(H)[:, None, None] < cy)
        bg = bg * (1 - cl * 0.8) + cl * 0.8 * np.array([225, 225, 225], np.float32)
    tex = rng.normal(0, 6, (H, W, 1)).astype(np.float32) * (np.arange(H)[:, None, None] >= cy)
    bg = np.clip(bg + tex, 0, 255)
    # tree line on the horizon
    for x in range(0, W, 7):
        h = int(6 + 10 * abs(math.sin(x * 0.013)) + rng.integers(0, 5))
        cv2.rectangle(bg, (x, int(cy) - h), (x + 7, int(cy) + 2), (40, 70, 45), -1)

    traj = simulate(fps=fps)
    impact = int(1.2 * fps)
    n = impact + len(traj)
    n = min(n, int(7 * fps))
    vw = cv2.VideoWriter(path, cv2.VideoWriter_fourcc(*"mp4v"), fps, (W, H))
    tee = proj(np.array([0, 0.021, 0]))
    golfer_x = tee[0] - 95
    for i in range(n):
        fr = bg.copy()
        # golfer: body + swinging club (moves a lot around impact)
        ph = (i - impact) / fps
        cv2.rectangle(fr, (int(golfer_x - 30), int(tee[1] - 260)), (int(golfer_x + 30), int(tee[1] + 5)), (60, 60, 140), -1)
        cv2.circle(fr, (int(golfer_x), int(tee[1] - 285)), 25, (120, 160, 210), -1)
        ang = math.pi * (0.5 + 1.6 * math.tanh(ph * 4)) if i > impact - 40 else math.pi * 0.5
        if impact - 40 < i < impact:
            ang = math.pi * (0.5 - 1.4 * math.sin((impact - i) / 40 * math.pi))
        hx, hy = golfer_x + 10, tee[1] - 140
        ex, ey = hx + 150 * math.cos(ang), hy + 150 * math.sin(ang)
        cv2.line(fr, (int(hx), int(hy)), (int(ex), int(ey)), (30, 30, 30), 4, cv2.LINE_AA)
        # ball
        P = traj[max(0, i - impact)] if i >= impact else np.array([0, 0.021, 0])
        x, y, r = proj(P)
        if r >= 0.7:
            cv2.circle(fr, (int(round(x * 8)), int(round(y * 8))), int(r * 8), (250, 250, 250), -1, cv2.LINE_AA, shift=3)
        else:
            xi, yi = int(x), int(y)
            if 0 <= xi < W and 0 <= yi < H:
                fr[yi, xi] = fr[yi, xi] * (1 - r * 1.3) + np.array([250, 250, 250]) * r * 1.3
        fr = np.clip(fr + rng.normal(0, 2, fr.shape), 0, 255).astype(np.uint8)
        vw.write(fr)
    vw.release()
    land = int(np.argmax(traj[1:, 1] <= 0)) + 1
    print(f"wrote {path}: {n} frames, impact {impact}, carry {traj[land,2]:.0f} m, apex {traj[:,1].max():.0f} m, lands at {land/fps:.2f}s")


if __name__ == "__main__":
    main(*(sys.argv[1:2] or ["test_shot.mp4"]), cloudy="--cloudy" in sys.argv)
