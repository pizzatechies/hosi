#!/bin/bash
# Runs inside the backup container. Checks every hour whether today's copy exists, and makes it if not.
umask 077
trap 'exit 0' TERM INT
today() { [ -s "$1" ] && [ "$(date -r "$1" +%F)" = "$(date +%F)" ]; }
while true; do
  day="/backups/day-$(date +%u-%a).dump" month="/backups/month-$(date +%m).dump"
  if ! today "$day"; then
    if pg_dump --format=custom --no-owner --file=/backups/unfinished.dump && mv /backups/unfinished.dump "$day"; then
      echo "Saved $day"
      # The month's file follows the newest copy, so it ends up holding the last day of that month.
      cp "$day" /backups/unfinished.dump && mv /backups/unfinished.dump "$month"
    else
      echo "BACKUP FAILED. Trying again in an hour." >&2
    fi
  fi
  sleep 3600 & wait $!
done
