#!/bin/sh
# BARBERX — respaldo local del archivo SQLite.
# Uso: sh scripts/backup.sh
# Copia data/barberia.db a backups/barberia-YYYYMMDD-HHMMSS.db
# En Render free, la base es efímera: exporta también el CSV del panel
# (GET /api/<slug>/export) antes de cada redeploy. No subas backups/ a Git.
set -eu
cd "$(dirname "$0")/.."
mkdir -p backups
TS=$(date +%Y%m%d-%H%M%S)
cp data/barberia.db "backups/barberia-$TS.db"
echo "Respaldo guardado en backups/barberia-$TS.db"
