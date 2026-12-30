#!/usr/bin/env python3
"""Ball flight: carry and total distance from ball speed + launch angle (+ side angle).

Ball speed comes from the radar, launch and side angles from the tracer camera. Spin isn't measured
(the radar can't see it), so it's estimated from launch angle the way typical shots go: low launch = driver
spin (~2,600 rpm), high launch = wedge spin (~9,000 rpm). Air is thinner up high, so altitude matters:
Burlington's ~4,170 ft adds about 6% carry over sea level.

  python3 flight.py 150 12          ball speed 150 mph, launch 12 degrees
  python3 flight.py 150 12 --alt 0  same shot at sea level
  python3 flight.py test            check against known numbers
"""
import argparse
import math

MASS = 0.04593          # kg
DIAM = 0.04267          # m
AREA = math.pi * (DIAM / 2) ** 2
G = 9.81
MPH = 0.44704           # m/s per mph
YD = 1.09361            # yards per metre


def air_density(alt_ft=0.0, temp_f=70.0):
    """kg/m^3 from altitude and temperature (standard pressure lapse)."""
    alt_m = alt_ft * 0.3048
    p = 101325 * (1 - 2.25577e-5 * alt_m) ** 5.25588
    t = (temp_f - 32) * 5 / 9 + 273.15
    return p / (287.05 * t)


def spin_guess(launch_deg, ball_mph, smash=None):
    """Typical backspin. Smash factor (from the radar's club speed) tells driver from irons; otherwise go by launch."""
    if smash:
        if smash >= 1.43:   # driver
            base = 2400 + 120 * max(0, launch_deg - 10)
        elif smash >= 1.37: # fairway wood / hybrid / long iron
            base = 3800 + 180 * max(0, launch_deg - 11)
        elif smash >= 1.28: # mid / short iron
            base = 6000 + 200 * max(0, launch_deg - 15)
        else:               # wedge
            base = 8800
        return min(10500, base)
    pts = [(8, 2300), (11, 2600), (13, 3000), (15, 4500), (17, 6000), (19, 6800), (22, 7600), (26, 8600), (30, 9200), (40, 9800)]
    if launch_deg <= pts[0][0]:
        return pts[0][1]
    if launch_deg >= pts[-1][0]:
        return pts[-1][1]
    for (a0, r0), (a1, r1) in zip(pts, pts[1:]):
        if a0 <= launch_deg <= a1:
            return r0 + (r1 - r0) * (launch_deg - a0) / (a1 - a0)


def fly(ball_mph, launch_deg, side_deg=0.0, spin_rpm=None, alt_ft=4170, temp_f=70, wind_mph=0.0, smash=None):
    """Simulate the flight. wind_mph > 0 is helping (downwind). Returns carry/total yards, apex, landing angle."""
    if not ball_mph or ball_mph <= 0 or launch_deg is None:
        return None
    rho = air_density(alt_ft, temp_f)
    spin = spin_rpm or spin_guess(launch_deg, ball_mph, smash)
    w = spin * 2 * math.pi / 60
    v0 = ball_mph * MPH
    la = math.radians(launch_deg)
    vx, vy = v0 * math.cos(la), v0 * math.sin(la)
    x = y = 0.0
    apex = 0.0
    dt = 0.002
    wind = wind_mph * MPH
    t = 0.0
    while t < 15:
        rvx = vx - wind
        v = math.hypot(rvx, vy)
        s = (DIAM / 2) * w / max(v, 1e-6)           # spin factor
        cd = 0.22 + 0.30 * s                       # drag grows with spin (fit to TrackMan reference shots)
        cl = 0.50 * s ** 0.3                       # lift from backspin
        k = 0.5 * rho * AREA / MASS * v
        ax = -k * (cd * rvx + cl * vy)
        ay = -k * (cd * vy - cl * rvx) - G
        vx += ax * dt; vy += ay * dt
        x += vx * dt; y += vy * dt
        apex = max(apex, y)
        w *= (1 - 0.04 * dt)                       # spin decays ~4%/s
        t += dt
        if y < 0 and t > 0.1:
            break
    carry_m = x
    land = math.degrees(math.atan2(-vy, vx))
    # roll-out on firm-ish fairway: shallow landings run out more
    roll = 0.02 if land > 48 else 0.05 if land > 40 else 0.09 if land > 32 else 0.14
    carry = carry_m * YD
    side = carry * math.tan(math.radians(side_deg or 0))
    return {"carry_yd": round(carry), "total_yd": round(carry * (1 + roll)), "apex_ft": round(apex * 3.281),
            "land_deg": round(land), "spin_rpm": round(spin), "side_yd": round(side), "flight_s": round(t, 1)}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("speed", help="ball speed mph, or 'test'")
    ap.add_argument("launch", nargs="?", type=float, default=12)
    ap.add_argument("--side", type=float, default=0)
    ap.add_argument("--spin", type=float)
    ap.add_argument("--alt", type=float, default=4170)
    ap.add_argument("--smash", type=float)
    a = ap.parse_args()
    if a.speed == "test":
        # sea-level reference shots (TrackMan tour/amateur averages): speed, launch, spin -> carry
        refs = [("driver", 167, 10.9, 2686, 275), ("driver (avg amateur)", 132, 12.6, 3275, 214),
                ("6-iron", 127, 14.0, 6231, 183), ("PW", 102, 24.2, 9304, 136)]
        ok = True
        for name, sp, la, rpm, want in refs:
            r = fly(sp, la, spin_rpm=rpm, alt_ft=0)
            err = r["carry_yd"] - want
            ok &= abs(err) <= max(9, want * 0.05)
            print(f"  {name:22s} {sp} mph {la}°  -> carry {r['carry_yd']} yd (reference {want}, {err:+d})")
        b = fly(150, 12, alt_ft=4170); s = fly(150, 12, alt_ft=0)
        print(f"  150 mph driver: sea level {s['carry_yd']} yd, Burlington {b['carry_yd']} yd")
        print("all good" if ok else "check the model")
        raise SystemExit(0 if ok else 1)
    r = fly(float(a.speed), a.launch, a.side, a.spin, a.alt, smash=a.smash)
    print(r)


if __name__ == "__main__":
    main()
