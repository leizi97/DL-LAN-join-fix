# Dying Light LAN Fix

Fixes Dying Light (new version) LAN co-op over Radmin VPN.

## Problem

The new version introduced a discovery port (20111) separate from the game port (20101). Due to a bug, the client sends connection packets to **port 0** instead of port 20101, causing an immediate ICMP "Port unreachable" rejection from the server.

## Solution

Uses [Frida](https://frida.re) to hook `sendto` / `WSASendTo` inside the game process and transparently rewrite the destination port from 0 to 20101 before the packet reaches the network stack.

No VPN change required — works with Radmin VPN.

## Usage

1. Launch Dying Light
2. Run `launch.exe` **as Administrator**
3. Join your friend's game normally

Only the **client** (the player joining) needs to run the fix. The host does not.

## Build from source

**Requirements**
```bash
pip install frida pyinstaller
```

**Build**
```bash
pyinstaller --onefile --add-data "hook.js;." launch.py
```

Output: `dist\launch.exe`
