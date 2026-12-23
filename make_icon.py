#!/usr/bin/env python3
"""Erzeugt das App-Icon (1024x1024 PNG) für die iOS-Hülle: dunkler Grund, Neon-Blitz wie public/icon.svg."""
import math
import struct
import sys
import zlib

S = 1024
# Blitz-Polygon aus public/icon.svg (viewBox 32) mal 32
POLY = [(18, 4), (8, 18), (14, 18), (12, 28), (22, 14), (16, 14)]
POLY = [(x * 32.0, y * 32.0) for x, y in POLY]
SUB = 4


def spans_at(ys):
    xs = []
    n = len(POLY)
    for i in range(n):
        x1, y1 = POLY[i]
        x2, y2 = POLY[(i + 1) % n]
        if (y1 <= ys < y2) or (y2 <= ys < y1):
            xs.append(x1 + (ys - y1) * (x2 - x1) / (y2 - y1))
    xs.sort()
    return [(xs[i], xs[i + 1]) for i in range(0, len(xs) - 1, 2)]


def coverage_row(y):
    row = [0.0] * S
    for k in range(SUB):
        ys = y + (k + 0.5) / SUB
        for a, b in spans_at(ys):
            if b <= 0 or a >= S:
                continue
            a = max(a, 0.0)
            b = min(b, float(S))
            for px in range(int(math.floor(a)), min(S, int(math.floor(b)) + 1)):
                lo = max(a, px)
                hi = min(b, px + 1)
                if hi > lo:
                    row[px] += (hi - lo) / SUB
    return row


def clamp(v):
    return 0 if v < 0 else (255 if v > 255 else int(v + 0.5))


def main(path):
    raw = bytearray()
    cx, cy = 512.0, 470.0
    for y in range(S):
        raw.append(0)  # Filtertyp 0
        cov = coverage_row(y)
        for x in range(S):
            dx = x + 0.5 - cx
            dy = y + 0.5 - cy
            d = math.sqrt(dx * dx + dy * dy)
            g = max(0.0, 1.0 - d / 660.0)
            g = g * g
            # Grundfarbe #04060d plus violett-blauer Schein
            r = 4 + 34 * g
            gg = 6 + 16 * g
            b = 13 + 92 * g
            c = cov[x]
            if c > 0:
                r = r + (0 - r) * c
                gg = gg + (212 - gg) * c
                b = b + (255 - b) * c
            raw.extend((clamp(r), clamp(gg), clamp(b), 255))

    def chunk(tag, data):
        c = struct.pack(">I", len(data)) + tag + data
        return c + struct.pack(">I", zlib.crc32(tag + data) & 0xffffffff)

    png = b"\x89PNG\r\n\x1a\n"
    png += chunk(b"IHDR", struct.pack(">IIBBBBB", S, S, 8, 6, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(bytes(raw), 9))
    png += chunk(b"IEND", b"")
    with open(path, "wb") as f:
        f.write(png)
    print("geschrieben:", path, len(png), "Byte")


if __name__ == "__main__":
    main(sys.argv[1])
