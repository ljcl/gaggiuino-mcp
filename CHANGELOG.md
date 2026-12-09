# Changelog

## [6.1.0](https://github.com/ljcl/gaggiuino-mcp/compare/v6.0.0...v6.1.0) (2026-12-09)


### Features

* **mcp-app:** mark pressure-collapse windows on the shot chart ([#266](https://github.com/ljcl/gaggiuino-mcp/issues/266)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* **server:** ask the user to type the profile name before delete_profile deletes it ([#313](https://github.com/ljcl/gaggiuino-mcp/issues/313)) ([ea228bc](https://github.com/ljcl/gaggiuino-mcp/commit/ea228bc19399ef1d9d6b05c485f6048b42b9a586))
* **server:** cancel upstream reads when the MCP request is cancelled or the server stops ([#237](https://github.com/ljcl/gaggiuino-mcp/issues/237)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* **server:** let the user pick between same-named profiles instead of refusing ([#314](https://github.com/ljcl/gaggiuino-mcp/issues/314)) ([f918a28](https://github.com/ljcl/gaggiuino-mcp/commit/f918a28cb30b26b75a2df1066251851f8605e06b))
* **server:** serve the dial-in guidance as an MCP skill ([#312](https://github.com/ljcl/gaggiuino-mcp/issues/312)) ([28d4f22](https://github.com/ljcl/gaggiuino-mcp/commit/28d4f224076fbaa7d20d1651c998bcca25be74cb))


### Bug Fixes

* **deps:** bump @modelcontextprotocol/server and core from 2.0.0 to 2.4.0 ([#310](https://github.com/ljcl/gaggiuino-mcp/issues/310)) ([7023949](https://github.com/ljcl/gaggiuino-mcp/commit/70239491dba43947d42598c0b2fbd1436ff0bced))
* **deps:** bump oven/bun from 1.4.2 to 1.4.5 ([#320](https://github.com/ljcl/gaggiuino-mcp/issues/320)) ([9490567](https://github.com/ljcl/gaggiuino-mcp/commit/9490567c6eb4c6ab0d38a6de0825299bf75c0785))
* **deps:** clear the high and critical audit advisories ([#291](https://github.com/ljcl/gaggiuino-mcp/issues/291)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* **mcp-app:** check tool-result JSON at readToolJson so a bad shot shows an error, not NaN ([#180](https://github.com/ljcl/gaggiuino-mcp/issues/180)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* **mcp-app:** fit the chart to the viewport in fullscreen, and declare fullscreen in appCapabilities ([#256](https://github.com/ljcl/gaggiuino-mcp/issues/256)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* **mcp-app:** keep keyboard focus and screen-reader narration in step with the compare flow and the chart ([#259](https://github.com/ljcl/gaggiuino-mcp/issues/259)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* **mcp-app:** keep the legend inside the card at 360 px and size mobile tap targets to 44 px ([#257](https://github.com/ljcl/gaggiuino-mcp/issues/257)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* **mcp-app:** never leave the shot graph blank or stuck ([#260](https://github.com/ljcl/gaggiuino-mcp/issues/260)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* **mcp-app:** send the comparison context before asking the model to compare ([#258](https://github.com/ljcl/gaggiuino-mcp/issues/258)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* **mcp-app:** size the render-failure Retry for touch ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* one first-drip rule for get_shot_data and the chart, dated from the last rise ([#262](https://github.com/ljcl/gaggiuino-mcp/issues/262)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* **repo:** friendly failures for fake-machine port conflicts and story-shots flags ([#197](https://github.com/ljcl/gaggiuino-mcp/issues/197)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* **server:** answer unknown tools with JSON-RPC -32602 instead of an isError result ([#181](https://github.com/ljcl/gaggiuino-mcp/issues/181)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* **server:** bound request bodies and logged fields on the public OAuth routes ([#253](https://github.com/ljcl/gaggiuino-mcp/issues/253)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* **server:** check Origin and Host before token verification on /mcp ([#176](https://github.com/ljcl/gaggiuino-mcp/issues/176)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* **server:** close the in-flight race in write-path cache eviction, and pin both delete evictions in tests ([#232](https://github.com/ljcl/gaggiuino-mcp/issues/232)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* **server:** derive the scope gate fail-closed when readOnlyHint is absent ([#182](https://github.com/ljcl/gaggiuino-mcp/issues/182)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* **server:** encode shot ids so a read-only shot tool cannot reach other machine endpoints ([#234](https://github.com/ljcl/gaggiuino-mcp/issues/234)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* **server:** expose WWW-Authenticate, not the retired mcp-session-id, to allowlisted origins ([#247](https://github.com/ljcl/gaggiuino-mcp/issues/247)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* **server:** log a startup port conflict as a record, and say what an open /mcp really allows ([#277](https://github.com/ljcl/gaggiuino-mcp/issues/277)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* **server:** measure pressureDeviationBar only where the profile drives pressure ([#263](https://github.com/ljcl/gaggiuino-mcp/issues/263)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* **server:** put the fields the model is told to read into the tool text, not only structuredContent; the espresso-dial-in skill digest changes, so hosts ask to approve the skill again ([#264](https://github.com/ljcl/gaggiuino-mcp/issues/264)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* **server:** report a 200 with a non-JSON body as malformed, not as a machine that may be off ([#231](https://github.com/ljcl/gaggiuino-mcp/issues/231)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* **server:** report pressure collapses only in phases that hold a pressure target ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* **server:** report pressure-collapse events in get_latest_shot_id's answer ([#265](https://github.com/ljcl/gaggiuino-mcp/issues/265)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* **server:** report the measured fall in a pressure-collapse event ([#190](https://github.com/ljcl/gaggiuino-mcp/issues/190)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* **server:** send CORS headers on early rejections for allowlisted origins ([#185](https://github.com/ljcl/gaggiuino-mcp/issues/185)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* **server:** stop a compressed client document from inflating past the CIMD size cap ([#251](https://github.com/ljcl/gaggiuino-mcp/issues/251)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* **server:** stop the shared consent rate-limit bucket from locking the owner out, and check passphrases off the event loop ([#252](https://github.com/ljcl/gaggiuino-mcp/issues/252)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* **server:** substitute guidance placeholders with replacer functions ([#178](https://github.com/ljcl/gaggiuino-mcp/issues/178)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* **server:** tell the user when the machine name did not resolve, not only that the machine may be off ([#233](https://github.com/ljcl/gaggiuino-mcp/issues/233)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* **server:** tolerate a malformed element in /api/profiles/all instead of failing the whole list ([#179](https://github.com/ljcl/gaggiuino-mcp/issues/179)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))


### Performance Improvements

* **mcp-app:** stop ext-apps' dynamic import("zod/v4") from inlining all of zod ([#255](https://github.com/ljcl/gaggiuino-mcp/issues/255)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* **server:** make one attempt, not the full retry ladder, right after the machine was unreachable ([#236](https://github.com/ljcl/gaggiuino-mcp/issues/236)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))
* **server:** share one in-flight request between concurrent identical machine reads ([#235](https://github.com/ljcl/gaggiuino-mcp/issues/235)) ([17a6289](https://github.com/ljcl/gaggiuino-mcp/commit/17a628939b6dffcff759bb4e002a4183b74fc9eb))

## [6.0.0](https://github.com/ljcl/gaggiuino-mcp/compare/v5.0.1...v6.0.0) (2026-09-27)


### ⚠ BREAKING CHANGES

* **server:** tools and prompts that keep their promises ([#289](https://github.com/ljcl/gaggiuino-mcp/issues/289))

**Upgrade note.** The advertised input schema of `upload_profile` changed: `recipe` and
`globalStopConditions` now accept `null`. A host that stored "always allow" for `upload_profile`
asks you to approve it again. No other tool's approval moves. A move from 6.0 to the `4.0` pin,
and the move back, change it the same way. See README > Upgrading.

### Features

* **server:** tools and prompts that keep their promises ([#289](https://github.com/ljcl/gaggiuino-mcp/issues/289)) ([3a0c5ae](https://github.com/ljcl/gaggiuino-mcp/commit/3a0c5aef9b3a277594386158b9390642411ec5af))

## [5.0.1](https://github.com/ljcl/gaggiuino-mcp/compare/v5.0.0...v5.0.1) (2026-09-27)


### Bug Fixes

* **docker:** install only the server's runtime packages in the image ([#283](https://github.com/ljcl/gaggiuino-mcp/issues/283)) ([bcb525f](https://github.com/ljcl/gaggiuino-mcp/commit/bcb525fa89a177cae1e17357cf482b0d1cad2d20))
* **docker:** make the HEALTHCHECK follow PORT, and stop the runtime user owning its own code ([#288](https://github.com/ljcl/gaggiuino-mcp/issues/288)) ([34c01f9](https://github.com/ljcl/gaggiuino-mcp/commit/34c01f9577a34f9e39e49e00cab47f97b29e36ee))

## [5.0.0](https://github.com/ljcl/gaggiuino-mcp/compare/v4.0.1...v5.0.0) (2026-09-26)


### ⚠ BREAKING CHANGES

* serve only the 2026-07-28 stateless MCP revision ([#223](https://github.com/ljcl/gaggiuino-mcp/issues/223))

**Upgrade note.** This release serves only the 2026-07-28 MCP revision. A client that still
speaks a 2025 revision cannot connect: it gets HTTP 400 and JSON-RPC error `-32022`, and the
server logs `mcp.legacy_refused` with the client's name and version. claude.ai, Claude Desktop
and the mobile apps speak 2026-07-28. Claude Code speaks it from v2.1.232, or from v2.1.274 in a
session that does not fetch feature flags, and not while `MCP_SDK_GENERATION=v1` or
`MCP_PROTOCOL_NEGOTIATION=legacy` is set. If you cannot update a client, set
`GAGGIUINO_MCP_TAG=4.0`, the last line that serves both revisions. Like every older line, it
gets no fixes, security fixes included. No tool's approval moves in this release. See README >
Upgrading.

### Code Refactoring

* serve only the 2026-07-28 stateless MCP revision ([#223](https://github.com/ljcl/gaggiuino-mcp/issues/223)) ([4bb2e69](https://github.com/ljcl/gaggiuino-mcp/commit/4bb2e69971185bb723ec1bb2241e9334a1e929fa))

## [4.0.1](https://github.com/ljcl/gaggiuino-mcp/compare/v4.0.0...v4.0.1) (2026-09-26)


### Bug Fixes

* **deps:** bump @vitejs/plugin-react from 6.0.5 to 6.1.0 in the production-minor-patch group ([#203](https://github.com/ljcl/gaggiuino-mcp/issues/203)) ([a6325d5](https://github.com/ljcl/gaggiuino-mcp/commit/a6325d5b95535ab3abb602c67a5b2ccd8a5e1dea))
* **deps:** bump Bun to 1.4.2, zod to 4.6, React to 19.3, and vitest to 5 ([#222](https://github.com/ljcl/gaggiuino-mcp/issues/222)) ([a02c6c0](https://github.com/ljcl/gaggiuino-mcp/commit/a02c6c022c466a904f79306373b3701f3ed41b43))

## [4.0.0](https://github.com/ljcl/gaggiuino-mcp/compare/v3.2.0...v4.0.0) (2026-08-22)


### ⚠ BREAKING CHANGES

* **server:** upgrade to the 2026-07-28 MCP revision with dual-era serving ([#173](https://github.com/ljcl/gaggiuino-mcp/issues/173))

### Features

* **server:** upgrade to the 2026-07-28 MCP revision with dual-era serving ([#173](https://github.com/ljcl/gaggiuino-mcp/issues/173)) ([a682760](https://github.com/ljcl/gaggiuino-mcp/commit/a682760c97179a10823cfbee98d63714eb26eac5))

## [3.2.0](https://github.com/ljcl/gaggiuino-mcp/compare/v3.1.0...v3.2.0) (2026-08-15)


### Features

* **server:** teach the guidance to recognise upstream flow restriction ([#169](https://github.com/ljcl/gaggiuino-mcp/issues/169)) ([5ccba17](https://github.com/ljcl/gaggiuino-mcp/commit/5ccba17b37dd838f4494b3462c6dd2726913d513))


### Bug Fixes

* **mcp-app:** accept a numeric shot id in the graph's tool-input parser ([#167](https://github.com/ljcl/gaggiuino-mcp/issues/167)) ([a428d6a](https://github.com/ljcl/gaggiuino-mcp/commit/a428d6a80f9e2004bdf8f1151b66051837cc08ee))

## [3.1.0](https://github.com/ljcl/gaggiuino-mcp/compare/v3.0.0...v3.1.0) (2026-08-13)


### Features

* **mcp-app:** plot pressure against flow as a parametric trace ([#159](https://github.com/ljcl/gaggiuino-mcp/issues/159)) ([95c969d](https://github.com/ljcl/gaggiuino-mcp/commit/95c969df937a9e067a000b7e3adf5dc0fe8e2f15))


### Bug Fixes

* **server:** a re-authorized connector no longer dies on its first refresh ([#162](https://github.com/ljcl/gaggiuino-mcp/issues/162)) ([712f9b4](https://github.com/ljcl/gaggiuino-mcp/commit/712f9b4afdeb3c30af918a00bc6a73f7dcd55c74))
* **server:** key refresh replay detection on a claim, not the caller's client_id ([#164](https://github.com/ljcl/gaggiuino-mcp/issues/164)) ([f5526d9](https://github.com/ljcl/gaggiuino-mcp/commit/f5526d93f200b47aac539f5d7c169cf5fcb32311))
* **server:** tare-proof first-drip timing and teach the guidance to spot sensor faults ([#166](https://github.com/ljcl/gaggiuino-mcp/issues/166)) ([17545b2](https://github.com/ljcl/gaggiuino-mcp/commit/17545b293b975a12a8d177b41c34df172f701e28))

## [3.0.0](https://github.com/ljcl/gaggiuino-mcp/compare/v2.0.0...v3.0.0) (2026-08-09)


### ⚠ BREAKING CHANGES

* **server:** measure temperature and pressure against the profile's own targets ([#152](https://github.com/ljcl/gaggiuino-mcp/issues/152))

### Features

* **dev:** a fixture-backed fake Gaggiuino so the server runs without the machine ([#156](https://github.com/ljcl/gaggiuino-mcp/issues/156)) ([d8da101](https://github.com/ljcl/gaggiuino-mcp/commit/d8da101eadf75c13d11510eacd0b28e73b732e58))
* **server:** delegate token issuing to an external issuer with MCP_OAUTH_ISSUER ([#148](https://github.com/ljcl/gaggiuino-mcp/issues/148)) ([f87856c](https://github.com/ljcl/gaggiuino-mcp/commit/f87856ca343c8d633cdceef5b19f08afb98765f6))
* **server:** delete_profile, behind four independent gates ([#155](https://github.com/ljcl/gaggiuino-mcp/issues/155)) ([d8d3475](https://github.com/ljcl/gaggiuino-mcp/commit/d8d34758e569cb72fc6a26f0fab7c5ca909fed36))
* **server:** give the dial-in loop a stopping rule and profile edits a lever table ([#154](https://github.com/ljcl/gaggiuino-mcp/issues/154)) ([6cad1b7](https://github.com/ljcl/gaggiuino-mcp/commit/6cad1b7d65dbfab0382f29f77138ae268f4f15e8))
* **server:** measure temperature and pressure against the profile's own targets ([#152](https://github.com/ljcl/gaggiuino-mcp/issues/152)) ([3438190](https://github.com/ljcl/gaggiuino-mcp/commit/343819048717412039150a69985e9eb438f5db84))
* **server:** populate phases[].events with measured pressure collapses ([#150](https://github.com/ljcl/gaggiuino-mcp/issues/150)) ([6bdb702](https://github.com/ljcl/gaggiuino-mcp/commit/6bdb7026e426be05a960effdd822794577dbf3e3))


### Bug Fixes

* **server:** evict the quietest session at the cap instead of answering 503 ([#126](https://github.com/ljcl/gaggiuino-mcp/issues/126)) ([f5bda09](https://github.com/ljcl/gaggiuino-mcp/commit/f5bda094e68e6544f07201e76bd2435674ff537c))
* **server:** make the consent token stateless so /oauth/authorize cannot be evicted ([#130](https://github.com/ljcl/gaggiuino-mcp/issues/130)) ([9a5728e](https://github.com/ljcl/gaggiuino-mcp/commit/9a5728e3b8b8c4091cc8e1c08bc6195c3b6edd27))
* **server:** segment shot phases by the same rule the chart uses ([#149](https://github.com/ljcl/gaggiuino-mcp/issues/149)) ([75c3261](https://github.com/ljcl/gaggiuino-mcp/commit/75c32617a245374571b26e198bf0590989ba37c6))

## [2.0.0](https://github.com/ljcl/gaggiuino-mcp/compare/v1.7.0...v2.0.0) (2026-08-07)


### ⚠ BREAKING CHANGES

* **server:** remove MCP_AUTH_TOKEN in favour of OAuth ([#123](https://github.com/ljcl/gaggiuino-mcp/issues/123))

### Features

* **server:** remove MCP_AUTH_TOKEN in favour of OAuth ([#123](https://github.com/ljcl/gaggiuino-mcp/issues/123)) ([2e9d04f](https://github.com/ljcl/gaggiuino-mcp/commit/2e9d04f80b82ac6157932408382973868f8d4ab0))

## [1.7.0](https://github.com/ljcl/gaggiuino-mcp/compare/v1.6.0...v1.7.0) (2026-08-06)


### Features

* **server:** add a built-in OAuth authorization server ([#118](https://github.com/ljcl/gaggiuino-mcp/issues/118)) ([6a07a91](https://github.com/ljcl/gaggiuino-mcp/commit/6a07a913ebd7e68348bb0a5867c8070dbab48be1))
* **server:** serve OAuth metadata and verify access tokens on /mcp ([#117](https://github.com/ljcl/gaggiuino-mcp/issues/117)) ([eb41bfc](https://github.com/ljcl/gaggiuino-mcp/commit/eb41bfc7f59750dc81b01ed0cbbd45a47b0e69b8))
* **server:** support the main-7889b7d firmware's new REST surface ([#104](https://github.com/ljcl/gaggiuino-mcp/issues/104)) ([7ad4500](https://github.com/ljcl/gaggiuino-mcp/commit/7ad450021fd66e31be27f6ce8245ccadff3649c6))


### Bug Fixes

* **deps:** bump @vitejs/plugin-react from 6.0.4 to 6.0.5 in the production-minor-patch group ([#96](https://github.com/ljcl/gaggiuino-mcp/issues/96)) ([c3cb658](https://github.com/ljcl/gaggiuino-mcp/commit/c3cb65860e1c7dd4f5f98c2f2c496ecd8970a264))

## [1.6.0](https://github.com/ljcl/gaggiuino-mcp/compare/v1.5.0...v1.6.0) (2026-07-31)


### Features

* **server:** package the dial-in workflows as prompts ([#87](https://github.com/ljcl/gaggiuino-mcp/issues/87)) ([0aa6e83](https://github.com/ljcl/gaggiuino-mcp/commit/0aa6e83816510b0ce6c0384ecde3ab7a171ae409))

## [1.5.0](https://github.com/ljcl/gaggiuino-mcp/compare/v1.4.0...v1.5.0) (2026-07-30)


### Features

* **server:** make the machine the source of truth for its own data ([#85](https://github.com/ljcl/gaggiuino-mcp/issues/85)) ([944f1ec](https://github.com/ljcl/gaggiuino-mcp/commit/944f1ec6b6b001dadcaa46f0af83244ebdf125e7))

## [1.4.0](https://github.com/ljcl/gaggiuino-mcp/compare/v1.3.0...v1.4.0) (2026-07-29)


### Features

* **mcp-app:** label phase regions, chart temperature, and fix the tooltip ([#83](https://github.com/ljcl/gaggiuino-mcp/issues/83)) ([0085fd7](https://github.com/ljcl/gaggiuino-mcp/commit/0085fd77403a0d2764a848b4c440c78cc963ef9d))

## [1.3.0](https://github.com/ljcl/gaggiuino-mcp/compare/v1.2.0...v1.3.0) (2026-07-28)


### Features

* **ui:** make the chart palette colorblind-safe and flip the a11y story gate ([#79](https://github.com/ljcl/gaggiuino-mcp/issues/79)) ([a715255](https://github.com/ljcl/gaggiuino-mcp/commit/a71525587dfa2653a8887858e20b5829022fc2cb))


### Bug Fixes

* **server:** keep host permission grants from silently expiring ([#82](https://github.com/ljcl/gaggiuino-mcp/issues/82)) ([33248a8](https://github.com/ljcl/gaggiuino-mcp/commit/33248a8e2767f11b7ebc2430c86c0fcb77d333d0))

## [1.2.0](https://github.com/ljcl/gaggiuino-mcp/compare/v1.1.0...v1.2.0) (2026-07-28)


### Features

* **server:** harden the runtime for exposure over a tunnel ([#75](https://github.com/ljcl/gaggiuino-mcp/issues/75)) ([9bd8c96](https://github.com/ljcl/gaggiuino-mcp/commit/9bd8c962d237bc1f5dddc1afa2f05729ce347d14))


### Bug Fixes

* **server:** answer every discovery method and make the origin allowlist work ([#78](https://github.com/ljcl/gaggiuino-mcp/issues/78)) ([acc2fbc](https://github.com/ljcl/gaggiuino-mcp/commit/acc2fbcfc34f49a93ae45c1f9afad1a3b7092929))

## [1.1.0](https://github.com/ljcl/gaggiuino-mcp/compare/v1.0.1...v1.1.0) (2026-07-27)


### Features

* **docker:** consume published GHCR image in docker-compose ([#68](https://github.com/ljcl/gaggiuino-mcp/issues/68)) ([b577284](https://github.com/ljcl/gaggiuino-mcp/commit/b577284b32ff48bbfa67121bc9e8b2a5498f2b1a))
* **mcp-app:** extract shared app shell with error, retry, and host capabilities ([#72](https://github.com/ljcl/gaggiuino-mcp/issues/72)) ([e1f27de](https://github.com/ljcl/gaggiuino-mcp/commit/e1f27de8a9d99e31ca2e7faf8348e5ade026903b))


### Bug Fixes

* apply dark tokens under data-theme and derive token docs from tokens.css ([#70](https://github.com/ljcl/gaggiuino-mcp/issues/70)) ([a7c4f5c](https://github.com/ljcl/gaggiuino-mcp/commit/a7c4f5c1769e0306eaba8981cd92eb7b3c5caf0f))
* **deps:** bump recharts from 3.10.0 to 3.10.1 in the production-minor-patch group ([#64](https://github.com/ljcl/gaggiuino-mcp/issues/64)) ([51871ae](https://github.com/ljcl/gaggiuino-mcp/commit/51871ae79c0c7a519f99ca44fbe9b86bb84a1b14))
* enforce tool schemas with zod at a single dispatch point ([#67](https://github.com/ljcl/gaggiuino-mcp/issues/67)) ([f6d72e0](https://github.com/ljcl/gaggiuino-mcp/commit/f6d72e0f2eb511c975a14324faab7fc41b4090a5))

## [1.0.1](https://github.com/ljcl/gaggiuino-mcp/compare/v1.0.0...v1.0.1) (2026-07-25)


### Bug Fixes

* **deps:** bump the production-minor-patch group with 8 updates ([#12](https://github.com/ljcl/gaggiuino-mcp/issues/12)) ([bcd4253](https://github.com/ljcl/gaggiuino-mcp/commit/bcd42535b582214e740ecaa2fca57d9d63e79afc))
* **deps:** sync bun.lock with the merged production dependency bumps ([#16](https://github.com/ljcl/gaggiuino-mcp/issues/16)) ([12bda0c](https://github.com/ljcl/gaggiuino-mcp/commit/12bda0c4c6718fafc6da207b8bc6ac3756092666))
