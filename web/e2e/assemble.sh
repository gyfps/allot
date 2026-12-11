#!/bin/sh
# Page frames (1920×900) over a caption band (1920×180) → H.264 MP4, 1080p, 30 fps.
set -e
cd "$(dirname "$0")/demo"
ffmpeg -y -loglevel error -f concat -safe 0 -i frames.txt -f concat -safe 0 -i caps.txt \
  -filter_complex "[0:v]scale=1920:900:force_original_aspect_ratio=decrease,pad=1920:900:(ow-iw)/2:(oh-ih)/2:color=0xEDF0F4,fps=30[a];[1:v]scale=1920:180,fps=30[b];[a][b]vstack=inputs=2,format=yuv420p" \
  -c:v libx264 -preset veryfast -crf 18 -movflags +faststart -shortest allot-demo.mp4
ffprobe -v error -show_entries format=duration -of csv=p=0 allot-demo.mp4
