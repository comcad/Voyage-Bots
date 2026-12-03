#!/bin/sh
# Restarts the service outside docker on this machine (for development), logging to ../voyage-bots-work/service.log.
cd "$(dirname "$0")/.." || exit 1
pkill -f "[n]ode src/main.mjs" 2>/dev/null; sleep 2
mkdir -p ../../voyage-bots-work
nohup node src/main.mjs > ../../voyage-bots-work/service.log 2>&1 &
sleep 4; tail -3 ../../voyage-bots-work/service.log
