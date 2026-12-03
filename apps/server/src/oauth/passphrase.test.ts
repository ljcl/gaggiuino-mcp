import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { HASH_PASSPHRASE_IMAGE_COMMAND } from "../mcpAuth";
import { TEST_PASSPHRASE, TEST_PASSPHRASE_HASH } from "./__fixtures__";
import {
  hashPassphrase,
  isWellFormedHash,
  verifyPassphrase,
} from "./passphrase";

/**
 * Every assertion that reaches scrypt costs ~36 ms, which is the module's whole
 * point rather than a slow test. So the derive path is exercised deliberately
 * and each malformed-hash case is shaped to be refused before a key is derived.
 */

/** The fixture's own salt, so a malformed hash differs only in the named way. */
const SALT = TEST_PASSPHRASE_HASH.split("$")[4] as string;

describe("hashPassphrase", () => {
  it("produces a hash the same passphrase verifies against", async () => {
    const stored = hashPassphrase("kitchen-passphrase");
    expect(await verifyPassphrase("kitchen-passphrase", stored)).toBe(true);
  });

  it("salts every hash, so one passphrase has many encodings", async () => {
    const first = hashPassphrase(TEST_PASSPHRASE);
    const second = hashPassphrase(TEST_PASSPHRASE);

    expect(first).not.toBe(second);
    // The work factor is the security claim: an N quietly reduced to something
    // cheap still round-trips, so nothing else in this file would notice.
    expect(first.startsWith("scrypt$16384$8$1$")).toBe(true);
    expect(await verifyPassphrase(TEST_PASSPHRASE, first)).toBe(true);
    expect(await verifyPassphrase(TEST_PASSPHRASE, second)).toBe(true);
  });
});

describe("verifyPassphrase", () => {
  it("verifies the passphrase the pinned fixture hash was made from", async () => {
    // A failure here is the fixture being wrong, not this module: every other
    // OAuth suite logs in with TEST_PASSPHRASE against TEST_PASSPHRASE_HASH,
    // and a stale pin breaks them all somewhere far less obvious than here.
    expect(await verifyPassphrase(TEST_PASSPHRASE, TEST_PASSPHRASE_HASH)).toBe(
      true,
    );
  });

  it("rejects a passphrase that is not the one that was hashed", async () => {
    expect(
      await verifyPassphrase("not-the-passphrase", TEST_PASSPHRASE_HASH),
    ).toBe(false);
  });

  it("accepts either unicode form of the same passphrase", async () => {
    // A precomposed é and an e followed by a combining acute are one
    // passphrase to the owner typing it; which one arrives is decided by their
    // keyboard and browser, not by them. Hence the NFKC pass in `derive`.
    const composed = "caf\u00E9-machine";
    const decomposed = "cafe\u0301-machine";
    expect(composed).not.toBe(decomposed);

    const stored = hashPassphrase(decomposed);
    expect(await verifyPassphrase(composed, stored)).toBe(true);
    expect(await verifyPassphrase(decomposed, stored)).toBe(true);
  });

  it("folds compatibility characters the way NFKC and not NFC does", async () => {
    // NFC would satisfy the composed/decomposed case above just as well, so
    // this is the assertion pinning the normalisation `derive` declares.
    const stored = hashPassphrase("\uFB01rst-crack");
    expect(await verifyPassphrase("first-crack", stored)).toBe(true);
  });

  it("refuses a stored value that is not in the scheme's shape", async () => {
    // The stored hash is environment input and the login path is reachable by
    // anyone who can load the consent page, so a misconfiguration has to be a
    // refusal rather than an exception out of the consent POST.
    expect(await verifyPassphrase(TEST_PASSPHRASE, "")).toBe(false);
    expect(await verifyPassphrase(TEST_PASSPHRASE, TEST_PASSPHRASE)).toBe(
      false,
    );
    expect(
      await verifyPassphrase(TEST_PASSPHRASE, `scrypt$16384$8$1$${SALT}`),
    ).toBe(false);
    expect(
      await verifyPassphrase(TEST_PASSPHRASE, `${TEST_PASSPHRASE_HASH}$extra`),
    ).toBe(false);
    expect(
      await verifyPassphrase(
        TEST_PASSPHRASE,
        TEST_PASSPHRASE_HASH.replace("scrypt$", "argon2id$"),
      ),
    ).toBe(false);
  });

  it("refuses a stored hash whose parameters are not integers", async () => {
    for (const stored of [
      TEST_PASSPHRASE_HASH.replace("$16384$", "$sixteen-k$"),
      TEST_PASSPHRASE_HASH.replace("$8$1$", "$eight$1$"),
      TEST_PASSPHRASE_HASH.replace("$8$1$", "$8$one$"),
    ]) {
      expect(await verifyPassphrase(TEST_PASSPHRASE, stored)).toBe(false);
    }
  });

  it("refuses a stored hash with no key to compare against", async () => {
    // `secretsMatch` reports two empty strings equal, so an empty key segment
    // is the one malformed hash that could otherwise verify a passphrase.
    expect(await verifyPassphrase("", `scrypt$16384$8$1$${SALT}$`)).toBe(false);
  });

  it("refuses parameters scrypt itself would throw on", async () => {
    // An N past the stated 64 MiB cap makes `scrypt` throw rather than
    // return, and a login attempt is not the place to discover that.
    expect(
      await verifyPassphrase(
        TEST_PASSPHRASE,
        TEST_PASSPHRASE_HASH.replace("$16384$", `$${2 ** 30}$`),
      ),
    ).toBe(false);
  });

  it("derives off the event loop", async () => {
    // The consent POST is public, and the server pays ~36 ms for every check.
    // `scryptSync` held the event loop for all of it, so a crowd of wrong
    // passphrases stalled every other request, `/health` included (#252).
    // An immediate queued after the call runs before the check settles only
    // if the derive left the loop free.
    let loopRan = false;
    const verdict = verifyPassphrase(
      "not-the-passphrase",
      TEST_PASSPHRASE_HASH,
    );
    setImmediate(() => {
      loopRan = true;
    });
    expect(await verdict).toBe(false);
    expect(loopRan).toBe(true);
  });
});

describe("isWellFormedHash agrees with verifyPassphrase", () => {
  // The startup check must reject everything the verifier cannot use: a hash
  // accepted at startup yet unusable at login is exactly the failure the check
  // exists to prevent.
  const REAL = TEST_PASSPHRASE_HASH;
  const [, n, r, p, salt, key] = REAL.split("$") as [
    string,
    string,
    string,
    string,
    string,
    string,
  ];

  const MISTYPED = [
    ["a non-integer r", `scrypt$${n}$eight$${p}$${salt}$${key}`],
    ["a non-integer p", `scrypt$${n}$${r}$one$${salt}$${key}`],
    // `Number("")` is 0, which `Number.isInteger` accepts.
    ["an empty N", `scrypt$$${r}$${p}$${salt}$${key}`],
    ["a zero N", `scrypt$0$${r}$${p}$${salt}$${key}`],
    ["a negative N", `scrypt$-16384$${r}$${p}$${salt}$${key}`],
    ["an empty salt", `scrypt$${n}$${r}$${p}$$${key}`],
    ["a truncated key", `scrypt$${n}$${r}$${p}$${salt}$${key.slice(0, 20)}`],
  ] as const;

  it("rejects at startup everything the verifier cannot use", async () => {
    for (const [label, stored] of MISTYPED) {
      expect(isWellFormedHash(stored), label).toBe(false);
      expect(await verifyPassphrase(TEST_PASSPHRASE, stored), label).toBe(
        false,
      );
    }
  });

  it("still accepts the real thing", async () => {
    expect(isWellFormedHash(REAL)).toBe(true);
    expect(await verifyPassphrase(TEST_PASSPHRASE, REAL)).toBe(true);
  });
});

describe("isWellFormedHash", () => {
  it("accepts a hash hashPassphrase produced", () => {
    expect(isWellFormedHash(TEST_PASSPHRASE_HASH)).toBe(true);
  });

  it("rejects the passphrase itself", () => {
    // The mistake this startup check exists for: MCP_OAUTH_PASSPHRASE_HASH set
    // to the passphrase. Accepted at startup it becomes a machine that refuses
    // every correct passphrase and explains nothing about why.
    expect(isWellFormedHash(TEST_PASSPHRASE)).toBe(false);
  });

  it("rejects a hash that is truncated, mislabelled or short of a key", () => {
    expect(isWellFormedHash(`scrypt$16384$8$1$${SALT}`)).toBe(false);
    expect(
      isWellFormedHash(TEST_PASSPHRASE_HASH.replace("scrypt$", "argon2id$")),
    ).toBe(false);
    expect(
      isWellFormedHash(TEST_PASSPHRASE_HASH.replace("$16384$", "$sixteen-k$")),
    ).toBe(false);
    // Under sixteen bytes is not a scrypt key at any parameters — the shape a
    // hash arrives in when a line-wrapped `.env` value was pasted in half.
    expect(isWellFormedHash(`scrypt$16384$8$1$${SALT}$c2hvcnQ`)).toBe(false);
  });
});

const PACKAGE_ROOT = fileURLToPath(new URL("../../", import.meta.url));

describe("scripts/hash-passphrase.ts", () => {
  it("prints the hash line alone on stdout, and the hash verifies", async () => {
    // The script enters through passphrase.ts, so it loads the modules in a
    // different order from the server. A module-level read across the
    // passphrase.ts/mcpAuth.ts import cycle passes every other test here and
    // kills the script before it prompts.
    const passphrase = "kitchen passphrase";
    // The vitest timeout cannot stop a synchronous spawn, so the spawn has
    // its own. A script that never exits then fails here with a reason.
    const run = spawnSync("bun", ["run", "scripts/hash-passphrase.ts"], {
      cwd: PACKAGE_ROOT,
      encoding: "utf-8",
      input: `${passphrase}\n`,
      killSignal: "SIGKILL",
      timeout: 20_000,
    });
    // ETIMEDOUT when the 20 s ran out.
    expect(run.error?.message).toBeUndefined();
    expect(run.status, run.stderr).toBe(0);
    // Users append stdout to .env: the prompt belongs on stderr, and the
    // passphrase must not appear at all.
    expect(run.stderr).toContain("Owner passphrase:");
    const lines = run.stdout.split("\n").filter((line) => line !== "");
    expect(lines).toHaveLength(1);
    const match = /^MCP_OAUTH_PASSPHRASE_HASH='([^']+)'$/.exec(lines[0] ?? "");
    expect(match?.[1]).toBeDefined();
    expect(await verifyPassphrase(passphrase, match?.[1] ?? "")).toBe(true);
  }, 30_000);
});

describe("HASH_PASSPHRASE_IMAGE_COMMAND", () => {
  // `docker run <flags> <image> run <script>`: the image's entry point is
  // `bun`, so the words after the image are bun's arguments.
  const words = HASH_PASSPHRASE_IMAGE_COMMAND.split(" ");
  const imageAt = words.findIndex((word, i) => i > 1 && !word.startsWith("-"));
  const flags = words.slice(2, imageAt);
  const image = words[imageAt];
  const script = words.at(-1) ?? "";

  const IN_IMAGE = "apps/server/"; // WORKDIR /app, then the package's path

  it("is docker run, then bun run on a script", () => {
    expect(words.slice(0, 2)).toEqual(["docker", "run"]);
    expect(words.slice(imageAt + 1)).toEqual(["run", script]);
  });

  it("passes stdin and never asks for a TTY", () => {
    // A TTY merges the prompt and the echoed passphrase into stdout, so the
    // passphrase itself would land in .env. `-it` is the habit to catch.
    expect(flags).toContain("-i");
    for (const flag of flags) {
      expect(flag, flag).not.toMatch(/^-[a-z]*t|^--tty/);
    }
  });

  it("runs a script this package ships, the same one the checkout route runs", () => {
    expect(script.startsWith(IN_IMAGE)).toBe(true);
    const fromPackage = script.slice(IN_IMAGE.length);
    expect(existsSync(join(PACKAGE_ROOT, fromPackage))).toBe(true);
    const manifest = JSON.parse(
      readFileSync(join(PACKAGE_ROOT, "package.json"), "utf-8"),
    ) as { scripts: Record<string, string> };
    expect(manifest.scripts["hash-passphrase"]).toBe(`bun run ${fromPackage}`);
  });

  const serverJson = JSON.parse(
    readFileSync(
      fileURLToPath(new URL("../../../../server.json", import.meta.url)),
      "utf-8",
    ),
  ) as {
    packages: {
      environmentVariables: { description: string; name: string }[];
      identifier: string;
      registryType: string;
    }[];
  };
  const oci = serverJson.packages.find((pkg) => pkg.registryType === "oci");

  it("runs the image the MCP registry lists", () => {
    // The identifier carries a release tag that publish-mcp.yml stamps; the
    // command leaves the tag off so it follows `latest`.
    expect(oci?.identifier.replace(/:[^/:]+$/, "")).toBe(image);
  });

  it("is the command .env.example and server.json give", () => {
    // The two files an operator with no checkout reads. A renamed image or a
    // moved script must fail here, not in somebody's first OAuth setup.
    const template = readFileSync(
      fileURLToPath(new URL("../../../../.env.example", import.meta.url)),
      "utf-8",
    );
    expect(template).toContain(`${HASH_PASSPHRASE_IMAGE_COMMAND} >> .env`);
    const variable = oci?.environmentVariables.find(
      ({ name }) => name === "MCP_OAUTH_PASSPHRASE_HASH",
    );
    expect(variable?.description).toContain(HASH_PASSPHRASE_IMAGE_COMMAND);
  });
});
