# bluelinky

Instructions for any coding agent working in this repo.

## What this is

A fork of [Hacksore/bluelinky](https://github.com/Hacksore/bluelinky), an
unofficial Node.js wrapper for Hyundai Bluelink, with a fuel, battery and tire
monitor built on top. The monitor is the part in use.

- `src/`: the library, plus the monitor's helpers and its SQLite history
  (`src/vehicle-db.ts`).
- `monitor.ts`: the scheduled check. `deployment/crontab` runs it.
- `status-json.ts`: prints the newest stored reading as JSON for another
  program to read.
- `alert-backends.ts`: where alerts are sent.
- `deployment/` and `Dockerfile`: how it runs. Read `deployment/README.md`
  before changing either.

`README.md` explains why the monitor behaves as it does, and `WHATS_FUEL.md`
has the history.

## Checks

Run these before pushing. CI runs the same ones, along with a Prettier check
over the TypeScript files.

```bash
npm ci
npm run lint
npm run typecheck
npm test
npm run build
```

`pre-commit install` sets up both the commit and push hooks.

## Rules

- Write TypeScript, and add or update a test in `__tests__/` with any change in
  behaviour.
- Never commit a `.env` file or a credential. This repo is public.
- Do not run `npm run monitor`, `npm run monitor-fuel`, `npm run get-fuel` or
  any `debug*` or `test-alert*` script as a check. They can contact the real
  car's account or send real alerts. The tests need neither.
- `status-json.ts` must not call Hyundai. It reads the database, read-only.
- Its output is an interface. `vehicle`, `range_miles` and `reported_at` are
  required by the program that reads it. Leave an optional field out when it
  has no value; do not send null.
- `reported_at` is when the car last reported, not when the monitor ran.
- `tsx` is a runtime dependency, because the scheduled job runs through it. Do
  not move it to `devDependencies`.
- Changing the Node version in `Dockerfile` means changing the CI matrix too. A
  test compares them.
- Work on a branch and open a pull request against this fork, not upstream.
