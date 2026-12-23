#!/bin/bash
pkill -f "time-tracker/src/server.js" 2>/dev/null || pkill -f "src/server.js" 2>/dev/null
echo "Трекер времени остановлен."
sleep 1
