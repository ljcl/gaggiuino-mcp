import { createInterface } from "node:readline/promises";
import { hashPassphrase } from "../src/oauth/passphrase";

/**
 * Print a scrypt hash of the owner passphrase, for `MCP_OAUTH_PASSPHRASE_HASH`.
 *
 * A script rather than a documented one-liner because the one-liner is long
 * enough to be copied wrong, and getting it wrong means either a passphrase
 * nobody can use or — worse — a plaintext passphrase in `.env`.
 *
 * Read from stdin rather than `argv`, so the passphrase never reaches the shell
 * history or the process table where `ps` would show it.
 *
 * The published image ships this file, so an operator with no checkout runs it
 * there. `HASH_PASSPHRASE_IMAGE_COMMAND` in `src/mcpAuth.ts` is the command,
 * with `-i` and never `-t`. A TTY merges stderr into stdout and echoes what is
 * typed, so the prompt and the passphrase would land in `.env` with the hash.
 * `oauth/passphrase.test.ts` runs this file, and `scripts/image-smoke.sh` runs
 * it in every image CI builds. Keep its imports inside `src/`: the runner
 * copies this one file from `scripts/`, not the folder.
 */

const rl = createInterface({ input: process.stdin, output: process.stderr });
const passphrase = await rl.question("Owner passphrase: ");
rl.close();

if (passphrase.trim().length < 8) {
  console.error("Refusing: use at least 8 characters.");
  process.exit(1);
}

// stdout carries only the hash, so `bun run hash-passphrase >> .env` and the
// image command both work, and the prompt above (on stderr) does not end up in
// the file.
//
// **Single-quoted, and that is not cosmetic.** The hash is
// `scrypt$16384$8$1$<salt>$<hash>`, so it contains `$16384`, `$8` and `$1` —
// which read as variable references to a shell and to anything that
// interpolates an env file. Single quotes suppress substitution for docker
// compose and for shells, and both strip them back off. Bun's own `.env`
// loader is the exception: it substitutes inside single quotes too, so under
// `bun run`, which loads apps/server/.env, this line arrives as `scrypt` and
// the server refuses it. The documented paths go through compose or a shell.
// A leading newline guards the other half
// of the same footgun: appending with `>>` onto a file whose last line has no
// trailing newline would otherwise splice this onto the end of that line.
console.log(`\nMCP_OAUTH_PASSPHRASE_HASH='${hashPassphrase(passphrase)}'`);
