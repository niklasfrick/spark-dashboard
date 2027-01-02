#!/bin/sh
# Stands in for Chromium in the agents' image. The Dockerfile says why.
exec "$0.real" --no-sandbox --no-zygote "$@"
