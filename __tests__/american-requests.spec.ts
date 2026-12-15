/**
 * What the US client puts on the wire, and what it says when that goes wrong.
 *
 * Both halves come from one outage (tclancy/homelab#819). From 2026-12-03
 * Hyundai's gateway answered `https://host//ac/v2/...` -- the doubled slash every
 * vehicle call carried -- with an empty-bodied 400. The client ignored the
 * status and handed the empty body to `JSON.parse`, so twelve days of logs said
 * `Unexpected end of JSON input` and nothing else.
 *
 * `got` is real here and talks to a local server. `vehicle.spec.ts` mocks it,
 * which is why a malformed URL was never visible to the suite.
 */
import * as http from 'http';
import { AddressInfo } from 'net';
import { inspect } from 'util';

import { AmericanController } from '../src/controllers/american.controller';
import AmericanVehicle from '../src/vehicles/american.vehicle';
import AMERICAN_STATUS_MOCK from './mock/americanStatus.json';

const USERNAME = 'driver@example.com';
const PASSWORD = 'hunter2-password';
const PIN = '90210';
const ACCESS_TOKEN = 'access-token-value';
const SECRETS = [USERNAME, PASSWORD, PIN, ACCESS_TOKEN];

interface Reply {
  status: number;
  body: string;
}

let server: http.Server;
let baseUrl: string;
let reply: Reply;
let requestedPaths: string[];

beforeAll(done => {
  server = http.createServer((req, res) => {
    requestedPaths.push(req.url ?? '');
    res.writeHead(reply.status);
    res.end(reply.body);
  });
  server.listen(0, '127.0.0.1', () => {
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    done();
  });
});

afterAll(done => {
  server.close(() => done());
});

beforeEach(() => {
  requestedPaths = [];
  reply = { status: 200, body: '{}' };
});

function controllerAt(url: string): AmericanController {
  const controller = new AmericanController({
    username: USERNAME,
    password: PASSWORD,
    pin: PIN,
    region: 'US',
    brand: 'hyundai',
    autoLogin: false,
    vehicleId: undefined,
  } as any);
  const environment = { ...controller.environment, baseUrl: url };
  jest.spyOn(controller, 'environment', 'get').mockReturnValue(environment);
  controller.session.accessToken = ACCESS_TOKEN;
  controller.session.tokenExpiresAt = Date.now() / 1000 + 300;
  return controller;
}

function vehicleAt(url: string): AmericanVehicle {
  return new AmericanVehicle(
    { vin: 'VIN', regId: 'REG', generation: '2', brandIndicator: 'H', engineType: 'ICE' } as any,
    controllerAt(url)
  );
}

async function failureOf(call: Promise<unknown>): Promise<Error> {
  try {
    await call;
  } catch (err) {
    return err as Error;
  }
  throw new Error('expected the call to fail, and it succeeded');
}

/** A port that was just free, so a connection to it is refused. */
async function closedPortUrl(): Promise<string> {
  const probe = http.createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise(resolve => probe.close(resolve));
  return `http://127.0.0.1:${port}`;
}

describe('US vehicle request URLs', () => {
  const calls: Array<[string, string, (v: AmericanVehicle) => Promise<unknown>]> = [
    ['status', '/ac/v2/rcs/rvs/vehicleStatus', v => v.status({ refresh: false, parsed: true })],
    ['odometer', `/ac/v2/enrollment/details/${USERNAME}`, v => v.odometer()],
    ['location', '/ac/v2/rcs/rfc/findMyCar', v => v.location()],
    ['start', '/ac/v2/rcs/rsc/start', v => v.start({} as any)],
    ['stop', '/ac/v2/rcs/rsc/stop', v => v.stop()],
    ['lock', '/ac/v2/rcs/rdo/off', v => v.lock()],
    ['unlock', '/ac/v2/rcs/rdo/on', v => v.unlock()],
  ];

  it.each(calls)('%s requests exactly %s', async (_name, expectedPath, call) => {
    // The stub's `{}` is not a valid answer for every call; only the URL matters.
    await call(vehicleAt(baseUrl)).catch(() => undefined);
    expect(requestedPaths).toEqual([expectedPath]);
  });
});

describe('US status() when Hyundai does not return a status', () => {
  const status = () => vehicleAt(baseUrl).status({ refresh: false, parsed: true });

  it('reads a good reply (control)', async () => {
    reply = { status: 200, body: JSON.stringify({ vehicleStatus: AMERICAN_STATUS_MOCK }) };
    await expect(status()).resolves.toHaveProperty('engine');
  });

  it('names the HTTP status of an empty 400, the real outage', async () => {
    reply = { status: 400, body: '' };
    expect((await failureOf(status())).message).toMatch(/\[400\].*empty body/);
  });

  it('quotes the start of an error body', async () => {
    reply = { status: 503, body: '{"errorMessage":"planned maintenance"}' };
    const { message } = await failureOf(status());
    expect(message).toContain('[503]');
    expect(message).toContain('planned maintenance');
  });

  it.each([
    ['empty', ''],
    ['HTML', '<html>maintenance</html>'],
  ])('names the status when a 200 carries an unreadable body: %s', async (_kind, body) => {
    reply = { status: 200, body };
    expect((await failureOf(status())).message).toContain('[200]');
  });
});

describe('US errors never print the account credentials', () => {
  // `console.error(err)` is how every entry point reports a failure, and it
  // renders with `util.inspect`. `got` hangs the whole request off its errors.
  const expectNoSecrets = (err: Error) => {
    const printed = inspect(err, { depth: 10 });
    for (const secret of SECRETS) {
      expect(printed).not.toContain(secret);
    }
  };

  it('on a login the server rejects', async () => {
    reply = { status: 502, body: '{"errorMessage":"planned maintenance"}' };
    const err = await failureOf(controllerAt(baseUrl).login());
    expect(err.message).toContain('[502]');
    expect(err.message).toContain('planned maintenance');
    expectNoSecrets(err);
  });

  it('on a login that never connects', async () => {
    const err = await failureOf(controllerAt(await closedPortUrl()).login());
    expect(err.message).toContain('ECONNREFUSED');
    expectNoSecrets(err);
  });

  it('on a vehicle list whose URL carries the username', async () => {
    reply = { status: 404, body: '' };
    const err = await failureOf(controllerAt(baseUrl).getVehicles());
    expect(err.message).toContain('[404]');
    expectNoSecrets(err);
  });

  it('on a vehicle call that never connects', async () => {
    const vehicle = vehicleAt(await closedPortUrl());
    const err = await failureOf(vehicle.status({ refresh: false, parsed: true }));
    expect(err.message).toContain('ECONNREFUSED');
    expectNoSecrets(err);
    // `got` retries a refused GET twice, about three seconds in all.
  }, 15000);
});
