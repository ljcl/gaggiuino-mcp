import { delay, HttpResponse, http } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  mockMachineStatus,
  mockMachineStatusFromHardware,
  mockProfileDefinition,
  mockProfileDefinitionFull,
  mockShotData,
} from "./__fixtures__/api-responses";
import { createCache } from "./cache";
import {
  cacheKey,
  createClient,
  getClient,
  getMachineUrl,
  getUpstreamHealth,
  MACHINE_CONFIG_TTL_MS,
  resetClient,
  SHOT_TTL_MS,
  UNREACHABLE_WINDOW_MS,
} from "./client";
import {
  MalformedUpstreamError,
  ReadAbortedError,
  UnusableIdError,
  UpstreamHttpError,
  UpstreamUnreachableError,
} from "./errors";
import { mockServer } from "./test-setup";

/**
 * A GET that a test holds in flight. The answer is taken when the request
 * arrives, so it is what the machine held then. Only the first request waits,
 * and it waits until the test calls `release`. So a read stays in flight for as
 * long as the test wants, with no timer.
 */
function heldRead(url: string, answer: () => Response) {
  const read = { requests: 0 };
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let signalArrival = () => {};
  const arrived = new Promise<void>((resolve) => {
    signalArrival = resolve;
  });
  mockServer.use(
    http.get(url, async () => {
      read.requests += 1;
      const response = answer();
      if (read.requests === 1) {
        signalArrival();
        await released;
      }
      return response;
    }),
  );
  return { arrived, read, release };
}

/**
 * A GET that waits until the test calls `release`, or until the request is
 * aborted. `read.aborted` says whether the machine saw an abort, which is how a
 * test tells an abandoned request from one that ran to the end anyway. Every
 * request waits; `arrived` resolves when the first one is in.
 */
function abortableRead(url: string, answer: () => Response) {
  const read = { aborted: false, requests: 0 };
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let signalArrival = () => {};
  const arrived = new Promise<void>((resolve) => {
    signalArrival = resolve;
  });
  mockServer.use(
    http.get(url, async ({ request }) => {
      read.requests += 1;
      signalArrival();
      const gone = new Promise<void>((resolve) => {
        request.signal.addEventListener("abort", () => {
          read.aborted = true;
          resolve();
        });
      });
      await Promise.race([released, gone]);
      return answer();
    }),
  );
  return { arrived, read, release };
}

describe("client", () => {
  describe("getStatus", () => {
    it("fetches and returns machine status", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/system/status", () =>
          HttpResponse.json([mockMachineStatus]),
        ),
      );

      const client = createClient({ baseUrl: "http://gaggiuino.local" });
      const status = await client.getStatus();

      expect(status.temperature).toBe(91);
      expect(status.profileName).toBe("Zer0");
    });

    it("coerces the stringly-typed numerics real firmware sends", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/system/status", () =>
          HttpResponse.json([mockMachineStatusFromHardware]),
        ),
      );

      const client = createClient({ baseUrl: "http://gaggiuino.local" });
      const status = await client.getStatus();

      expect(status.temperature).toBe(77.627335);
      expect(status.targetTemperature).toBe(95);
      expect(status.pressure).toBe(6.422525);
      expect(status.weight).toBe(-0.1);
      expect(status.waterLevel).toBe(79);
      expect(status.upTime).toBe(56);
      expect(status.profileName).toBe("Zer0");
    });

    it("still rejects a non-numeric string rather than yielding NaN", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/system/status", () =>
          HttpResponse.json([
            { ...mockMachineStatusFromHardware, temperature: "warming up" },
          ]),
        ),
      );

      const client = createClient({ baseUrl: "http://gaggiuino.local" });

      await expect(client.getStatus()).rejects.toThrow(MalformedUpstreamError);
    });
  });

  describe("getLatestShotId", () => {
    it("fetches and returns the latest shot ID", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/latest", () =>
          HttpResponse.json([{ lastShotId: "1706547890" }]),
        ),
      );

      const client = createClient({ baseUrl: "http://gaggiuino.local" });
      const shotId = await client.getLatestShotId();

      expect(shotId).toBe("1706547890");
    });

    it("returns empty string when no shot available", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/latest", () =>
          HttpResponse.json([{}]),
        ),
      );

      const client = createClient({ baseUrl: "http://gaggiuino.local" });
      const shotId = await client.getLatestShotId();

      expect(shotId).toBe("");
    });
  });

  describe("getShotData", () => {
    it("fetches shot data by ID", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/1706547890", () =>
          HttpResponse.json([mockShotData]),
        ),
      );

      const client = createClient({ baseUrl: "http://gaggiuino.local" });
      const shot = await client.getShotData("1706547890");

      expect(shot.id).toBe("1706547890");
      expect(shot.profile.name).toBe("LMD 9-8 v1.5 (milk)");
    });

    it("keeps the id inside one path segment", async () => {
      // Sent as it came, this id asked the machine for /api/settings, whose
      // system section carries the MQTT password and two service tokens.
      let settingsRequests = 0;
      const shotPaths: string[] = [];
      mockServer.use(
        http.get("http://gaggiuino.local/api/settings", () => {
          settingsRequests += 1;
          return HttpResponse.json({});
        }),
        http.get("http://gaggiuino.local/api/shots/*", ({ request }) => {
          shotPaths.push(new URL(request.url).pathname);
          return HttpResponse.json({ error: "no" }, { status: 404 });
        }),
      );
      const client = createClient({ baseUrl: "http://gaggiuino.local" });

      await expect(client.getShotData("../settings")).rejects.toMatchObject({
        path: "/api/shots/..%2Fsettings",
        status: 404,
      });
      expect(shotPaths).toEqual(["/api/shots/..%2Fsettings"]);
      expect(settingsRequests).toBe(0);
    });

    it.each([
      ["..", "a URL resolves it to /api/"],
      [".", "a URL resolves it to /api/shots/"],
      ["", "it names the collection"],
      ["\uD800", "it cannot be encoded"],
      ["latest", "it names the latest-id pointer, not a shot"],
    ])("refuses the id %j before any request: %s", async (id) => {
      resetClient();
      let requests = 0;
      mockServer.use(
        http.all("http://gaggiuino.local/*", () => {
          requests += 1;
          return HttpResponse.json({ error: "no" }, { status: 404 });
        }),
      );
      const client = createClient({ baseUrl: "http://gaggiuino.local" });

      const refusal = client.getShotData(id);
      await expect(refusal).rejects.toThrow(UnusableIdError);
      await expect(refusal).rejects.toMatchObject({ id, kind: "shot" });
      expect(requests).toBe(0);
      // A refused id says nothing about whether the machine is up.
      expect(getUpstreamHealth()).toEqual({ state: "unknown" });
    });
  });

  describe("non-array response handling", () => {
    it("handles API returning object instead of array", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/system/status", () =>
          HttpResponse.json(mockMachineStatus),
        ),
      );

      const client = createClient({ baseUrl: "http://gaggiuino.local" });
      const status = await client.getStatus();

      expect(status.temperature).toBe(91);
    });
  });

  describe("retry logic", () => {
    it("retries on network failure", async () => {
      let attempts = 0;
      mockServer.use(
        http.get("http://gaggiuino.local/api/system/status", () => {
          attempts += 1;
          if (attempts < 2) {
            return HttpResponse.error();
          }
          return HttpResponse.json([mockMachineStatus]);
        }),
      );

      const client = createClient({
        baseUrl: "http://gaggiuino.local",
        initialDelayMs: 10,
      });
      const status = await client.getStatus();

      expect(attempts).toBe(2);
      expect(status.temperature).toBe(91);
    });

    it("does not retry on HTTP 404", async () => {
      let attempts = 0;
      mockServer.use(
        http.get("http://gaggiuino.local/api/system/status", () => {
          attempts += 1;
          return HttpResponse.json({ error: "Not found" }, { status: 404 });
        }),
      );

      const client = createClient({
        baseUrl: "http://gaggiuino.local",
        initialDelayMs: 10,
      });

      await expect(client.getStatus()).rejects.toThrow(UpstreamHttpError);
      expect(attempts).toBe(1);
    });

    it("retries a 503 and succeeds when the machine recovers", async () => {
      // The webserver on a microcontroller answers 503 while it is busy
      // writing a shot to flash.
      let attempts = 0;
      mockServer.use(
        http.get("http://gaggiuino.local/api/system/status", () => {
          attempts += 1;
          if (attempts < 3) {
            return HttpResponse.json({ error: "busy" }, { status: 503 });
          }
          return HttpResponse.json([mockMachineStatus]);
        }),
      );

      const client = createClient({
        baseUrl: "http://gaggiuino.local",
        initialDelayMs: 1,
      });
      const status = await client.getStatus();

      expect(attempts).toBe(3);
      expect(status.temperature).toBe(91);
    });

    it("reports a machine that only ever answers 503 as faulty, not absent", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/system/status", () =>
          HttpResponse.json({ error: "busy" }, { status: 503 }),
        ),
      );

      const client = createClient({
        baseUrl: "http://gaggiuino.local",
        initialDelayMs: 1,
        maxRetries: 2,
      });

      // "Could not reach the machine, it may be powered off" would be wrong
      // advice for a machine that answered every single time.
      await expect(client.getStatus()).rejects.toThrow(UpstreamHttpError);
    });

    it("does not retry a 501, the one 5xx that is a definitive answer", async () => {
      // "Not implemented" does not change on a second asking. The fake
      // machine answers every write this way.
      let attempts = 0;
      mockServer.use(
        http.post("http://gaggiuino.local/api/profile-select/15", () => {
          attempts += 1;
          return HttpResponse.json({ error: "read-only" }, { status: 501 });
        }),
      );

      const client = createClient({
        baseUrl: "http://gaggiuino.local",
        initialDelayMs: 1,
      });

      await expect(client.selectProfile("15")).rejects.toMatchObject({
        detail: '{"error":"read-only"}',
        status: 501,
      });
      expect(attempts).toBe(1);
    });

    it("does not retry a 400", async () => {
      let attempts = 0;
      mockServer.use(
        http.get("http://gaggiuino.local/api/system/status", () => {
          attempts += 1;
          return HttpResponse.json({ error: "bad" }, { status: 400 });
        }),
      );

      const client = createClient({
        baseUrl: "http://gaggiuino.local",
        initialDelayMs: 1,
      });

      await expect(client.getStatus()).rejects.toThrow(UpstreamHttpError);
      expect(attempts).toBe(1);
    });

    it("gives up with an unreachable error after exhausting retries", async () => {
      let attempts = 0;
      mockServer.use(
        http.get("http://gaggiuino.local/api/system/status", () => {
          attempts += 1;
          return HttpResponse.error();
        }),
      );

      const client = createClient({
        baseUrl: "http://gaggiuino.local",
        initialDelayMs: 1,
        maxRetries: 2,
      });

      await expect(client.getStatus()).rejects.toThrow(
        UpstreamUnreachableError,
      );
      expect(attempts).toBe(2);
    });

    it("aborts a request that outlives the timeout and retries", async () => {
      let attempts = 0;
      mockServer.use(
        http.get("http://gaggiuino.local/api/system/status", async () => {
          attempts += 1;
          if (attempts === 1) {
            await delay(200);
          }
          return HttpResponse.json([mockMachineStatus]);
        }),
      );

      const client = createClient({
        baseUrl: "http://gaggiuino.local",
        initialDelayMs: 1,
        timeoutMs: 20,
      });

      const status = await client.getStatus();
      expect(attempts).toBe(2);
      expect(status.temperature).toBe(91);
    });
  });

  describe("why the machine could not be reached", () => {
    afterEach(() => {
      vi.restoreAllMocks();
      resetClient();
    });

    it("names the per-attempt limit when an attempt times out", async () => {
      // Aborted with no reason, the error said "The operation was aborted."
      // and nothing in the log or /health named the 10 s limit.
      mockServer.use(
        http.get("http://gaggiuino.local/api/system/status", async () => {
          await delay(200);
          return HttpResponse.json([mockMachineStatus]);
        }),
      );
      resetClient();
      const client = createClient({
        baseUrl: "http://gaggiuino.local",
        maxRetries: 1,
        timeoutMs: 20,
      });

      await expect(client.getStatus()).rejects.toMatchObject({
        name: "UpstreamUnreachableError",
        nameNotResolved: false,
        reason: "no complete response within 20 ms",
      });
      expect(getUpstreamHealth().lastError).toBe(
        "no complete response within 20 ms",
      );
    });

    /**
     * What each runtime's fetch rejects with when the name does not resolve,
     * and when the connection is refused. Seen on Bun 1.4.4 and Node 22
     * against a `.local` name with no mDNS and a closed port. Bun puts the
     * code on the error, and Node on its `cause`.
     */
    const failures: Array<[string, () => Error, string, boolean]> = [
      [
        "Bun's lookup failure",
        () =>
          Object.assign(
            new TypeError("getaddrinfo ENOTFOUND gaggiuino.local"),
            { code: "ENOTFOUND", errno: 4, syscall: "getaddrinfo" },
          ),
        "getaddrinfo ENOTFOUND gaggiuino.local",
        true,
      ],
      [
        "Node's lookup failure",
        () =>
          new TypeError("fetch failed", {
            cause: Object.assign(
              new Error("getaddrinfo ENOTFOUND gaggiuino.local"),
              { code: "ENOTFOUND", errno: -3008, syscall: "getaddrinfo" },
            ),
          }),
        "fetch failed: getaddrinfo ENOTFOUND gaggiuino.local",
        true,
      ],
      [
        "Bun's refused connection",
        () =>
          Object.assign(
            new TypeError(
              "ECONNREFUSED: Unable to connect. Is the computer able to access the url?",
            ),
            { code: "ECONNREFUSED", errno: 0 },
          ),
        "ECONNREFUSED: Unable to connect. Is the computer able to access the url?",
        false,
      ],
    ];

    it.each(failures)(
      "tells %s apart and keeps its words",
      async (_, failure, reason, nameNotResolved) => {
        vi.spyOn(globalThis, "fetch").mockImplementation(() =>
          Promise.reject(failure()),
        );
        const client = createClient({
          baseUrl: "http://gaggiuino.local",
          initialDelayMs: 1,
          maxRetries: 2,
        });

        await expect(client.getStatus()).rejects.toMatchObject({
          attempts: 2,
          nameNotResolved,
          reason,
        });
      },
    );
  });

  describe("overall deadline", () => {
    it("stops retrying once the budget is spent", async () => {
      let attempts = 0;
      mockServer.use(
        http.get("http://gaggiuino.local/api/system/status", async () => {
          attempts += 1;
          await delay(60);
          return HttpResponse.json([mockMachineStatus]);
        }),
      );

      // Three attempts at a 20ms timeout would be allowed by maxRetries; the
      // 50ms budget is what actually stops it, which is the bound a host feels.
      const client = createClient({
        baseUrl: "http://gaggiuino.local",
        initialDelayMs: 1,
        maxRetries: 5,
        overallTimeoutMs: 50,
        timeoutMs: 20,
      });

      await expect(client.getStatus()).rejects.toThrow(
        UpstreamUnreachableError,
      );
      expect(attempts).toBeLessThan(5);
    });

    it("does not sleep a backoff it has no budget for", async () => {
      let attempts = 0;
      mockServer.use(
        http.get("http://gaggiuino.local/api/system/status", () => {
          attempts += 1;
          return HttpResponse.error();
        }),
      );

      const started = Date.now();
      const client = createClient({
        baseUrl: "http://gaggiuino.local",
        initialDelayMs: 5_000,
        maxRetries: 3,
        overallTimeoutMs: 100,
      });

      await expect(client.getStatus()).rejects.toThrow(
        UpstreamUnreachableError,
      );
      // One 5s backoff would blow the budget, so it is skipped entirely rather
      // than slept and then abandoned.
      expect(Date.now() - started).toBeLessThan(1_000);
      expect(attempts).toBe(1);
    });
  });

  describe("one attempt soon after the machine was unreachable", () => {
    // The machine is switched off most of the day. A model that is told so
    // often calls the next tool anyway, and each call used to pay the whole
    // ladder again.
    afterEach(() => {
      vi.restoreAllMocks();
      resetClient();
    });

    const answers = {
      busy: () => HttpResponse.json({ error: "busy" }, { status: 503 }),
      // Headers arrive, then the body breaks off. Something answered.
      cut: () =>
        new HttpResponse(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('[{"temper'));
              controller.error(new Error("connection reset"));
            },
          }),
          { headers: { "content-type": "application/json" } },
        ),
      html: () => HttpResponse.html("<html><title>Router login</title></html>"),
      missing: () => HttpResponse.json({ error: "no" }, { status: 404 }),
      off: () => HttpResponse.error(),
      on: () => HttpResponse.json([mockMachineStatus]),
    };
    type Answer = keyof typeof answers;

    /**
     * A status endpoint that gives `machine.answer` to every request, and a
     * client on a clock the test moves by hand.
     */
    function setup(answer: Answer) {
      const machine = { answer, requests: 0 };
      mockServer.use(
        http.get("http://gaggiuino.local/api/system/status", () => {
          machine.requests += 1;
          return answers[machine.answer]();
        }),
      );
      const clock = { now: 0 };
      const client = createClient({
        baseUrl: "http://gaggiuino.local",
        initialDelayMs: 1,
        now: () => clock.now,
      });
      /** The requests one `getStatus` call made, whatever it returned. */
      async function attempts(): Promise<number> {
        const before = machine.requests;
        await client.getStatus().catch(() => undefined);
        return machine.requests - before;
      }
      return { attempts, client, clock, machine };
    }

    it("makes one attempt, not three, on a call inside the window", async () => {
      const { attempts, client, clock } = setup("off");

      expect(await attempts()).toBe(3);
      clock.now += UNREACHABLE_WINDOW_MS - 1;
      // Still the error a full ladder ends in, so the text and the log do
      // not change. Only the count does.
      await expect(client.getStatus()).rejects.toMatchObject({
        attempts: 1,
        name: "UpstreamUnreachableError",
      });
    });

    it("starts the window again with each unreachable result", async () => {
      const { attempts, clock } = setup("off");

      expect(await attempts()).toBe(3);
      clock.now += UNREACHABLE_WINDOW_MS / 2;
      expect(await attempts()).toBe(1);
      // A full window after the ladder, but half a window after the last
      // failure.
      clock.now += UNREACHABLE_WINDOW_MS / 2;
      expect(await attempts()).toBe(1);
    });

    it("runs the full ladder again once the window has passed", async () => {
      const { attempts, clock } = setup("off");

      expect(await attempts()).toBe(3);
      clock.now += UNREACHABLE_WINDOW_MS;
      expect(await attempts()).toBe(3);
    });

    it("answers a machine switched on inside the window", async () => {
      // A memo that refused without trying would report the machine as off
      // for the rest of the window.
      const { client, clock, machine } = setup("off");
      await client.getStatus().catch(() => undefined);

      machine.answer = "on";
      clock.now += 1_000;
      const status = await client.getStatus();

      expect(status.temperature).toBe(91);
      expect(getUpstreamHealth().state).toBe("ok");
    });

    it.each<[Answer, number]>([
      ["on", 1],
      ["missing", 1],
      ["html", 1],
      // Still retried inside the window. A busy machine is not an absent one.
      ["busy", 3],
      // A body that breaks off is a network failure, so it is retried too.
      ["cut", 3],
    ])(
      "ends the window when the machine answers (%s, %i attempts)",
      async (answer, made) => {
        const { attempts, clock, machine } = setup("off");
        expect(await attempts()).toBe(3);

        machine.answer = answer;
        clock.now += 1_000;
        expect(await attempts()).toBe(made);

        machine.answer = "off";
        clock.now += 1_000;
        expect(await attempts()).toBe(3);
      },
    );

    it.each<Answer>(["missing", "html", "busy", "cut"])(
      "does not start the window when the machine answers (%s)",
      async (answer) => {
        // Something answered, so it is not off. A wrong device on the URL
        // must not make the next call give up early.
        const { attempts, clock, machine } = setup(answer);
        await attempts();

        machine.answer = "off";
        clock.now += 1_000;
        expect(await attempts()).toBe(3);
      },
    );

    it("does not start the window on a cache hit", async () => {
      // A hit sends nothing, so it observes nothing. With no window open,
      // the next failing call still gets the whole ladder.
      let shotReads = 0;
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/1706547890", () => {
          shotReads += 1;
          return HttpResponse.json([mockShotData]);
        }),
      );
      const { attempts, client, clock } = setup("off");
      await client.getShotData("1706547890");

      clock.now += 1_000;
      await client.getShotData("1706547890");
      expect(shotReads).toBe(1);
      expect(await attempts()).toBe(3);
    });

    it("does not end the window on a cache hit", async () => {
      let shotReads = 0;
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/1706547890", () => {
          shotReads += 1;
          return HttpResponse.json([mockShotData]);
        }),
      );
      const { attempts, client, clock } = setup("off");
      await client.getShotData("1706547890");
      expect(await attempts()).toBe(3);

      clock.now += 1_000;
      await client.getShotData("1706547890");
      expect(shotReads).toBe(1);
      // A shot it sent earlier says nothing about whether it answers now.
      expect(await attempts()).toBe(1);
    });

    it("does not start the window on a write that allows one attempt", async () => {
      // An upload makes one attempt so that it never repeats itself. Its
      // dropped connection may be the machine busy with the write, and the
      // list_profiles check that follows needs its full ladder.
      mockServer.use(
        http.post("http://gaggiuino.local/api/profile", () =>
          HttpResponse.error(),
        ),
      );
      const { attempts, client, clock } = setup("off");
      await expect(client.createProfile(mockProfileDefinition)).rejects.toThrow(
        UpstreamUnreachableError,
      );

      clock.now += 1_000;
      expect(await attempts()).toBe(3);
    });

    it("makes a real attempt, so /health and the error describe it", async () => {
      // The fast path is one more observation, not a remembered one. The
      // second failure is a different one, and everything names it.
      const refused = Object.assign(
        new TypeError("ECONNREFUSED: Unable to connect."),
        { code: "ECONNREFUSED" },
      );
      const unresolved = Object.assign(
        new TypeError("getaddrinfo ENOTFOUND gaggiuino.local"),
        { code: "ENOTFOUND" },
      );
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(() => Promise.reject(refused));
      const clock = { now: 0 };
      const client = createClient({
        baseUrl: "http://gaggiuino.local",
        initialDelayMs: 1,
        now: () => clock.now,
      });
      await client.getStatus().catch(() => undefined);
      expect(fetchSpy).toHaveBeenCalledTimes(3);
      expect(getUpstreamHealth().lastError).toBe(refused.message);

      fetchSpy.mockImplementation(() => Promise.reject(unresolved));
      clock.now += 1_000;
      await expect(client.getStatus()).rejects.toMatchObject({
        attempts: 1,
        nameNotResolved: true,
        reason: unresolved.message,
      });
      expect(fetchSpy).toHaveBeenCalledTimes(4);
      expect(getUpstreamHealth()).toMatchObject({
        lastError: unresolved.message,
        state: "unreachable",
      });
    });
  });

  describe("createProfile", () => {
    it("sends the profile as a JSON body with the documented content type", async () => {
      let body: unknown;
      let contentType: string | null = null;
      mockServer.use(
        http.post("http://gaggiuino.local/api/profile", async ({ request }) => {
          contentType = request.headers.get("content-type");
          body = await request.json();
          return HttpResponse.json({ id: 4, name: "18g Double" });
        }),
      );
      const client = createClient({ baseUrl: "http://gaggiuino.local" });
      const created = await client.createProfile(mockProfileDefinition);

      expect(body).toEqual(mockProfileDefinition);
      expect(contentType).toBe("application/json");
      expect(created.id).toBe("4");
    });

    it("does not retry a 503, unlike every other call here", async () => {
      // The whole reason this endpoint has its own attempt budget. 503 is
      // retriable under isRetriableStatus — an ESP32 busy writing to flash —
      // which on a create is precisely when the write may already have landed.
      let attempts = 0;
      mockServer.use(
        http.post("http://gaggiuino.local/api/profile", () => {
          attempts += 1;
          return new HttpResponse(null, { status: 503 });
        }),
      );
      const client = createClient({
        baseUrl: "http://gaggiuino.local",
        initialDelayMs: 1,
      });

      await expect(client.createProfile({})).rejects.toThrow(UpstreamHttpError);
      expect(attempts).toBe(1);
    });

    it("does not retry a network failure either", async () => {
      let attempts = 0;
      mockServer.use(
        http.post("http://gaggiuino.local/api/profile", () => {
          attempts += 1;
          return HttpResponse.error();
        }),
      );
      const client = createClient({
        baseUrl: "http://gaggiuino.local",
        initialDelayMs: 1,
      });

      await expect(client.createProfile({})).rejects.toThrow(
        UpstreamUnreachableError,
      );
      expect(attempts).toBe(1);
    });

    it("keeps its attempt budget to itself", async () => {
      // maxAttempts is per-request, not a property of the client — a read on
      // the same client must still retry.
      let creates = 0;
      let reads = 0;
      mockServer.use(
        http.post("http://gaggiuino.local/api/profile", () => {
          creates += 1;
          return new HttpResponse(null, { status: 503 });
        }),
        http.get("http://gaggiuino.local/api/system/status", () => {
          reads += 1;
          return reads === 1
            ? new HttpResponse(null, { status: 503 })
            : HttpResponse.json([mockMachineStatus]);
        }),
      );
      const client = createClient({
        baseUrl: "http://gaggiuino.local",
        initialDelayMs: 1,
      });

      await expect(client.createProfile({})).rejects.toThrow();
      await client.getStatus();

      expect(creates).toBe(1);
      expect(reads).toBe(2);
    });

    it("carries the machine's own rejection text on the error", async () => {
      mockServer.use(
        http.post(
          "http://gaggiuino.local/api/profile",
          () => new HttpResponse("phases[0].target missing", { status: 422 }),
        ),
      );
      const client = createClient({ baseUrl: "http://gaggiuino.local" });

      await expect(client.createProfile({})).rejects.toMatchObject({
        detail: "phases[0].target missing",
        status: 422,
      });
    });

    it("truncates a machine that answers with a whole error page", async () => {
      mockServer.use(
        http.post(
          "http://gaggiuino.local/api/profile",
          () => new HttpResponse("x".repeat(5000), { status: 500 }),
        ),
      );
      const client = createClient({ baseUrl: "http://gaggiuino.local" });

      await expect(client.createProfile({})).rejects.toMatchObject({
        detail: `${"x".repeat(200)}…`,
      });
    });

    it("leaves the detail unset when the machine sends an empty body", async () => {
      mockServer.use(
        http.post(
          "http://gaggiuino.local/api/profile",
          () => new HttpResponse(null, { status: 500 }),
        ),
      );
      const client = createClient({ baseUrl: "http://gaggiuino.local" });

      await expect(client.createProfile({})).rejects.toMatchObject({
        detail: undefined,
      });
    });

    it("resolves rather than throwing when a saved profile's ack is not JSON", async () => {
      // A SyntaxError here is not a MalformedUpstreamError, so it would fall
      // through to "the machine may be powered off" — said about a machine
      // that has just saved the profile.
      mockServer.use(
        http.post(
          "http://gaggiuino.local/api/profile",
          () => new HttpResponse("saved", { status: 200 }),
        ),
      );
      const client = createClient({ baseUrl: "http://gaggiuino.local" });

      await expect(client.createProfile({})).resolves.toEqual({});
    });

    it("resolves when the ack is valid JSON of the wrong shape", async () => {
      // Same reasoning as the non-JSON case: the profile is already on the
      // machine, so nothing the ack says may turn this into a failure.
      mockServer.use(
        http.post("http://gaggiuino.local/api/profile", () =>
          HttpResponse.json("saved it"),
        ),
      );
      const client = createClient({ baseUrl: "http://gaggiuino.local" });

      await expect(client.createProfile({})).resolves.toEqual({});
    });

    it("unwraps a created profile the firmware wrapped in an array", async () => {
      mockServer.use(
        http.post("http://gaggiuino.local/api/profile", () =>
          HttpResponse.json([{ id: 7, name: "Wrapped" }]),
        ),
      );
      const client = createClient({ baseUrl: "http://gaggiuino.local" });

      await expect(client.createProfile({})).resolves.toMatchObject({
        id: "7",
      });
    });
  });

  describe("getProfileDefinition", () => {
    it("reads the machine's export without rescaling anything", async () => {
      // A profile is not the shot time-series: nothing here is scaled by 10,
      // and every `time` is milliseconds. Getting this wrong writes a
      // five-millisecond ramp to the user's machine.
      mockServer.use(
        http.get("http://gaggiuino.local/api/profile/15", () =>
          HttpResponse.json(mockProfileDefinition),
        ),
      );
      const client = createClient({ baseUrl: "http://gaggiuino.local" });
      const definition = await client.getProfileDefinition("15");

      expect(definition.waterTemperature).toBe(93);
      expect(definition.phases?.[0]?.target?.time).toBe(5000);
      expect(definition.globalStopConditions?.time).toBe(40000);
    });

    it("preserves a phase field this server has never heard of", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/profile/15", () =>
          HttpResponse.json(mockProfileDefinitionFull),
        ),
      );
      const client = createClient({ baseUrl: "http://gaggiuino.local" });
      const definition = await client.getProfileDefinition("15");

      expect(definition.phases?.[1]?.stopConditions?.someFutureCondition).toBe(
        7,
      );
    });

    it("url-encodes an id the machine minted with a space in it", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/profile/my%20profile", () =>
          HttpResponse.json(mockProfileDefinition),
        ),
      );
      const client = createClient({ baseUrl: "http://gaggiuino.local" });
      await expect(
        client.getProfileDefinition("my profile"),
      ).resolves.toMatchObject({ name: "18g Double" });
    });

    it("refuses a dot-segment profile id before any request, on every call that takes one", async () => {
      // Profile ids come from the machine's own list. Encoded, `..` is still
      // `..`, and the delete would go to /api/.
      let requests = 0;
      mockServer.use(
        http.all("http://gaggiuino.local/*", () => {
          requests += 1;
          return HttpResponse.json({ error: "no" }, { status: 404 });
        }),
      );
      const client = createClient({ baseUrl: "http://gaggiuino.local" });

      await expect(client.getProfileDefinition("..")).rejects.toMatchObject({
        id: "..",
        kind: "profile",
      });
      await expect(client.selectProfile("..")).rejects.toThrow(UnusableIdError);
      await expect(client.deleteProfileFromMachine("..")).rejects.toThrow(
        UnusableIdError,
      );
      expect(requests).toBe(0);
    });

    it("rejects a body that is not a profile object", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/profile/15", () =>
          HttpResponse.json("not a profile"),
        ),
      );
      const client = createClient({ baseUrl: "http://gaggiuino.local" });

      await expect(client.getProfileDefinition("15")).rejects.toThrow(
        MalformedUpstreamError,
      );
    });

    it("serves a second read from cache, then re-reads past the ttl", async () => {
      let requests = 0;
      mockServer.use(
        http.get("http://gaggiuino.local/api/profile/15", () => {
          requests += 1;
          return HttpResponse.json(mockProfileDefinition);
        }),
      );
      let clock = 0;
      const client = createClient({
        baseUrl: "http://gaggiuino.local",
        now: () => clock,
      });

      await client.getProfileDefinition("15");
      await client.getProfileDefinition("15");
      expect(requests).toBe(1);

      clock += MACHINE_CONFIG_TTL_MS + 1;
      await client.getProfileDefinition("15");
      expect(requests).toBe(2);
    });
  });

  describe("caching", () => {
    it("fetches a completed shot once and serves the rest from cache", async () => {
      // This is the view_shot_graph path: the tool summarizes the shot, then
      // the rendered app asks for the same shot's raw JSON.
      let requests = 0;
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/1706547890", () => {
          requests += 1;
          return HttpResponse.json([mockShotData]);
        }),
      );

      const client = createClient({ baseUrl: "http://gaggiuino.local" });
      const first = await client.getShotData("1706547890");
      const second = await client.getShotData("1706547890");

      expect(requests).toBe(1);
      expect(second).toEqual(first);
    });

    it("re-reads a shot once its ttl has passed", async () => {
      let requests = 0;
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/1706547890", () => {
          requests += 1;
          return HttpResponse.json([mockShotData]);
        }),
      );

      let clock = 0;
      const client = createClient({
        baseUrl: "http://gaggiuino.local",
        now: () => clock,
      });

      await client.getShotData("1706547890");
      clock += SHOT_TTL_MS + 1;
      await client.getShotData("1706547890");

      expect(requests).toBe(2);
    });

    it("keeps shots apart by id", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/1", () =>
          HttpResponse.json([{ ...mockShotData, id: "1" }]),
        ),
        http.get("http://gaggiuino.local/api/shots/2", () =>
          HttpResponse.json([{ ...mockShotData, id: "2" }]),
        ),
      );

      const client = createClient({ baseUrl: "http://gaggiuino.local" });

      expect((await client.getShotData("1")).id).toBe("1");
      expect((await client.getShotData("2")).id).toBe("2");
      expect((await client.getShotData("1")).id).toBe("1");
    });

    it("never caches machine status", async () => {
      // get_status promises an instantaneous reading, and "is it up to
      // temperature yet" is the question it is asked twice in a row.
      let requests = 0;
      mockServer.use(
        http.get("http://gaggiuino.local/api/system/status", () => {
          requests += 1;
          return HttpResponse.json([
            { ...mockMachineStatus, temperature: 90 + requests },
          ]);
        }),
      );

      const client = createClient({ baseUrl: "http://gaggiuino.local" });

      expect((await client.getStatus()).temperature).toBe(91);
      expect((await client.getStatus()).temperature).toBe(92);
    });

    it("does not cache a failed response", async () => {
      let requests = 0;
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/7", () => {
          requests += 1;
          if (requests === 1) {
            return HttpResponse.json({ error: "gone" }, { status: 404 });
          }
          return HttpResponse.json([{ ...mockShotData, id: "7" }]);
        }),
      );

      const client = createClient({ baseUrl: "http://gaggiuino.local" });

      await expect(client.getShotData("7")).rejects.toThrow(UpstreamHttpError);
      expect((await client.getShotData("7")).id).toBe("7");
    });

    it("keys an entry by method as well as path", () => {
      // Two verbs already share /api/profile-select/*. Under a bare-path key,
      // an entry one verb stored is one another verb could read back.
      //
      // This pins the key format only. Today only GET stores an entry, so no
      // test through the client can show two verbs apart. The eviction tests
      // below need only the read key and the eviction key to agree.
      const cache = createCache<string>({ maxEntries: 4 });
      cache.set(cacheKey("POST", "/api/profile"), "the write's ack", 60_000);

      expect(cache.get(cacheKey("GET", "/api/profile"))).toBeUndefined();
    });

    it("gives each caller its own copy of a cached shot", async () => {
      // The cache holds the body and parses it again on every hit, so one
      // caller changing its result cannot change the next caller's.
      let requests = 0;
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/1706547890", () => {
          requests += 1;
          return HttpResponse.json([mockShotData]);
        }),
      );

      const client = createClient({ baseUrl: "http://gaggiuino.local" });
      const first = await client.getShotData("1706547890");
      first.datapoints.pressure?.push(999);
      const second = await client.getShotData("1706547890");

      expect(requests).toBe(1);
      expect(second.datapoints.pressure).not.toContain(999);
      expect(second.datapoints.pressure).toEqual(
        mockShotData.datapoints.pressure,
      );
    });

    it("does not let a cache hit claim the machine is reachable", async () => {
      // /health answers "is the machine up right now". Remembering a shot it
      // sent ten minutes ago is not evidence that it is.
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/1706547890", () =>
          HttpResponse.json([mockShotData]),
        ),
      );

      const client = createClient({ baseUrl: "http://gaggiuino.local" });
      await client.getShotData("1706547890");

      // resetClient() only clears the module-level observed health here; the
      // client under test is a local instance and keeps its cache.
      resetClient();
      await client.getShotData("1706547890");

      expect(getUpstreamHealth().state).toBe("unknown");
    });
  });

  describe("write evictions", () => {
    // A write drops the entry a read stored. Keys carry the method, so an
    // eviction that named the write's own key would drop nothing.
    const outcomes: Array<[string, () => Response]> = [
      ["lands", () => HttpResponse.json({ id: 4 })],
      ["fails", () => HttpResponse.error()],
    ];

    function countReads() {
      const reads = { definition: 0, list: 0 };
      mockServer.use(
        http.get("http://gaggiuino.local/api/profiles/all", () => {
          reads.list += 1;
          return HttpResponse.json([{ id: "15", name: "Zer0" }]);
        }),
        http.get("http://gaggiuino.local/api/profile/15", () => {
          reads.definition += 1;
          return HttpResponse.json(mockProfileDefinition);
        }),
      );
      return reads;
    }

    it.each(outcomes)(
      "re-reads the profile list after an upload that %s",
      async (_, answer) => {
        const reads = countReads();
        mockServer.use(http.post("http://gaggiuino.local/api/profile", answer));
        const client = createClient({ baseUrl: "http://gaggiuino.local" });

        await client.getMachineProfiles();
        await client
          .createProfile(mockProfileDefinition)
          .catch(() => undefined);
        await client.getMachineProfiles();

        expect(reads.list).toBe(2);
      },
    );

    it.each(outcomes)(
      "re-reads the list and the definition after a delete that %s",
      async (_, answer) => {
        const reads = countReads();
        mockServer.use(
          http.delete("http://gaggiuino.local/api/profile-select/15", answer),
        );
        const client = createClient({ baseUrl: "http://gaggiuino.local" });

        await client.getMachineProfiles();
        await client.getProfileDefinition("15");
        await client.deleteProfileFromMachine("15").catch(() => undefined);
        await client.getMachineProfiles();
        await client.getProfileDefinition("15");

        expect(reads).toEqual({ definition: 2, list: 2 });
      },
    );

    it.each(outcomes)(
      "does not let a list read that outlived an upload that %s store its list",
      async (_, answer) => {
        // The read starts first and finishes last. Its list is from before
        // the upload, and the next read is the check a failed upload sends
        // the caller to make.
        let listed = [{ id: "15", name: "Zer0" }];
        const { arrived, read, release } = heldRead(
          "http://gaggiuino.local/api/profiles/all",
          () => HttpResponse.json(listed),
        );
        mockServer.use(
          http.post("http://gaggiuino.local/api/profile", () => {
            listed = [...listed, { id: "4", name: "New" }];
            return answer();
          }),
        );
        const client = createClient({ baseUrl: "http://gaggiuino.local" });

        const before = client.getMachineProfiles();
        await arrived;
        await client
          .createProfile(mockProfileDefinition)
          .catch(() => undefined);
        release();
        // Its own caller still gets the answer it asked for.
        expect((await before).profiles.map(({ name }) => name)).toEqual([
          "Zer0",
        ]);

        const after = await client.getMachineProfiles();
        expect(read.requests).toBe(2);
        expect(after.profiles.map(({ name }) => name)).toEqual(["Zer0", "New"]);
      },
    );

    it.each(outcomes)(
      "does not let a definition read that outlived a delete that %s store it",
      async (_, answer) => {
        // The machine may give the deleted id to a new profile. A definition
        // read from before the delete would then answer for the new one.
        let held = mockProfileDefinition;
        const { arrived, read, release } = heldRead(
          "http://gaggiuino.local/api/profile/15",
          () => HttpResponse.json(held),
        );
        mockServer.use(
          http.delete("http://gaggiuino.local/api/profile-select/15", () => {
            held = { ...mockProfileDefinition, name: "New" };
            return answer();
          }),
        );
        const client = createClient({ baseUrl: "http://gaggiuino.local" });

        const before = client.getProfileDefinition("15");
        await arrived;
        await client.deleteProfileFromMachine("15").catch(() => undefined);
        release();
        expect((await before).name).toBe(mockProfileDefinition.name);

        const after = await client.getProfileDefinition("15");
        expect(read.requests).toBe(2);
        expect(after.name).toBe("New");
      },
    );

    it("still stores a read of a key the write did not evict", async () => {
      // Deleting profile 27 says nothing about profile 15's definition.
      const { arrived, read, release } = heldRead(
        "http://gaggiuino.local/api/profile/15",
        () => HttpResponse.json(mockProfileDefinition),
      );
      mockServer.use(
        http.delete("http://gaggiuino.local/api/profile-select/27", () =>
          HttpResponse.text("OK"),
        ),
      );
      const client = createClient({ baseUrl: "http://gaggiuino.local" });

      const before = client.getProfileDefinition("15");
      await arrived;
      await client.deleteProfileFromMachine("27");
      release();
      await before;
      await client.getProfileDefinition("15");

      expect(read.requests).toBe(1);
    });

    it("drops a cached definition under the id an upload is given", async () => {
      // The machine may give a new profile the id of one deleted on its own
      // screen. That profile's definition may still be cached here.
      let held = mockProfileDefinition;
      let definitionReads = 0;
      mockServer.use(
        http.get("http://gaggiuino.local/api/profile/4", () => {
          definitionReads += 1;
          return HttpResponse.json(held);
        }),
        http.post("http://gaggiuino.local/api/profile", () => {
          held = { ...mockProfileDefinition, name: "New" };
          return HttpResponse.json({ id: 4 });
        }),
      );
      const client = createClient({ baseUrl: "http://gaggiuino.local" });

      await client.getProfileDefinition("4");
      await client.createProfile(mockProfileDefinition);
      const after = await client.getProfileDefinition("4");

      expect(definitionReads).toBe(2);
      expect(after.name).toBe("New");
    });

    it("still answers an upload whose new id could never have been read", async () => {
      // `..` is refused as a path segment, so no definition is cached under
      // it. The upload landed, and its answer must say so.
      mockServer.use(
        http.post("http://gaggiuino.local/api/profile", () =>
          HttpResponse.json({ id: ".." }),
        ),
      );
      const client = createClient({ baseUrl: "http://gaggiuino.local" });

      await expect(
        client.createProfile(mockProfileDefinition),
      ).resolves.toEqual({ id: ".." });
    });

    it("leaves a newer read's entry alone when an older one finishes", async () => {
      // After a write, a read from before it and a read from after it can
      // both be out. The older one finishing must not take down the newer
      // one's entry. A third caller would then send a third request, and
      // the newer read would not store its list.
      const releases: Array<() => void> = [];
      let requests = 0;
      mockServer.use(
        http.get("http://gaggiuino.local/api/profiles/all", async () => {
          requests += 1;
          if (requests <= 2) {
            await new Promise<void>((resolve) => releases.push(resolve));
          }
          return HttpResponse.json([{ id: "15", name: "Zer0" }]);
        }),
        http.post("http://gaggiuino.local/api/profile", () =>
          HttpResponse.json({ id: 4 }),
        ),
      );
      const client = createClient({ baseUrl: "http://gaggiuino.local" });

      const older = client.getMachineProfiles();
      await vi.waitFor(() => expect(releases).toHaveLength(1));
      await client.createProfile(mockProfileDefinition);
      const newer = client.getMachineProfiles();
      await vi.waitFor(() => expect(releases).toHaveLength(2));

      releases[0]?.();
      await older;
      const third = client.getMachineProfiles();
      releases[1]?.();
      await Promise.all([newer, third]);
      expect(requests).toBe(2);

      await client.getMachineProfiles();
      expect(requests).toBe(2);
    });
  });

  describe("a write whose caller has gone", () => {
    // Nothing has been sent yet, so not sending it changes nothing on the
    // machine. A write already sent is never stopped.
    function gone(): AbortSignal {
      const caller = new AbortController();
      caller.abort(new Error("Connection closed"));
      return caller.signal;
    }

    it.each<
      [string, (client: ReturnType<typeof createClient>) => Promise<unknown>]
    >([
      ["selectProfile", (client) => client.selectProfile("15", gone())],
      [
        "createProfile",
        (client) => client.createProfile(mockProfileDefinition, gone()),
      ],
      [
        "deleteProfileFromMachine",
        (client) => client.deleteProfileFromMachine("15", gone()),
      ],
    ])("%s sends nothing", async (_, write) => {
      resetClient();
      let requests = 0;
      mockServer.use(
        http.all("http://gaggiuino.local/*", () => {
          requests += 1;
          return HttpResponse.json({ id: 4 });
        }),
      );
      const client = createClient({ baseUrl: "http://gaggiuino.local" });

      await expect(write(client)).rejects.toMatchObject({
        name: "ReadAbortedError",
        reason: "Connection closed",
      });
      expect(requests).toBe(0);
      expect(getUpstreamHealth()).toEqual({ state: "unknown" });
    });
  });

  describe("sharing a read in flight", () => {
    // The machine serves one request at a time, so a second request for the
    // same thing costs a whole round trip. The shot graph asks for a shot
    // while view_shot_graph is still fetching it.
    const shotUrl = "http://gaggiuino.local/api/shots/1706547890";
    const shotId = "1706547890";

    it("sends one request for two callers of the same shot", async () => {
      const { read, release } = heldRead(shotUrl, () =>
        HttpResponse.json([mockShotData]),
      );
      const client = createClient({ baseUrl: "http://gaggiuino.local" });

      const both = Promise.all([
        client.getShotData(shotId),
        client.getShotData(shotId),
      ]);
      release();
      const [first, second] = await both;

      expect(read.requests).toBe(1);
      expect(second).toEqual(first);
      // Each caller parses its own copy, as it does from the cache.
      expect(second).not.toBe(first);
    });

    it("rejects every caller of a request that fails, and stores nothing", async () => {
      const { read, release } = heldRead(shotUrl, () =>
        HttpResponse.json({ error: "gone" }, { status: 404 }),
      );
      const client = createClient({ baseUrl: "http://gaggiuino.local" });

      const both = Promise.allSettled([
        client.getShotData(shotId),
        client.getShotData(shotId),
      ]);
      release();
      const results = await both;

      expect(read.requests).toBe(1);
      for (const result of results) {
        expect(result).toMatchObject({
          reason: expect.any(UpstreamHttpError),
          status: "rejected",
        });
      }
      await client.getShotData(shotId).catch(() => undefined);
      expect(read.requests).toBe(2);
    });

    it("stores nothing when the shared body fails its schema", async () => {
      // As before sharing: the next call asks the machine again.
      const { read, release } = heldRead(shotUrl, () => HttpResponse.json([]));
      const client = createClient({ baseUrl: "http://gaggiuino.local" });

      const both = Promise.allSettled([
        client.getShotData(shotId),
        client.getShotData(shotId),
      ]);
      release();
      const results = await both;

      expect(read.requests).toBe(1);
      for (const result of results) {
        expect(result).toMatchObject({
          reason: expect.any(MalformedUpstreamError),
          status: "rejected",
        });
      }
      await client.getShotData(shotId).catch(() => undefined);
      expect(read.requests).toBe(2);
    });

    it("runs one retry ladder for two callers when the machine is off", async () => {
      // One request is one observation. Without sharing, both callers ran
      // the whole ladder at once against a machine that is off.
      let requests = 0;
      mockServer.use(
        http.get(shotUrl, () => {
          requests += 1;
          return HttpResponse.error();
        }),
      );
      const client = createClient({
        baseUrl: "http://gaggiuino.local",
        initialDelayMs: 1,
      });

      const [first, second] = await Promise.allSettled([
        client.getShotData(shotId),
        client.getShotData(shotId),
      ]);

      expect(requests).toBe(3);
      expect(first).toMatchObject({
        reason: expect.any(UpstreamUnreachableError),
        status: "rejected",
      });
      expect(second).toEqual(first);
    });

    it("still sends a request per call for machine status", async () => {
      // get_status promises a reading taken after the call. A request sent
      // before the call could be from before a write the caller saw finish.
      const { read, release } = heldRead(
        "http://gaggiuino.local/api/system/status",
        () => HttpResponse.json([mockMachineStatus]),
      );
      const client = createClient({ baseUrl: "http://gaggiuino.local" });

      const both = Promise.all([client.getStatus(), client.getStatus()]);
      release();
      await both;

      expect(read.requests).toBe(2);
    });

    it("does not let a read that starts after a write join a read from before it", async () => {
      let listed = [{ id: "15", name: "Zer0" }];
      const { arrived, read, release } = heldRead(
        "http://gaggiuino.local/api/profiles/all",
        () => HttpResponse.json(listed),
      );
      mockServer.use(
        http.post("http://gaggiuino.local/api/profile", () => {
          listed = [...listed, { id: "4", name: "New" }];
          return HttpResponse.json({ id: 4 });
        }),
      );
      const client = createClient({ baseUrl: "http://gaggiuino.local" });
      const names = (list: { profiles: Array<{ name?: string }> }) =>
        list.profiles.map(({ name }) => name);

      const before = client.getMachineProfiles();
      await arrived;
      await client.createProfile(mockProfileDefinition);
      const after = client.getMachineProfiles();
      // Its own request, not the one from before the write, which is still
      // held.
      await vi.waitFor(() => expect(read.requests).toBe(2));
      expect(names(await after)).toEqual(["Zer0", "New"]);

      release();
      expect(names(await before)).toEqual(["Zer0"]);
      // The read from after the write stored its list. The read from before
      // it finished last and did not replace that list.
      expect(names(await client.getMachineProfiles())).toEqual(["Zer0", "New"]);
      expect(read.requests).toBe(2);
    });
  });

  describe("a read whose caller stops waiting", () => {
    // The machine serves one request at a time. A read nobody will use keeps
    // it from serving the next caller, and before this a read abandoned by
    // its client ran to the end, retries and all.
    const statusUrl = "http://gaggiuino.local/api/system/status";
    const shotUrl = "http://gaggiuino.local/api/shots/1706547890";
    const shotId = "1706547890";

    afterEach(() => {
      resetClient();
    });

    it("aborts the request, sends no other, and leaves /health alone", async () => {
      resetClient();
      const machine = abortableRead(statusUrl, () =>
        HttpResponse.json([mockMachineStatus]),
      );
      const client = createClient({
        baseUrl: "http://gaggiuino.local",
        initialDelayMs: 1,
      });
      const caller = new AbortController();

      const status = client.getStatus(caller.signal);
      await machine.arrived;
      caller.abort(new Error("Connection closed"));

      await expect(status).rejects.toMatchObject({
        name: "ReadAbortedError",
        path: "/api/system/status",
        reason: "Connection closed",
      });
      await vi.waitFor(() => expect(machine.read.aborted).toBe(true));
      expect(machine.read.requests).toBe(1);
      // A caller that left says nothing about the machine.
      expect(getUpstreamHealth().state).toBe("unknown");
    });

    it("is not an unreachable result, even when the last attempt is the one aborted", async () => {
      // The last attempt's failure is what marks the machine unreachable and
      // starts the fail-fast window. An abort there must do neither.
      resetClient();
      let requests = 0;
      let caller = new AbortController();
      mockServer.use(
        http.get(statusUrl, async ({ request }) => {
          requests += 1;
          if (requests === 2) {
            caller.abort("the client went away");
            await new Promise((resolve) => {
              request.signal.addEventListener("abort", resolve);
            });
          }
          return HttpResponse.error();
        }),
      );
      const client = createClient({
        baseUrl: "http://gaggiuino.local",
        initialDelayMs: 1,
        maxRetries: 2,
      });

      await expect(client.getStatus(caller.signal)).rejects.toMatchObject({
        name: "ReadAbortedError",
        reason: "the client went away",
      });
      expect(requests).toBe(2);
      expect(getUpstreamHealth().state).toBe("unknown");

      // No window either: the next failure gets the whole ladder.
      caller = new AbortController();
      const next = await client.getStatus().catch((error) => error);
      expect(next).toBeInstanceOf(UpstreamUnreachableError);
      expect((next as UpstreamUnreachableError).attempts).toBe(2);
    });

    it("stops a backoff, not only a request", async () => {
      // A minute of backoff would outlast the test. The abort must end it.
      let requests = 0;
      mockServer.use(
        http.get(statusUrl, () => {
          requests += 1;
          return HttpResponse.error();
        }),
      );
      const client = createClient({
        baseUrl: "http://gaggiuino.local",
        initialDelayMs: 60_000,
        maxRetries: 2,
        overallTimeoutMs: 120_000,
      });
      const caller = new AbortController();

      const status = client.getStatus(caller.signal).catch((error) => error);
      await vi.waitFor(() => expect(requests).toBe(1));
      await delay(20);
      caller.abort(new Error("Connection closed"));

      expect(await status).toBeInstanceOf(ReadAbortedError);
      expect(requests).toBe(1);
    });

    it("answers no caller that has already gone, not even from the cache", async () => {
      // So a walk back through shot history stops at its next probe, cached
      // or not.
      let requests = 0;
      mockServer.use(
        http.get(shotUrl, () => {
          requests += 1;
          return HttpResponse.json([mockShotData]);
        }),
      );
      const client = createClient({ baseUrl: "http://gaggiuino.local" });
      await client.getShotData(shotId);
      const caller = new AbortController();
      caller.abort(new Error("Connection closed"));

      await expect(client.getShotData(shotId, caller.signal)).rejects.toThrow(
        ReadAbortedError,
      );
      expect(requests).toBe(1);
    });

    it("keeps a shared read going for the callers that stay", async () => {
      const machine = abortableRead(shotUrl, () =>
        HttpResponse.json([mockShotData]),
      );
      const client = createClient({ baseUrl: "http://gaggiuino.local" });
      const leaving = new AbortController();
      const staying = new AbortController();

      const left = client.getShotData(shotId, leaving.signal);
      const stayed = client.getShotData(shotId, staying.signal);
      await machine.arrived;
      leaving.abort(new Error("Connection closed"));

      await expect(left).rejects.toThrow(ReadAbortedError);
      machine.release();
      expect((await stayed).id).toBe(mockShotData.id);
      expect(machine.read.aborted).toBe(false);
      // The body was stored as usual.
      await client.getShotData(shotId);
      expect(machine.read.requests).toBe(1);
    });

    it("aborts a shared read once its last caller has gone, and starts afresh for the next", async () => {
      const machine = abortableRead(shotUrl, () =>
        HttpResponse.json([mockShotData]),
      );
      const client = createClient({ baseUrl: "http://gaggiuino.local" });
      const first = new AbortController();
      const second = new AbortController();

      const results = Promise.allSettled([
        client.getShotData(shotId, first.signal),
        client.getShotData(shotId, second.signal),
      ]);
      await machine.arrived;
      first.abort(new Error("Connection closed"));
      second.abort(new Error("Connection closed"));
      // At once, while the stopped request may still be settling: a caller
      // that arrives now must not join it.
      const next = client.getShotData(shotId);

      for (const result of await results) {
        expect(result).toMatchObject({
          reason: expect.any(ReadAbortedError),
          status: "rejected",
        });
      }
      await vi.waitFor(() => expect(machine.read.aborted).toBe(true));
      await vi.waitFor(() => expect(machine.read.requests).toBe(2));
      machine.release();
      expect((await next).id).toBe(mockShotData.id);
    });

    it("is kept going by a caller that cannot abort", async () => {
      // A caller with no signal never leaves, so the request is never left
      // without a caller.
      const machine = abortableRead(shotUrl, () =>
        HttpResponse.json([mockShotData]),
      );
      const client = createClient({ baseUrl: "http://gaggiuino.local" });
      const leaving = new AbortController();

      const stayed = client.getShotData(shotId);
      const left = client.getShotData(shotId, leaving.signal);
      await machine.arrived;
      leaving.abort(new Error("Connection closed"));

      await expect(left).rejects.toThrow(ReadAbortedError);
      machine.release();
      expect((await stayed).id).toBe(mockShotData.id);
      expect(machine.read.aborted).toBe(false);
    });

    it("leaves a newer read for the key alone when an evicted one is abandoned", async () => {
      // A write evicted the first read, and a second read took its place. The
      // first read's last caller leaving must not take the second one down.
      const machine = abortableRead(
        "http://gaggiuino.local/api/profiles/all",
        () => HttpResponse.json([{ id: "15", name: "Zer0" }]),
      );
      mockServer.use(
        http.post("http://gaggiuino.local/api/profile", () =>
          HttpResponse.json({ id: 4 }),
        ),
      );
      const client = createClient({ baseUrl: "http://gaggiuino.local" });
      const leaving = new AbortController();

      const before = client.getMachineProfiles(leaving.signal);
      await machine.arrived;
      await client.createProfile(mockProfileDefinition);
      const after = client.getMachineProfiles();
      await vi.waitFor(() => expect(machine.read.requests).toBe(2));
      leaving.abort(new Error("Connection closed"));
      await expect(before).rejects.toThrow(ReadAbortedError);

      machine.release();
      await after;
      // The newer read was still the entry, so it stored its list.
      await client.getMachineProfiles();
      expect(machine.read.requests).toBe(2);
    });
  });

  describe("upstream payload validation", () => {
    it("rejects an empty array as a malformed response", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/1", () =>
          HttpResponse.json([]),
        ),
      );

      const client = createClient({ baseUrl: "http://gaggiuino.local" });

      await expect(client.getShotData("1")).rejects.toThrow(
        MalformedUpstreamError,
      );
    });

    describe("the profile list", () => {
      // One odd entry used to fail the whole list, so list_profiles fell back
      // to the documentation and hid every real profile.
      function serveProfiles(body: object) {
        mockServer.use(
          http.get("http://gaggiuino.local/api/profiles/all", () =>
            HttpResponse.json(body),
          ),
        );
      }
      const client = () => createClient({ baseUrl: "http://gaggiuino.local" });

      it("keeps the entries it can read, and reports each one it cannot", async () => {
        serveProfiles([
          { id: "15", name: "Zer0" },
          { id: 16 },
          { id: { slot: 3 }, name: "Londinium" },
          "Blooming Espresso",
          { id: 42, name: "Sunday" },
        ]);

        const list = await client().getMachineProfiles();
        expect(list.profiles).toEqual([
          { id: "15", name: "Zer0" },
          { id: "42", name: "Sunday" },
        ]);
        expect(list.unreadable).toEqual([
          { index: 1, name: null, reason: expect.stringMatching(/^name: /) },
          {
            index: 2,
            name: "Londinium",
            reason: expect.stringMatching(/^id: /),
          },
          { index: 3, name: null, reason: expect.any(String) },
        ]);
      });

      it("does the same for a list the firmware wraps under a key", async () => {
        serveProfiles({ profiles: [{ id: "15", name: "Zer0" }, { id: 16 }] });

        const list = await client().getMachineProfiles();
        expect(list.profiles).toEqual([{ id: "15", name: "Zer0" }]);
        expect(list.unreadable).toEqual([
          { index: 1, name: null, reason: expect.stringMatching(/^name: /) },
        ]);
      });

      it("is malformed when no entry can be read, naming the path and the entries", async () => {
        serveProfiles([{ id: 16 }, { id: 17, name: 42 }]);
        const bare = client().getMachineProfiles();
        await expect(bare).rejects.toThrow(MalformedUpstreamError);
        await expect(bare).rejects.toThrow(
          /\/api\/profiles\/all: 0\.name: .*; 1\.name: /,
        );

        serveProfiles({ profiles: [{ id: 16 }] });
        await expect(client().getMachineProfiles()).rejects.toThrow(
          /\/api\/profiles\/all: profiles\.0\.name: /,
        );
      });

      it("still accepts an empty list, as it always did", async () => {
        serveProfiles([]);
        expect(await client().getMachineProfiles()).toEqual({
          profiles: [],
          unreadable: [],
        });
      });
    });

    it("names the missing fields in the malformed error", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/1", () =>
          HttpResponse.json([{ id: "1", duration: 340 }]),
        ),
      );

      const client = createClient({ baseUrl: "http://gaggiuino.local" });

      await expect(client.getShotData("1")).rejects.toThrow(/datapoints/);
    });

    it("does not retry a malformed response", async () => {
      let attempts = 0;
      mockServer.use(
        http.get("http://gaggiuino.local/api/system/status", () => {
          attempts += 1;
          return HttpResponse.json({ nonsense: true });
        }),
      );

      const client = createClient({
        baseUrl: "http://gaggiuino.local",
        initialDelayMs: 1,
      });

      await expect(client.getStatus()).rejects.toThrow(MalformedUpstreamError);
      expect(attempts).toBe(1);
    });

    describe("a 200 whose body is not JSON", () => {
      // Something answered, so this is not a machine that may be switched off.
      // A router page, a captive portal, or another device on the machine's
      // old IP address answers this way, and asking again gets the same page.
      afterEach(() => {
        resetClient();
      });

      it("is malformed after one attempt, and the machine counts as answering", async () => {
        let attempts = 0;
        mockServer.use(
          http.get("http://gaggiuino.local/api/system/status", () => {
            attempts += 1;
            return HttpResponse.html(
              "<!DOCTYPE html>\n<html>\n  <head><title>Router login</title></head>\n</html>",
            );
          }),
        );
        resetClient();
        const client = createClient({
          baseUrl: "http://gaggiuino.local",
          initialDelayMs: 1,
        });

        const error = await client.getStatus().catch((caught) => caught);

        expect(error).toBeInstanceOf(MalformedUpstreamError);
        expect(error).toMatchObject({
          detail:
            "body is not JSON (content-type text/html): <!DOCTYPE html> <html> <head><title>Router login</title></head> </html>",
          foreign: true,
          path: "/api/system/status",
        });
        expect(attempts).toBe(1);
        expect(getUpstreamHealth().state).toBe("ok");
      });

      it("is malformed when the body is empty, on Node as well as Bun", async () => {
        // Bun's response.json() returns null for an empty body and Node's
        // throws, so the same answer used to be "malformed" on one runtime
        // and "unreachable" on the other. `bun run test` and the coverage run
        // cover one runtime each.
        let attempts = 0;
        mockServer.use(
          http.get("http://gaggiuino.local/api/system/status", () => {
            attempts += 1;
            return new HttpResponse(null, { status: 200 });
          }),
        );
        const client = createClient({
          baseUrl: "http://gaggiuino.local",
          initialDelayMs: 1,
        });

        await expect(client.getStatus()).rejects.toMatchObject({
          detail: "body is empty (no content-type)",
          // Nothing marks it as another device's, so it keeps the firmware
          // advice rather than "check GAGGIUINO_URL".
          foreign: false,
          name: "MalformedUpstreamError",
        });
        expect(attempts).toBe(1);
      });

      it("blames the machine, not the URL, for a body labelled JSON that does not parse", async () => {
        // The machine labels its answers application/json. A broken body
        // with that label is a firmware bug, and the same bytes come back
        // every time.
        let attempts = 0;
        mockServer.use(
          http.get("http://gaggiuino.local/api/system/status", () => {
            attempts += 1;
            return new HttpResponse('[{"pressure":nan}]', {
              headers: { "content-type": "application/json" },
            });
          }),
        );
        const client = createClient({
          baseUrl: "http://gaggiuino.local",
          initialDelayMs: 1,
        });

        await expect(client.getStatus()).rejects.toMatchObject({
          detail:
            'body is not JSON (content-type application/json): [{"pressure":nan}]',
          foreign: false,
          name: "MalformedUpstreamError",
        });
        expect(attempts).toBe(1);
      });

      it("counts unlabelled markup as another device's page", async () => {
        // Bytes, not a string: a string body gets a text/plain label.
        mockServer.use(
          http.get(
            "http://gaggiuino.local/api/system/status",
            () =>
              new HttpResponse(
                new TextEncoder().encode("  <html><title>Login</title></html>"),
              ),
          ),
        );
        const client = createClient({ baseUrl: "http://gaggiuino.local" });

        await expect(client.getStatus()).rejects.toMatchObject({
          detail:
            "body is not JSON (no content-type): <html><title>Login</title></html>",
          foreign: true,
        });
      });

      it("quotes only the start of a long page", async () => {
        mockServer.use(
          http.get("http://gaggiuino.local/api/shots/1", () =>
            HttpResponse.text(`<p>${"filler ".repeat(500)}</p>`),
          ),
        );
        const client = createClient({ baseUrl: "http://gaggiuino.local" });

        const error = await client.getShotData("1").catch((caught) => caught);

        expect(error).toBeInstanceOf(MalformedUpstreamError);
        const { detail } = error as MalformedUpstreamError;
        expect(detail).toMatch(/^body is not JSON \(content-type text\/plain/);
        expect(detail.endsWith("…")).toBe(true);
        expect(detail.length).toBeLessThan(300);
      });

      it("quotes only the start of a long content type", async () => {
        // Whatever device answers on the address chooses the header, and the
        // detail reaches the model's text.
        mockServer.use(
          http.get(
            "http://gaggiuino.local/api/shots/1",
            () =>
              new HttpResponse("<html></html>", {
                headers: { "content-type": `text/html; x=${"y".repeat(5000)}` },
              }),
          ),
        );
        const client = createClient({ baseUrl: "http://gaggiuino.local" });

        const error = await client.getShotData("1").catch((caught) => caught);

        expect(error).toBeInstanceOf(MalformedUpstreamError);
        const { detail } = error as MalformedUpstreamError;
        expect(detail).toMatch(
          /^body is not JSON \(content-type text\/html; x=y+…\): <html><\/html>$/,
        );
        expect(detail.length).toBeLessThan(300);
      });

      it("still retries a body that breaks off in the middle", async () => {
        // A connection that drops part-way through the body is a network
        // failure, not an answer, so it keeps the unreachable path.
        let attempts = 0;
        mockServer.use(
          http.get("http://gaggiuino.local/api/system/status", () => {
            attempts += 1;
            const stream = new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(new TextEncoder().encode('[{"temper'));
                controller.error(new Error("connection reset"));
              },
            });
            return new HttpResponse(stream, {
              headers: { "content-type": "application/json" },
            });
          }),
        );
        resetClient();
        const client = createClient({
          baseUrl: "http://gaggiuino.local",
          initialDelayMs: 1,
          maxRetries: 2,
        });

        await expect(client.getStatus()).rejects.toThrow(
          UpstreamUnreachableError,
        );
        expect(attempts).toBe(2);
        expect(getUpstreamHealth().state).toBe("unreachable");
      });
    });

    it("preserves datapoint fields it does not know about", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/1", () =>
          HttpResponse.json([
            {
              ...mockShotData,
              datapoints: { ...mockShotData.datapoints, customField: [1, 2] },
            },
          ]),
        ),
      );

      const client = createClient({ baseUrl: "http://gaggiuino.local" });
      const shot = await client.getShotData("1");

      expect(shot.datapoints.customField).toEqual([1, 2]);
    });

    it("stringifies a numeric shot id", async () => {
      mockServer.use(
        http.get("http://gaggiuino.local/api/shots/1", () =>
          HttpResponse.json([{ ...mockShotData, id: 1706547890 }]),
        ),
      );

      const client = createClient({ baseUrl: "http://gaggiuino.local" });
      const shot = await client.getShotData("1");

      expect(shot.id).toBe("1706547890");
    });
  });

  describe("the process-wide client", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      resetClient();
    });

    it("reads GAGGIUINO_URL when it builds a client, not at import", async () => {
      // resetClient is the seam, so a test that changes the variable and
      // resets has to reach the new machine.
      let requests = 0;
      mockServer.use(
        http.get("http://10.0.0.9/api/system/status", () => {
          requests += 1;
          return HttpResponse.json([mockMachineStatus]);
        }),
      );
      vi.stubEnv("GAGGIUINO_URL", " http://10.0.0.9/ ");
      resetClient({ initialDelayMs: 1 });

      await getClient().getStatus();

      expect(requests).toBe(1);
      // The validated form index.ts logs at startup, not the raw variable.
      expect(getMachineUrl()).toBe("http://10.0.0.9");
    });

    it("names the URL a resetClient override set", () => {
      vi.stubEnv("GAGGIUINO_URL", "http://10.0.0.9");
      resetClient({ baseUrl: "http://10.0.0.7/" });

      expect(getMachineUrl()).toBe("http://10.0.0.7");
    });
  });
});
