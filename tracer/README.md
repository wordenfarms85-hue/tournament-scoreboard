# Foretally tee-shot tracer

A Raspberry Pi 5 + camera behind the tee. It catches every tee shot, draws the tracer line,
and plays the replay on that hole's board (and in the leaderboard's "Tee shot replays").

## What you need
- Raspberry Pi 5 (8GB) with Active Cooler, 27W power supply, 64GB microSD
- Arducam IMX296 color global shutter camera (comes with its lens) + Pi 5 camera cable (22-pin to 15-pin)
- A tripod or pole, about 1.5 m (5 ft) high, 3 m (10 ft) straight behind the tee

## 1. Set up the memory card (once)
1. On a computer, install **Raspberry Pi Imager** (raspberrypi.com/software).
2. Choose: Raspberry Pi 5 → **Raspberry Pi OS (64-bit)** → your microSD card.
3. Click the gear / "Edit settings":
   - hostname: `tracer8` (any name)
   - username `aj` and a password you choose
   - your Wi-Fi name and password (or phone hotspot)
   - Services: **turn on SSH**
4. Write the card, put it in the Pi, plug in the camera cable (contacts toward the board), power on.

## 2. Install the tracer (once)
From a phone (Termius app) or computer, connect: `ssh aj@tracer8.local`, then paste:

```
sudo apt update && sudo apt install -y python3-picamera2 python3-opencv python3-scipy python3-requests ffmpeg git
git clone https://github.com/wordenfarms85-hue/tournament-scoreboard.git
cd tournament-scoreboard/tracer
cp config.example.json config.json
```

Check the camera works: `rpicam-hello --list-cameras` should list an **imx296**.

## 3. Settings (config.json)
`nano config.json` and set:
- `event`: the event code (the `?e=` part of the event link)
- `hole`: which hole this box is on
- `sponsor`: hole sponsor name (printed on the clip)
- `device_key`: the key AJ was given (each box gets its own)
- `camera`: `height_m` (lens height off the ground) and `behind_m` (distance from the camera to the ball). Measure these; they make the tracer land in the right spot.

## 4. Try it on a phone video first
Film a drive from right behind the golfer, phone held still at chest height. Copy it to the Pi, then:

```
python3 tracer.py video my_drive.mp4            # makes clips/my_drive_traced.mp4
python3 tracer.py video my_drive.mp4 --upload   # also sends it to the hole board
```

## 5. Live at the tee
```
python3 tracer.py live
```
- Open `http://tracer8.local:8080` on your phone to aim the camera. The ball on the tee gets a circle: orange = found it, green = ready.
- Every shot is traced and sent to the board automatically. Clips are also saved in `clips/`.

To make it start on its own when plugged in:
```
sudo cp foretally-tracer.service /etc/systemd/system/ && sudo systemctl enable --now foretally-tracer
```

## Testing without a camera
`python3 make_test_shot.py test.mp4` makes a fake tee shot; `python3 tracer.py video test.mp4` traces it.
