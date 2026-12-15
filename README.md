# bluelinky

An unofficial nodejs API wrapper for Hyundai BlueLink

[![npm](https://img.shields.io/npm/v/bluelinky.svg)](https://www.npmjs.com/package/bluelinky)
[![Discord](https://img.shields.io/discord/652755205041029120)](https://discord.gg/HwnG8sY)

## This Fork

This fork contains a fuel monitoring tool built on top of the Bluelink API.
`monitor-fuel.js` checks a 2020 Hyundai Santa Fe for two low-fuel thresholds
and sends a push notification (via ntfy) when the level drops below them.
A Dockerfile and docker-compose setup run the monitor as a cron job on the homelab.

See [WHATS_FUEL.md](WHATS_FUEL.md) for detailed history.

## Homelab Deployment

Credentials are managed via **Ansible Vault** in the
[homelab](https://github.com/tclancy/homelab) repo. Never commit a `.env` file.

### How credentials work

Secrets live in `ansible/group_vars/plexpi/vault.yml` (encrypted). Plain-text
variable names in `vars.yml` reference them as `{{ vault_bluelinky_* }}`. An
Ansible template (`bluelinky.env.j2`) renders the `.env` file on deploy.

To add or rotate a credential:

```bash
# Add a new vault entry
ansible-vault encrypt_string 'value' --name 'vault_bluelinky_username'
# Then paste into vault.yml and run:
itguy deploy bluelinky
```

### Deploying (intent — see "Deploying by hand" for what runs today)

```bash
itguy deploy bluelinky          # pulls latest code, templates .env, restarts container
itguy deploy bluelinky --force  # force-recreate (rebuilds image from source)
```

Neither of these works on plexpi as of 2026-10-08: there is no itguy config
file on that box. Use the by-hand recipe below until the itguy block under it
is real.

### itguy integration

Add to `~/.config/itguy/itguy.toml` on plexpi:

```toml
[services.bluelinky]
tag = "bluelinky"
strategy = "image-pull"
compose_dir = "/home/pi/bluelinky"
```

> **The checkout is `/home/pi/bluelinky`, not `/home/pi/fuelbot`.** This block
> said `fuelbot` until 2026-09-22 and no such directory has ever existed on the
> box. It was copied out of here into a parsons-pulse design memo and became
> one of the two candidate paths that homelab #498 was sent to go and find.
>
> **`compose_dir` is the checkout root, not `deployment/`.** The tracked
> compose file moved to `/home/pi/bluelinky/docker-compose.yml` in #18, because
> compose takes the project name — and therefore the `bluelinky_fuel-state`
> volume that holds the history — from the directory the compose file sits in.
> `deployment/` gets you project `deployment` and an empty volume. The
> `deployment/README.md` section "Where the compose file lives" has the
> measurement.
>
> **Nothing on the box is deployed this way today.** Measured 2026-10-08:
> there is still no `~/.config/itguy/itguy.toml` on plexpi, so the itguy block
> remains intent. Use "Deploying by hand" below.

### Deploying by hand (what the box actually does)

```sh
ssh plexclaude 'cd ~/bluelinky && git pull --ff-only && docker compose up -d --build'
```

**`--build` is required, not optional.** The Dockerfile `COPY . .`s the source
into the image, so `docker compose restart` re-runs the old code with a
straight face. The named volume `bluelinky_fuel-state` survives a recreate,
which is what keeps the history.

## Machine-readable status (`npm run status-json`)

```sh
npm run --silent status-json
{"vehicle":"2020 SANTA FE","range_miles":236,"reported_at":"2026-10-07T21:24:54.000Z","battery_12v_percent":84,"tire_pressure_warning":{"front_left":false,"front_right":false,"rear_left":false,"rear_right":false,"all":false}}
```

One JSON object on stdout, for
[parsons-pulse](https://github.com/tclancy/parsons-pulse)'s fuel producer,
which runs it as `FUEL_STATUS_COMMAND` and posts the result to the fridge
dashboard. On the box:

```sh
docker exec bluelinky-fuel-monitor npx tsx /app/status-json.ts
```

**Prefer that form over `npm run`.** npm prints its `> bluelinky@10.0.0 status-json` banner to **stdout**, and the producer does `json.loads()` on the
whole stream — so the npm form works only with `--silent`, and a later edit
that drops the flag is a silent outage rather than an error.

**It does not call Hyundai.** It reads the newest row of the SQLite history
that `monitor.ts` already writes hourly, so it costs no extra API traffic, no
12V drain, and no second copy of the credentials. It opens the database
**read-only**, which also means it will not create a missing one — an unmounted
state volume stays distinguishable from "no readings yet". It honours
`VEHICLE_DB_PATH` exactly as `monitor.ts` does; note that `docker exec` does
not source `/app/.env`, so if you set that variable you must also pass it with
`-e`.

Exit codes, which are the diagnostic:

| Code | Meaning                                                                                                                                                     |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | a JSON object on stdout                                                                                                                                     |
| 1    | the database could not be opened, could not be queried, its newest row has no `car_reported_at`, or that row is more than 3.5 hours old — stderr says which |

The last one is the alarm for a dead monitor. A failed `monitor.ts` run writes
no row, so an old newest row means the hourly checks are failing. Exit 1 fails
the producer's systemd unit, and that is what sends the alert.

`reported_at` is **`checks.car_reported_at`** — when the _car_ last reported to
Hyundai — and never `checks.ts`, which is when the monitor ran. The two really
do differ: on 2026-09-22 the 14:00 ET check read a car that had last reported
at 12:36 ET. The dashboard asks both questions separately, greying the row when
the producer stops (3h15m) and dating the number when the car goes quiet
(3 days). Mapping check time onto `reported_at` would collapse the second into
the first, so a car that had not phoned home in a week would render as a
confident, fresh number.

Rows written before that column existed have a null in it and are **not**
emitted; falling back to `ts` is exactly the bug above. `deployment/entrypoint.sh`
runs a check on container start, so after a rebuild a usable row lands
immediately rather than at the next `:00` — but until one does, the command
exits 1, which the producer reads as an unreachable car rather than a healthy
tick.

### The two optional fields

`vehicle`, `range_miles` and `reported_at` are the three the producer requires;
a missing one is indistinguishable, there, from a car it could not reach.
`battery_12v_percent` and `tire_pressure_warning` are **optional, and omitted
rather than nulled** when the newest check has no value for them. The producer
picks fields by name, so an old producer ignores a new key and a new producer
reads an absent key as `None` — which is what makes this boundary deployable in
either order.

| Key                     | Source                                                                         | Omitted when                                                  |
| ----------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| `battery_12v_percent`   | `checks.battery_12v_pct` ← `status.engine.batteryCharge12v` (`battery.batSoc`) | the column is absent (pre-migration row) or the value is null |
| `tire_pressure_warning` | the `tpms_readings` row whose `check_id` is that check                         | that check has no TPMS row                                    |

Two things it is worth not mistaking:

- **It is the 12V starter battery, not a traction battery.** The car is an ICE
  Santa Fe; `batSoc` is the accessory battery the starter draws on.
- **The tire fields are lamps, not pressures.** A `refresh: false` status carries
  no PSI or kPa of any kind — only the five `tirePressureLamp` flags — and `all`
  is plausibly the dash master lamp rather than "all four are low", so nothing
  here should be rendered as a per-wheel pressure or as a claim about all four.
  `oil` is absent from the response entirely.

A `0` battery reading is **emitted, not omitted.** A flat 12V is the single most
worth-reporting value this field carries, and it is the one a truthiness guard
drops.

The tire lamps are read **by** the newest check's id, never as "the newest TPMS
row". The two differ exactly when the newest check has no TPMS row, and the
difference is a document pairing this poll's range with an earlier poll's tire
state — both halves looking equally fresh. `monitor.ts` now writes the check and
its TPMS row in one transaction, so that window no longer opens on a crash.

**That transaction changes which thing you lose when the TPMS insert fails.**
Before, the check row survived and `status-json` still had this hour's range with
no tire state; now the check rolls back and the command serves last hour's
reading instead. The pairing is worth it — a mismatched pair reads as fresh and a
stale pair is dated by `reported_at` — but it is the behaviour to expect when
debugging a range that stopped moving while the monitor's log looks fine.

One asymmetry worth knowing before you debug the car: if the **monitor** stops
while the producer keeps running, the newest row stops moving and its
`car_reported_at` ages past the dashboard's 3-day window. The card will say the
car is quiet when what actually stopped is the container.

## Install

```sh
npm install bluelinky
```

## Example

```javascript
const { BlueLinky } = require('bluelinky');

const client = new BlueLinky({
  username: 'someguy@example.com',
  password: 'hunter1',
  brand: 'hyundai',
  region: 'US',
  pin: '1234',
});

client.on('ready', async () => {
  const vehicle = client.getVehicle('5NMS55555555555555');
  try {
    const response = await vehicle.lock();
    console.log(response);
  } catch (err) {
    // log the error from the command invocation
  }
});

client.on('error', async err => {
  // something went wrong with login
});
```

## Debug locally

Ensure you have a `config.json` that matches the structure of the following, with your account details

```json
{
  "username": "email",
  "password": "password",
  "pin": "pin",
  "brand": "kia" or "hyundai",
  "vin": "vin",
  "useInfo": false
}
```

Run an install for all the dependencies, `npm install`

Now you can invoke the debug.ts script with `npm run debug`

### Git hooks

This repo uses [pre-commit](https://pre-commit.com) for lint/format checks at
both commit and push time. The hook types are declared in
`.pre-commit-config.yaml`, but installing them is local machine state:

```
pre-commit install
```

Re-run it even if you have installed before — the push hook was only declared
in #12, and `pre-commit install` does not add hook types retroactively.

**pre-commit is the only hook manager here. Do not reintroduce husky** (#11,
Tom's call 2026-10-10). From 2026-02-09 this repo carried **19 husky files** in
`.git/hooks` — 17 hook shims, two of them renamed `pre-commit.legacy` and
`pre-push.legacy`, plus husky's own `husky.sh` and `husky.local.sh` — with no
husky configuration behind any of them. Until 2026-05-15 nothing else was
installed, so every push ran a hook that resolved to nothing and exited 0:
worse than no hook, because it reads as a gate to anyone looking. From
2026-09-19 pre-commit's own `pre-push` was in place and did run the real
battery, but it _chained_ the dead shim rather than replacing it, so the shim
stayed live either way. `dispatch gates --install` deliberately refuses to
overwrite a pre-push hook it did not generate, so these had to be cleared by
hand.

Two consequences worth knowing:

- `pre-commit install` **chains** to a foreign hook rather than replacing it —
  it moves the existing file to `.git/hooks/<hook>.legacy` and keeps invoking
  it. So arming pre-commit over a husky shim leaves the shim live. If you have
  a `.git/hooks/pre-push.legacy` or `pre-commit.legacy` from before #11, delete
  it; nothing in this repo recreates a _husky_ one. A non-husky
  `pre-push.legacy` is a different matter and is expected on a machine with
  `init.templateDir` set — a fresh clone there arrives with a hook pre-commit
  did not write, which the next `pre-commit install` chains the same way. That
  one is also safe to delete.
- **husky is gone from `package-lock.json` too**, not just `package.json`. The
  lockfile's copy of the root manifest had been declaring
  `devDependencies.husky: ^4.2.5` all along, with the install record and 22
  exclusive transitives behind it. Removing it is **473 deletions, 0 additions
  and 0 version changes** — `npm install --package-lock-only` resolves nothing
  new, and `lockfileVersion` stays at 2. Verified by a from-scratch `npm ci`
  against the cleaned lockfile: `added 860 packages`, no `node_modules/husky`.
- **Beware a phantom whole-file lockfile diff.** `package-lock.json` is
  committed with CRLF line endings (19,047 of them) and there is no
  `.gitattributes`, while npm writes LF — so any `npm install` produces a diff
  that touches every line and hides whatever actually changed. That is what
  made the removal above look like a 38,567-line rewrite on first measurement.
  Convert npm's output back to CRLF before diffing, or before committing it.

If a JS-side hook is ever wanted, add it to `.pre-commit-config.yaml` as a
`local` / `language: system` hook beside the existing ESLint, tsc and Prettier
entries. `__tests__/hook-manager.spec.ts` fails if husky returns to
`package.json` **or** `package-lock.json` in any form;
`__tests__/pre-commit-config.spec.ts` pins the pre-commit declaration itself.

## Documentation

Checkout out the [docs](https://bluelinky.readme.io) for more info.

Important information for login problems:

- If you experience login problems, please logout from the app on your phone and login again. You might need to ' upgrade ' your account to a generic Kia/Hyundai account, or create a new password or PIN.
- After you migrated your Bluelink account to a generic Hyundai account, or your UVO account to a generic Kia account, make sure that both accounts have the same credentials (userid and password) to avoid confusion in logging in.

### EU specific options

EU has specific Bluelinky options :

- `language`: The language to use when login into the system, it will also change the laguage of your mobile app. `en` by default.
- `stampMode`: _Advanced_ The kind of stamping mechanism to use (`LOCAL` | `DISTANT`). `DISTANT` by default. :warning: though `LOCAL` seems to work properly, it's in beta for now.
- `stampFile`: _Advanced_ The `DISTANT` stamp source to use. `https://raw.githubusercontent.com/neoPix/bluelinky-stamps/master/${brand}-${appId}.v2.json` by default.

### Custom Stamps

In the EU region, stamps are used to sign every API queries. These stamps have a 1 week validity. Those stamps are using a tricky algorithm and cannot be replicated by Bluelinky and have to be generated by an external solution. An http call is performed to get the existing tokens. It is possible to specify an other path using the `stampFile` option. This path can be a local file prefixed by `file://` or from any webserver.

By default the case is 24H, but it can but customized at will. A nice trick is to run you own stamp generator http server and querying it regularly (with low cache timeout) for fresh stamps.

The JSON file must respect [this format](https://github.com/neoPix/bluelinky-stamps/blob/master/kia.json)

## Supported Features

- Lock
- Unlock
- Start (with climate control)
- Stop
- Status (full, parsed, cached)
- odometer
- location
- startCharge
- monthlyReport
- tripInfo
- EV: driveHistory
- EV: getChargeTargets
- EV: setChargeLimits

## Supported Regions

| [Regions](https://github.com/Hacksore/bluelinky/wiki/Regions)

## Show your support

Give a ⭐️ if this project helped you!

## Warnings

Using Bluelinky may result in draining your 12V battery when refreshing from the car too often.
Make sure you have read and understood the terms of use of your Kia or Hyundai account before using Bluelinky.
