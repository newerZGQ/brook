---
title: Local run
source: docs/README-FULL.md#local-run-testing
---

# Local run

Run Brook directly on the machine from the built workspace:

```sh
bash deploy/local/run.sh start       # build, start in the background, wait for health
bash deploy/local/run.sh status      # process, URL, app data, health
bash deploy/local/run.sh logs        # follow the log
bash deploy/local/run.sh restart     # stop, rebuild, start again
bash deploy/local/run.sh stop        # stop (data is preserved)
bash deploy/local/run.sh test        # run pnpm verify (build + all tests)

# robust restart that discovers the current listener by port
bash deploy/local/restart.sh         # build first, then stop, start, verify health
bash deploy/local/restart.sh --no-build

# or through pnpm scripts
pnpm local start
pnpm local:stop
pnpm local:test
pnpm local:restart
```

`deploy/local/restart.sh` is intended for a shell that can see the real server
process (for example the DSH agent's danger-full-access shell). It finds the listener on
the configured port instead of trusting a possibly namespace-local PID file, builds
before stopping the old process, clears stale state files, then starts and health-checks
the replacement. When the server is started inside a PID-namespace sandbox,
`run.sh stop/restart` from another namespace cannot signal it; use this script with host
process visibility or run it from the host shell.

Local runs default to `127.0.0.1:18788` and `./app-data`; override with
`--port`, `--host`, or `--app-data DIR` (or `BROOK_PORT`, `BROOK_HOST`,
`BROOK_APP_DATA`). `--no-build` reuses existing build output and
`--foreground` keeps the process attached to the terminal. PID/log/state files
live under `.local/local-run/`.
