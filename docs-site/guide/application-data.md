---
title: Application data location
source: docs/README-FULL.md#application-data-location
---

# Application data location

The **Context → Application data** card changes the directory used for application data
(config, libraries, project registry, and projects). The directory passed at launch with
`BROOK_APP_DATA` or `--app-data` (default `./app-data`) is the launch directory. Saving a
different app data directory writes a locator file `<launch-dir>/app-data-location.yaml`
and takes effect after Brook restarts; the running process keeps using its current
directory until then.

- If the target already contains a `config.yaml`, Brook switches to that existing
  application data directory without copying.
- If the target is new or empty, Brook copies the current application data there once at
  the next start and rewrites stored paths in `config.yaml` and `projects.json` that
  pointed into the old directory. The old directory is left in place as a backup.
  Disable **Copy existing data** to start from a fresh default configuration instead.
- Resetting the directory to the launch directory removes the locator file.

The locator is a launch-directory setting: launching with a different `--app-data` ignores
it, and a worker process refuses to start while a copy is pending so the coordinator can
apply it first.
