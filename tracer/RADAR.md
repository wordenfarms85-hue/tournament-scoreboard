# Foretally radar: wiring and first test

Ball speed, club speed and smash factor from a $50 radar. No camera needed; if the tracer camera is running too, its clips get the radar speeds.

## Parts (what you ordered)
- **CDM324** 24 GHz doppler radar module
- **LM358** amplifier board(s)
- **3.5 mm plug to bare wires** (terminal) cable
- A **USB sound card with a mic input** (about $8 – the Pi has no audio input of its own)
- Jumper wires

## Wiring
The CDM324 puts out a tiny signal (a few millivolts). The LM358 boosts it so the sound card can hear it.

```
CDM324            LM358 amp board            3.5 mm plug           USB sound card
  VCC  -------->  VCC  <------ Pi 5V (pin 2)
  GND  -------->  GND  <------ Pi GND (pin 6) --> sleeve (ground)
  IF   -------->  IN+ (input)
                  OUT  ---- 10 µF cap (+ side to OUT) --> tip  ----> MIC jack
```

- Power the radar and amp from the Pi's **5 V** pin. The radar draws about 40 mA.
- Put a **10 µF capacitor** in series on the output (long leg toward the amp). It blocks the amp's DC so only the tone reaches the sound card. Any 1–47 µF electrolytic works.
- If your LM358 board has a **gain pot**, start in the middle. Too little gain = no reading; too much = it picks up people walking by.
- Keep the radar wires short (under 15 cm) and away from the Pi's power cable.

## Aiming
- Set the radar **behind the ball, 4–8 ft back**, pointing straight down the target line, about knee height.
- The flat face with the gold patches is the front. Nothing metal in front of it.
- If it has to sit off to the side, measure the angle and put it in `"angle_deg"` in config.json.

## First run
```
pip install sounddevice numpy --break-system-packages
sudo apt install libportaudio2
python3 radar.py test        # checks the math with fake swings – should say "all good"
python3 radar.py devices     # find the USB sound card's number
```
Put that number in config.json under `"radar": {"device": 1}`, then:
```
python3 radar.py live
```
Open `http://<pi address>:8081` on your phone for big ball speed / club speed / smash numbers.
Every shot is saved to `radar_shots.csv`.

## Check it against the FlightScope
Hit 10 balls with both running. Divide the FlightScope's average ball speed by the radar's average and put that number in `"scale"` (for example 1.03). Done once per radar.

## What it can't do
Doppler radar measures speed only. **No spin, launch angle or carry** from this module – the tracer camera estimates launch and carry; spin needs a launch monitor.

## Distance (radar + camera)
`flight.py` turns ball speed and launch angle into **carry and total yards**, with Burlington's altitude (thin air adds about 6–7%).
- **Radar + camera running:** radar ball speed + the camera's launch and side angles. Best number.
- **Radar only:** uses a typical launch for the club (told apart by smash factor). Shown with **≈**.
- Spin isn't measured, so it's estimated from launch and smash. Checked against TrackMan reference shots: within about 2–8 yards.
- Set your altitude, temperature and wind in config.json under `"flight"`.

Try it: `python3 flight.py 150 12 --smash 1.46` → carry and total for a 150 mph drive at 12°.
The phone page shows carry/total, and hole-board replays show ball mph, club mph, carry and total over the clip.
