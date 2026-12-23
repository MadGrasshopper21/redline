# Redline

A desktop app for Linux gamers with an NVIDIA GPU. It puts your game library, playtime, FPS history, GPU tuning, system specs, updates and themes in one window.

![Tuning page](docs/tuning.png)

## Features

- **Games:** finds installed Steam and Lutris games plus desktop shortcuts, with artwork and playtime
- **FPS history:** records average FPS, 1% lows and 0.1% lows for each session through MangoHud
- **Tuning:** power limit, clock offsets, clock cap and fan curve through LACT. Changes undo themselves unless you confirm them
- **Profiles:** switches GPU profiles automatically when a game starts
- **System:** specs, driver status, and system, AUR and Flatpak updates
- **Themes:** seven themes and a custom accent color

## Install

Download the AppImage from Releases, make it executable and run it. You also need:

- [LACT](https://github.com/ilya-zlobintsev/LACT) with its `lactd` service running, for tuning and GPU readings
- [MangoHud](https://github.com/flightlessmango/MangoHud), for FPS history

Built and tested on CachyOS with an RTX 5070. The system update page works on Arch-based distributions. Clock tuning is NVIDIA only.

## Run from source

Install Python 3.12 or newer and PySide6 with QtWebEngine, then run `python3 redline.py`. To build the AppImage, run `packaging/build.sh`.

Your data stays in `~/.local/share/redline`. Redline is not affiliated with AMD or NVIDIA.
