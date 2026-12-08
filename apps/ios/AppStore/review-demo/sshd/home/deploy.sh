#!/bin/sh
# Sample deploy script
set -e
docker compose pull
docker compose up -d
echo "deployed $(date)"
