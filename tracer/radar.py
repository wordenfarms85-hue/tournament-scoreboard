#!/usr/bin/env python3
"""Foretally radar: ball speed, club speed and smash from a 24 GHz doppler module.

Hardware (see RADAR.md): CDM324 radar -> LM358 amplifier -> 3.5 mm plug -> USB sound card mic input on the Pi.
The radar's output is an audio tone whose pitch is the speed: about 72 Hz per mph at 24.125 GHz.

  python3 radar.py test              make a fake swing and check the math (no hardware needed)
  python3 radar.py devices           list sound inputs (find your USB sound card number)
  python3 radar.py live              listen for swings and print every shot
  python3 radar.py wav swing.wav     read a recording (e.g. arecord -f S16_LE -r 48000 -c 1 swing.wav)

While "live" runs, open http://<pi address>:8081 on your phone for big numbers.
Every shot goes into radar_shots.csv, and the newest into last_radar_shot.json (the tracer adds it to its clip).
Settings are in config.json under "radar" (see config.example.json).
"""
import argparse
import csv
import http.server
import json
import math
import os
import socketserver
import sys
import threading
import time
from datetime import datetime

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
C = 299_792_458.0
MPS_TO_MPH = 2.236936

DEFAULTS = {
    "radar_ghz": 24.125,    # CDM324 / HB100-style K-band modules
    "sample_rate": 48000,
    "device": None,          # sound input number or name; None = system default
    "scale": 1.0,            # calibration vs a launch monitor (FlightScope ball speed / radar ball speed)
    "angle_deg": 0,          # radar aimed off the target line by this much (cosine correction)
    "min_mph": 25, "max_mph": 210,
    "snr_db": 12,            # how far a tone must stand above the noise to count
    "window": 1024, "hop": 256,
    "status_port": 8081,
}


def load_cfg():
    path = os.path.join(HERE, "config.json")
    if not os.path.exists(path):
        path = os.path.join(HERE, "config.example.json")
    cfg = {}
    try:
        with open(path) as f:
            cfg = json.load(f).get("radar", {})
    except Exception:
        pass
    out = dict(DEFAULTS); out.update({k: v for k, v in cfg.items() if v is not None or k == "device"})
    return out


def hz_per_mph(cfg):
    # doppler shift f = 2 v f0 / c  ->  Hz for 1 mph straight at the radar
    return 2 * (1 / MPS_TO_MPH) * cfg["radar_ghz"] * 1e9 / C


def to_mph(freq, cfg):
    return freq / hz_per_mph(cfg) / max(0.2, math.cos(math.radians(cfg["angle_deg"]))) * cfg["scale"]


# ---------------------------------------------------------------- the math
def spectrogram_peaks(x, cfg):
    """Strongest tone in each slice of time: (time_s, freq_hz, snr_db) per slice."""
    sr, n, hop = cfg["sample_rate"], cfg["window"], cfg["hop"]
    if len(x) < n:
        return []
    win = np.hanning(n)
    freqs = np.fft.rfftfreq(n, 1 / sr)
    lo = np.searchsorted(freqs, cfg["min_mph"] * hz_per_mph(cfg))
    hi = min(len(freqs) - 2, np.searchsorted(freqs, cfg["max_mph"] * hz_per_mph(cfg)))
    out = []
    for i in range(0, len(x) - n + 1, hop):
        mag = np.abs(np.fft.rfft(x[i:i + n] * win))[lo:hi] + 1e-12
        k = int(np.argmax(mag))
        floor = float(np.median(mag))
        snr = 20 * math.log10(mag[k] / floor)
        # sharpen the peak between FFT bins (parabolic fit on log magnitude)
        if 0 < k < len(mag) - 1:
            a, b, c = np.log(mag[k - 1]), np.log(mag[k]), np.log(mag[k + 1])
            d = 0.5 * (a - c) / (a - 2 * b + c) if (a - 2 * b + c) != 0 else 0
        else:
            d = 0
        f = (lo + k + d) * sr / n
        out.append((i / sr, f, snr))
    return out


def find_shots(peaks, cfg):
    """Group loud tones into swings. Club is the fastest steady tone before the speed jump at impact; ball is after it."""
    shots, run, quiet = [], [], 0
    for t, f, snr in peaks:
        if snr >= cfg["snr_db"]:
            run.append((t, f, snr)); quiet = 0
        else:
            quiet += 1
            if run and quiet > 6:     # ~30 ms of silence ends a swing
                s = analyse(run, cfg)
                if s: shots.append(s)
                run = []
    if run:
        s = analyse(run, cfg)
        if s: shots.append(s)
    return shots


def analyse(run, cfg):
    if len(run) < 3:
        return None
    f = np.array([r[1] for r in run]); t = np.array([r[0] for r in run])
    # smooth single-slice spikes
    fs = np.array([np.median(f[max(0, i - 1):i + 2]) for i in range(len(f))])
    # impact = biggest step up in speed (ball leaves ~1.4-1.5x faster than the club)
    jumps = fs[1:] / np.maximum(fs[:-1], 1)
    j = int(np.argmax(jumps)) + 1 if len(jumps) else 0
    has_jump = len(jumps) and jumps[j - 1] > 1.15
    ball_f = float(np.max(fs[j:])) if has_jump else float(np.max(fs))
    # club peaks right at impact, the last slice before the jump; use the raw reading there (smoothing pulls it down)
    club_f = float(max(f[max(0, j - 2):j])) if has_jump and j > 0 else None
    ball = to_mph(ball_f, cfg)
    if ball < cfg["min_mph"]:
        return None
    club = to_mph(club_f, cfg) if club_f else None
    smash = round(ball / club, 2) if club else None
    if smash and not (1.0 < smash < 1.6):   # club reading doesn't make sense: keep ball speed only
        club, smash = None, None
    return {"t": round(float(t[0]), 3), "ball_mph": round(ball, 1),
            "club_mph": round(club, 1) if club else None, "smash": smash,
            "frames": len(run), "snr_db": round(float(max(r[2] for r in run)), 1)}


# ---------------------------------------------------------------- saving and showing shots
LAST = {"shot": None, "count": 0, "recent": []}


def record(shot, cfg):
    shot = dict(shot, time=datetime.now().isoformat(timespec="seconds"), epoch=time.time())
    # radar alone can't see launch angle: estimate distance with a typical launch for the club (from smash).
    # If the tracer camera sees the shot, it replaces this with the real launch angle a few seconds later.
    try:
        import flight
        sm = shot.get("smash"); la = 12 if (sm or 1.45) >= 1.43 else 13.5 if sm >= 1.37 else 17 if sm >= 1.28 else 26
        f = flight.fly(shot["ball_mph"], la, alt_ft=cfg.get("alt_ft", 4170), smash=sm)
        if f: shot.update(carry_yd=f["carry_yd"], total_yd=f["total_yd"], carry_src="radar estimate")
    except Exception:
        pass
    LAST["shot"] = shot; LAST["count"] += 1
    LAST["recent"] = ([{k: shot.get(k) for k in ("time", "ball_mph", "club_mph", "smash", "carry_yd", "total_yd", "carry_src", "epoch")}] + LAST["recent"])[:12]
    path = os.path.join(HERE, "radar_shots.csv")
    new = not os.path.exists(path)
    with open(path, "a", newline="") as f:
        w = csv.writer(f)
        if new: w.writerow(["time", "ball_mph", "club_mph", "smash", "carry_yd_est", "snr_db"])
        w.writerow([shot["time"], shot["ball_mph"], shot["club_mph"] or "", shot["smash"] or "", shot.get("carry_yd") or "", shot["snr_db"]])
    with open(os.path.join(HERE, "last_radar_shot.json"), "w") as f:
        json.dump(shot, f)
    club = f"  club {shot['club_mph']} mph  smash {shot['smash']}" if shot["club_mph"] else ""
    carry = f"  ~{shot['carry_yd']} yd carry" if shot.get("carry_yd") else ""
    print(f"[{shot['time'][11:]}] ball {shot['ball_mph']} mph{club}{carry}", flush=True)


PAGE = """<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><title>Foretally radar</title>
<style>body{margin:0;background:#0e1b14;color:#f3ead7;font-family:system-ui;text-align:center}
.top{display:flex;justify-content:space-between;align-items:center;padding:14px 18px;border-bottom:1px solid rgba(201,162,74,.35);font-size:14px;letter-spacing:.08em}
.top b{color:#c9a24a}.live{color:#7bd389}.n{font-size:28vw;font-weight:800;line-height:1;color:#c9a24a;font-variant-numeric:tabular-nums}
.l{opacity:.7;font-size:4.5vw;letter-spacing:.05em}.row{display:flex;justify-content:space-around;margin-top:3vh}.s{font-size:12vw;font-weight:700;font-variant-numeric:tabular-nums}
.avg{display:flex;justify-content:space-around;margin:3vh 14px 0;padding:10px 0;border:1px solid rgba(201,162,74,.35);border-radius:12px;font-size:4vw}
.avg div b{display:block;font-size:6vw;color:#c9a24a}table{width:calc(100% - 28px);margin:2vh 14px 4vh;border-collapse:collapse;font-size:4vw;font-variant-numeric:tabular-nums}
th{opacity:.6;font-weight:500;padding:6px 0;border-bottom:1px solid rgba(255,255,255,.12)}td{padding:7px 0;border-bottom:1px solid rgba(255,255,255,.06)}td.b{color:#c9a24a;font-weight:700}</style>
<div class=top><span><b>FORETALLY</b> RADAR</span><span class=live id=st>● listening</span></div>
<div style="margin-top:4vh" class=l>BALL SPEED</div><div class=n id=b>–</div><div class=l>mph</div>
<div class=row><div><div class=s id=c>–</div><div class=l>club mph</div></div><div><div class=s id=m>–</div><div class=l>smash</div></div></div>
<div class=row style="margin-top:2.5vh"><div><div class=s id=cy>–</div><div class=l>carry yd <span id=src style="opacity:.6"></span></div></div><div><div class=s id=tt>–</div><div class=l>total yd</div></div></div>
<div class=avg><div>Avg ball<b id=ab>–</b></div><div>Avg club<b id=ac>–</b></div><div>Best<b id=bb>–</b></div></div>
<table><thead><tr><th>#</th><th>Time</th><th>Ball</th><th>Club</th><th>Smash</th><th>Carry</th></tr></thead><tbody id=rows><tr><td colspan=6 style="opacity:.6;padding:14px">waiting for a swing…</td></tr></tbody></table>
<script>const av=a=>a.length?(a.reduce((x,y)=>x+y,0)/a.length).toFixed(1):'–';
function show(s){if(!s.shot)return;b.textContent=s.shot.ball_mph;c.textContent=s.shot.club_mph??'–';m.textContent=s.shot.smash??'–';cy.textContent=s.shot.carry_yd?(s.shot.carry_src==='radar estimate'?'≈':'')+s.shot.carry_yd:'–';tt.textContent=s.shot.total_yd??'–';src.textContent=s.shot.carry_src==='radar+camera'?'(camera)':s.shot.carry_yd?'(est.)':'';
const r=s.recent||[],bs=r.map(x=>x.ball_mph),cs=r.map(x=>x.club_mph).filter(Boolean);ab.textContent=av(bs);ac.textContent=av(cs);bb.textContent=bs.length?Math.max(...bs):'–';
rows.innerHTML=r.map((x,i)=>`<tr><td>${s.count-i}</td><td>${x.time.slice(11,16)}</td><td class=b>${(+x.ball_mph).toFixed(1)}</td><td>${x.club_mph?(+x.club_mph).toFixed(1):'–'}</td><td>${x.smash??'–'}</td><td>${x.carry_yd?(x.carry_src==='radar estimate'?'≈':'')+x.carry_yd:'–'}</td></tr>`).join('')}
setInterval(async()=>{try{show(await (await fetch('/shot')).json());st.textContent='● listening';st.className='live'}catch(e){st.textContent='○ radar offline';st.className=''}},700)</script>"""


def serve(port):
    class H(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            try:   # the tracer writes the camera-based distance back into this file
                with open(os.path.join(HERE, "last_radar_shot.json")) as f:
                    disk = json.load(f)
                if LAST["shot"] and disk.get("epoch") == LAST["shot"].get("epoch") and disk.get("carry_src") == "radar+camera":
                    for d in (LAST["shot"], LAST["recent"][0] if LAST["recent"] else {}):
                        d.update(carry_yd=disk["carry_yd"], total_yd=disk["total_yd"], carry_src="radar+camera")
            except (OSError, ValueError, KeyError):
                pass
            body = json.dumps(LAST).encode() if self.path.startswith("/shot") else PAGE.encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json" if self.path.startswith("/shot") else "text/html")
            self.end_headers(); self.wfile.write(body)
        def log_message(self, *a): pass
    socketserver.TCPServer.allow_reuse_address = True
    srv = socketserver.ThreadingTCPServer(("", port), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    print(f"phone view: http://<pi address>:{port}")


# ---------------------------------------------------------------- modes
def live(cfg):
    import sounddevice as sd   # pip install sounddevice  (and: sudo apt install libportaudio2)
    sr, n = cfg["sample_rate"], cfg["window"]
    serve(cfg["status_port"])
    buf = np.zeros(0, dtype=np.float32)
    lock = threading.Lock()

    def cb(indata, frames, t, status):
        nonlocal buf
        with lock:
            buf = np.concatenate([buf, indata[:, 0].copy()])

    print(f"listening on input {cfg['device'] if cfg['device'] is not None else '(default)'} at {sr} Hz – swing away. Ctrl+C to stop.")
    run, quiet, done_upto = [], 0, 0.0
    with sd.InputStream(device=cfg["device"], channels=1, samplerate=sr, dtype="float32", callback=cb, blocksize=cfg["hop"]):
        t0 = 0.0
        while True:
            time.sleep(0.05)
            with lock:
                if len(buf) < n + cfg["hop"]:
                    continue
                chunk = buf; keep = (len(buf) - n) // cfg["hop"] * cfg["hop"]
                buf = buf[keep:]
            for t, f, snr in spectrogram_peaks(chunk, cfg):
                if t >= keep / sr:
                    break
                if snr >= cfg["snr_db"]:
                    run.append((t0 + t, f, snr)); quiet = 0
                else:
                    quiet += 1
                    if run and quiet > 6:
                        s = analyse(run, cfg)
                        if s: record(s, cfg)
                        run = []
            t0 += keep / sr


def read_wav(path):
    import wave
    with wave.open(path) as w:
        sr, ch, sw = w.getframerate(), w.getnchannels(), w.getsampwidth()
        raw = w.readframes(w.getnframes())
    x = np.frombuffer(raw, dtype={1: np.int8, 2: np.int16, 4: np.int32}[sw]).astype(np.float32)
    if ch > 1: x = x.reshape(-1, ch)[:, 0]
    return x / (np.max(np.abs(x)) or 1), sr


def fake_swing(cfg, club=102.0, ball=149.0, sr=48000):
    """Half a second of noise with a club tone sweeping up to `club` mph, then the ball at `ball` mph, slowing a little."""
    rng = np.random.default_rng(7)
    k = hz_per_mph(cfg)
    x = rng.normal(0, 0.05, int(sr * 0.6)).astype(np.float32)
    def tone(start, dur, f0, f1, amp):
        i0, m = int(start * sr), int(dur * sr)
        u = np.linspace(0, 1, m); f = f0 + (f1 - f0) * np.sin(u * np.pi / 2)   # speeds up, then levels off near impact like a real swing
        ph = 2 * np.pi * np.cumsum(f) / sr
        x[i0:i0 + m] += (amp * np.sin(ph) * np.hanning(m) ** 0.3).astype(np.float32)
    tone(0.15, 0.06, club * 0.75 * k, club * k, 0.5)       # downswing speeding up to impact
    tone(0.21, 0.10, ball * k, ball * 0.97 * k, 0.8)        # ball leaving
    return x


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("mode", choices=["test", "devices", "live", "wav"])
    ap.add_argument("file", nargs="?")
    a = ap.parse_args()
    cfg = load_cfg()
    if a.mode == "devices":
        import sounddevice as sd
        print(sd.query_devices()); return
    if a.mode == "test":
        print(f"{hz_per_mph(cfg):.1f} Hz per mph at {cfg['radar_ghz']} GHz")
        ok = True
        for club, ball in [(102, 149), (85, 124), (115, 170)]:
            shots = find_shots(spectrogram_peaks(fake_swing(cfg, club, ball, cfg["sample_rate"]), cfg), cfg)
            s = shots[0] if shots else None
            good = s and abs(s["ball_mph"] - ball) < 1.5 and s["club_mph"] and abs(s["club_mph"] - club) < 2
            ok &= bool(good)
            print(f"  fake swing club {club} / ball {ball}  ->  read {s and s['club_mph']} / {s and s['ball_mph']}  smash {s and s['smash']}  {'OK' if good else 'MISS'}")
        print("all good" if ok else "something's off"); sys.exit(0 if ok else 1)
    if a.mode == "wav":
        x, sr = read_wav(a.file); cfg["sample_rate"] = sr
        shots = find_shots(spectrogram_peaks(x, cfg), cfg)
        for s in shots: record(s, cfg)
        if not shots: print("no swings found – check the amplifier gain and that the radar faces the ball")
        return
    live(cfg)


if __name__ == "__main__":
    main()
