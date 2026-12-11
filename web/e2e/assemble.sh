#!/bin/sh
# Turns the screencast frames from demo.mjs into an H.264 MP4 (1080p, 30 fps).
set -e
cd "$(dirname "$0")/demo"
ffmpeg -y -loglevel error -f concat -safe 0 -i frames.txt \
  -vf "scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=0xEDF0F4,fps=30,format=yuv420p" \
  -c:v libx264 -preset veryfast -crf 18 -movflags +faststart allot-demo.mp4
ffprobe -v error -show_entries format=duration -of csv=p=0 allot-demo.mp4
