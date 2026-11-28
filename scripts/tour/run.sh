#!/bin/bash
T=$1
rm -rf $T/shots $T/profile $T/state $T/video.mp4
Xvfb :99 -screen 0 1600x1000x24 -nolisten tcp >/dev/null 2>&1 &
XPID=$!
sleep 2
export DISPLAY=:99
ffmpeg -y -loglevel error -f x11grab -video_size 1600x1000 -framerate 25 -i :99 -c:v libx264 -preset veryfast -crf 23 -pix_fmt yuv420p $T/video-raw.mp4 < /dev/null &
FPID=$!
cd $T && node tour.js $T 2>&1 | grep -v -i "dbus\|gpu\|viz"
echo "TOUR EXIT ${PIPESTATUS[0]}"
sleep 1
kill -INT $FPID; wait $FPID
kill $XPID
ls -la $T/video-raw.mp4
