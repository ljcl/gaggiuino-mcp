# Contributing

[AGENTS.md](AGENTS.md) and the files it points to are the full reference for
this repo. This page is the short path through them: the loop to run before a
pull request, and the rules that catch people out. Each section links to the
part that says why. The day-to-day commands are in the README's
[Development](README.md#development) section.

## Before you open a pull request

```bash
bun run check:affected   # quick: package tasks for your diff only
bun run check            # the whole repo, not only your diff
bun run test:stories     # after a change under packages/ or apps/storybook/
```

`test:stories` is not part of `check`. It renders every story in headless
Chromium, so it needs `bunx playwright install chromium --with-deps` first.
`--with-deps` also installs the system libraries Chromium needs on Linux. The
full gate, with the Docker build, is in
[Verification sweep](AGENTS.md#verification-sweep).

## Coverage thresholds go up, never by hand

`bun run test:coverage` can raise the thresholds in
`apps/server/vitest.config.ts`. Commit the new numbers. Do not edit them by
hand. See
[The ratchet is a script, not `autoUpdate`](AGENTS.md#the-ratchet-is-a-script-not-autoupdate).

## Look at a UI change

`bun run shots <story-id>` saves a story as a PNG under `story-shots/`, and
`bun run shots --list` prints the ids. The PNGs are for review only, and
nothing compares them. See
[Story screenshots](.claude/rules/storybook.md#story-screenshots).

## Work without the machine

`bun run fake-machine` serves recorded machine payloads on port 8080. Start
the server with `GAGGIUINO_URL=http://localhost:8080 bun run dev`. See
[Running without the machine](.claude/rules/server/fake-machine.md#running-without-the-machine).

## The pull request title is the release

Pull requests are squash-merged, so the title becomes the only commit on
`main`, and release-please reads nothing else. Write it as a Conventional
Commit: `fix:` cuts a patch release and `feat:` a minor one. See
[Releases](AGENTS.md#releases).
