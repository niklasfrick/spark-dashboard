# Changelog

## [0.25.0](https://github.com/niklasfrick/spark-dashboard/compare/spark-dashboard-v0.24.0...spark-dashboard-v0.25.0) (2026-12-31)


### Features

* **deploy:** pass the public dashboard's port through to the service ([@niklasfrick](https://github.com/niklasfrick)) ([9ad92c6](https://github.com/niklasfrick/spark-dashboard/commit/9ad92c6f4b83f2c5ce88557e747f8c982241a77b))
* **frontend:** edit the public dashboard at /public ([@niklasfrick](https://github.com/niklasfrick)) ([950e467](https://github.com/niklasfrick/spark-dashboard/commit/950e4679f3134a9863ecadf3ffe15e84b23dad31))
* **frontend:** give the dashboard a logo of its own ([@niklasfrick](https://github.com/niklasfrick)) ([751c02f](https://github.com/niklasfrick/spark-dashboard/commit/751c02f51b87f5a8f738c37b991c963f9c78c2cb))
* **frontend:** lead from the dashboard to the public one ([@niklasfrick](https://github.com/niklasfrick)) ([91ccf5f](https://github.com/niklasfrick/spark-dashboard/commit/91ccf5f50b629ac30bee325fbc68b537bb619a49))
* **frontend:** leave an engine's alias out of what the public dashboard says ([@niklasfrick](https://github.com/niklasfrick)) ([4a16d02](https://github.com/niklasfrick/spark-dashboard/commit/4a16d02917fbca9f36eb640121bec6bfa87b50d8))
* **frontend:** show a public dashboard that can only be looked at ([@niklasfrick](https://github.com/niklasfrick)) ([40df823](https://github.com/niklasfrick/spark-dashboard/commit/40df82312af923805c795652afb35f5626575f61))
* **frontend:** show swap usage and memory pressure in the Memory panel ([@niklasfrick](https://github.com/niklasfrick)) ([32d7790](https://github.com/niklasfrick/spark-dashboard/commit/32d7790c5867f25989d588ca1e256f8542cae99a))
* **metrics:** report swap usage and memory pressure ([@niklasfrick](https://github.com/niklasfrick)) ([eb13e57](https://github.com/niklasfrick/spark-dashboard/commit/eb13e57d23542d190ba8679b0db9809f5d8e4e73))
* **server:** let at most 100 visitors watch the public dashboard at once ([@niklasfrick](https://github.com/niklasfrick)) ([721bce8](https://github.com/niklasfrick/spark-dashboard/commit/721bce8f0622e4abf0ce09ec11f677b210f428a1))
* **server:** serve a view-only public dashboard on a port of its own ([@niklasfrick](https://github.com/niklasfrick)) ([1597f2c](https://github.com/niklasfrick/spark-dashboard/commit/1597f2c2f637eac36ff5fe1eca9efa014b227e6b))


### Bug Fixes

* **frontend:** name the host, not its memory size, where it does not report a value ([@niklasfrick](https://github.com/niklasfrick)) ([8c95ebf](https://github.com/niklasfrick/spark-dashboard/commit/8c95ebf8e79df413d11e83cab30468a62903dd96))
* **frontend:** say that there is no page at an address with a stray percent sign ([@niklasfrick](https://github.com/niklasfrick)) ([2036fb7](https://github.com/niklasfrick/spark-dashboard/commit/2036fb788db5c69719c20e85656c14c18a57f932))


### Dependencies & Chores

* **dev:** forward the public dashboard's port and address to the dev backend ([@niklasfrick](https://github.com/niklasfrick)) ([5622687](https://github.com/niklasfrick/spark-dashboard/commit/5622687b5e27fc4e823a81e0019cad8c1582a90b))

## [0.24.0](https://github.com/niklasfrick/spark-dashboard/compare/spark-dashboard-v0.23.0...spark-dashboard-v0.24.0) (2026-12-30)


### Features

* **engines:** report how busy a mixture of experts' experts are ([@niklasfrick](https://github.com/niklasfrick)) ([0daa35b](https://github.com/niklasfrick/spark-dashboard/commit/0daa35b49dc094fe6fb1a177e01c4b7d72d160a6))
* **frontend:** let figures get smaller for a token total in full ([@niklasfrick](https://github.com/niklasfrick)) ([b2493ea](https://github.com/niklasfrick/spark-dashboard/commit/b2493ea14aacb1141598889214b0325b7d7415bb))
* **frontend:** let the operator shorten a panel's token totals ([@niklasfrick](https://github.com/niklasfrick)) ([ddef802](https://github.com/niklasfrick/spark-dashboard/commit/ddef802d76f9f3555fc763cace0931abf5883cea))
* **frontend:** show a model's experts light up as they are used ([@niklasfrick](https://github.com/niklasfrick)) ([fdb3f0d](https://github.com/niklasfrick/spark-dashboard/commit/fdb3f0db1b6eb6496416b3e6343aba1d3185df4c))
* **frontend:** write token totals in full where a panel has room ([@niklasfrick](https://github.com/niklasfrick)) ([79eee2c](https://github.com/niklasfrick/spark-dashboard/commit/79eee2cda3bc56cd6a9484b6f986ee1b707cb884))


### Bug Fixes

* **frontend:** carry a rounded 1000K token count into millions ([@monlex13](https://github.com/monlex13)) ([427df96](https://github.com/niklasfrick/spark-dashboard/commit/427df9664cbac756eb80191498975a40fd421b14))


### Performance Improvements

* **feed:** keep the expert activity of the newest snapshot alone ([@niklasfrick](https://github.com/niklasfrick)) ([52f4aa6](https://github.com/niklasfrick/spark-dashboard/commit/52f4aa6e6003fe223636e46e121728711835e831))

## [0.23.0](https://github.com/niklasfrick/spark-dashboard/compare/spark-dashboard-v0.22.1...spark-dashboard-v0.23.0) (2026-12-29)


### Features

* **frontend:** move panels up and down the page on a phone ([@niklasfrick](https://github.com/niklasfrick)) ([403e75a](https://github.com/niklasfrick/spark-dashboard/commit/403e75ac4d1cce3455c6881bde6148916c85c607))


### Bug Fixes

* **deps:** update Rust crates and clear their security advisories ([@niklasfrick](https://github.com/niklasfrick)) ([d43a732](https://github.com/niklasfrick/spark-dashboard/commit/d43a732ef13815dcbfea9fc24cc317f92df3fdc6))
* **frontend:** restore the page on Discard, with the panel grid on gridstack 14 ([@niklasfrick](https://github.com/niklasfrick)) ([6807a2e](https://github.com/niklasfrick/spark-dashboard/commit/6807a2e9d7d3a1f640e9bb02728da296f39c23e9))


### Dependencies & Chores

* **deps:** build the image with Node 26 and Rust 1.100 ([@niklasfrick](https://github.com/niklasfrick)) ([1ce6a1d](https://github.com/niklasfrick/spark-dashboard/commit/1ce6a1d70190761a3d857f4168739da47a0b909e))
* **deps:** build the image with Rust 1.101 ([@niklasfrick](https://github.com/niklasfrick)) ([19a93df](https://github.com/niklasfrick/spark-dashboard/commit/19a93dfdda3812c1a626a54ab740c1633d77888c))
* **deps:** drop procfs's default features to remove chrono ([@niklasfrick](https://github.com/niklasfrick)) ([61cd1e6](https://github.com/niklasfrick/spark-dashboard/commit/61cd1e6ad03ab53001e3c7cd15c5ac7c18708231))
* **deps:** move the frontend tests to vitest 5 and jest-dom 8 ([@niklasfrick](https://github.com/niklasfrick)) ([b0d12bf](https://github.com/niklasfrick/spark-dashboard/commit/b0d12bfd80f04141afaa56c43ba866d652d1f645))
* **deps:** move the unit specs to jsdom 31 ([@niklasfrick](https://github.com/niklasfrick)) ([ef0ef6f](https://github.com/niklasfrick/spark-dashboard/commit/ef0ef6f60ad4b4a9c00c6e361fb7f5cd535beca8))
* **deps:** refresh the frontend packages to their latest in-range releases ([@niklasfrick](https://github.com/niklasfrick)) ([d06ba09](https://github.com/niklasfrick/spark-dashboard/commit/d06ba0974b0de0d126c19c97ce9c16860059799d))
* **deps:** take the types of Node 26 ([@niklasfrick](https://github.com/niklasfrick)) ([07e8730](https://github.com/niklasfrick/spark-dashboard/commit/07e87304d996ee909056708cacf41ecf7c3a2f72))
* **deps:** type-check the frontend with TypeScript 7 ([@niklasfrick](https://github.com/niklasfrick)) ([21b9986](https://github.com/niklasfrick/spark-dashboard/commit/21b998627ece9e98e8186d30b74a93257cf249ce))
* **deps:** update bollard to 0.22.0 ([@niklasfrick](https://github.com/niklasfrick)) ([bee4f7b](https://github.com/niklasfrick/spark-dashboard/commit/bee4f7baf322125f7c44c196df8c3601a92e35f7))
* **deps:** update data-encoding to 2.12.0 ([@niklasfrick](https://github.com/niklasfrick)) ([ed70d76](https://github.com/niklasfrick/spark-dashboard/commit/ed70d76287f3650435c716f7ecd9fc6a6030dea3))
* **deps:** update nvml-wrapper to 0.13.0 ([@niklasfrick](https://github.com/niklasfrick)) ([317cdba](https://github.com/niklasfrick/spark-dashboard/commit/317cdba5c09e3b78a8135fdb15574beab064feeb))
* **deps:** update prometheus-parse to 0.3.0 ([@niklasfrick](https://github.com/niklasfrick)) ([93d85a8](https://github.com/niklasfrick/spark-dashboard/commit/93d85a82ac1cd0969d5545b0141295042d934605))
* **deps:** update sysinfo to 0.40.5 ([@niklasfrick](https://github.com/niklasfrick)) ([0a46cdf](https://github.com/niklasfrick/spark-dashboard/commit/0a46cdfe9b34b8174a7de25b58c0443e7942c63b))

## [0.22.1](https://github.com/niklasfrick/spark-dashboard/compare/spark-dashboard-v0.22.0...spark-dashboard-v0.22.1) (2026-12-28)


### Bug Fixes

* **frontend:** show the engine card's details beside the model name at any height ([@niklasfrick](https://github.com/niklasfrick)) ([c0100bc](https://github.com/niklasfrick/spark-dashboard/commit/c0100bc26a89d247825689fc0df3209c1a585225))

## [0.22.0](https://github.com/niklasfrick/spark-dashboard/compare/spark-dashboard-v0.21.1...spark-dashboard-v0.22.0) (2026-12-28)


### Features

* **engines:** find every model's official name and its maker on Hugging Face ([@niklasfrick](https://github.com/niklasfrick)) ([a1566b1](https://github.com/niklasfrick/spark-dashboard/commit/a1566b103014ec3b327b367f5e1b6704dc72d536))
* **frontend:** add a Day and a Night theme and serve the font from the app ([@niklasfrick](https://github.com/niklasfrick)) ([32f51b6](https://github.com/niklasfrick/spark-dashboard/commit/32f51b634839541444d27df17d94000e4ccece89))
* **frontend:** add the four Catppuccin flavors as color presets ([@niklasfrick](https://github.com/niklasfrick)) ([83da1b5](https://github.com/niklasfrick/spark-dashboard/commit/83da1b5dfd0cf9181ded71bb336d6fd7921993d3))
* **frontend:** choose a panel's chart type and series ([@niklasfrick](https://github.com/niklasfrick)) ([3c0bbfe](https://github.com/niklasfrick/spark-dashboard/commit/3c0bbfe06901d166ec0d03e9b5583951f8b2d113))
* **frontend:** draw every engine panel from its description, without Recharts ([@niklasfrick](https://github.com/niklasfrick)) ([70d6aab](https://github.com/niklasfrick/spark-dashboard/commit/70d6aab4f6afbd01ecf103e1ded8648552fd43c5))
* **frontend:** draw every series in its color ([@niklasfrick](https://github.com/niklasfrick)) ([4823df5](https://github.com/niklasfrick/spark-dashboard/commit/4823df532059d304bd0a64f3f0ebefbecddf79bf))
* **frontend:** draw series over time in one plot and current values in five forms ([@niklasfrick](https://github.com/niklasfrick)) ([5c1240b](https://github.com/niklasfrick/spark-dashboard/commit/5c1240b2b2b7c2b1da9cad04635ee6beec4c8d1c))
* **frontend:** give the page and every panel one header, and lists one table ([@niklasfrick](https://github.com/niklasfrick)) ([8082d51](https://github.com/niklasfrick/spark-dashboard/commit/8082d51a3ee93154f832040ddd916160d464e6db))
* **frontend:** keep a panel's layout still and its words whole at any value ([@niklasfrick](https://github.com/niklasfrick)) ([be6de95](https://github.com/niklasfrick/spark-dashboard/commit/be6de9545dd767d88dc37900840a89a9877aea4d))
* **frontend:** keep the graph of the throughput panels on a 13-inch screen ([@niklasfrick](https://github.com/niklasfrick)) ([1284940](https://github.com/niklasfrick/spark-dashboard/commit/1284940953a775642f48208a055a1fb3a65a4148))
* **frontend:** list the page's values outside their limits in the header ([@niklasfrick](https://github.com/niklasfrick)) ([60a30a5](https://github.com/niklasfrick/spark-dashboard/commit/60a30a5bb64e0a6c00bd3deef7c930c49451d2a3))
* **frontend:** make the plain color preset Classic the default ([@niklasfrick](https://github.com/niklasfrick)) ([c70f4fb](https://github.com/niklasfrick/spark-dashboard/commit/c70f4fb529196722630771df2cea015d903905e9))
* **frontend:** move every mark of a chart smoothly ([@niklasfrick](https://github.com/niklasfrick)) ([3c1b98f](https://github.com/niklasfrick/spark-dashboard/commit/3c1b98f6554740bb25cf5e23db718f81741ec70d))
* **frontend:** pick the dashboard's colors from presets or your own ([@niklasfrick](https://github.com/niklasfrick)) ([144adc0](https://github.com/niklasfrick/spark-dashboard/commit/144adc0293d7c357de46e88b2fbf4491b777afd2))
* **frontend:** put the header in a burger menu on phones ([@949x-gilfoyle](https://github.com/949x-gilfoyle)) ([52eb8c5](https://github.com/niklasfrick/spark-dashboard/commit/52eb8c5ba57d94153a759cd577da005695520a65))
* **frontend:** set all text in Nunito Sans ([@niklasfrick](https://github.com/niklasfrick)) ([011302e](https://github.com/niklasfrick/spark-dashboard/commit/011302ed94b541ea4fde3da7cc5a86bff064ddd5))
* **frontend:** show the model's official name, id and logo on the engine card ([@niklasfrick](https://github.com/niklasfrick)) ([20bb377](https://github.com/niklasfrick/spark-dashboard/commit/20bb377b80ce468d07ec66ebe65258726c3123f0))
* **frontend:** show the status as a dot beside the clock ([@niklasfrick](https://github.com/niklasfrick)) ([8ecba43](https://github.com/niklasfrick/spark-dashboard/commit/8ecba436e0c7dd81ccc02d23bbcdf8b8b1da7c31))
* **frontend:** store a chart type and a series choice per panel ([@niklasfrick](https://github.com/niklasfrick)) ([812aae0](https://github.com/niklasfrick/spark-dashboard/commit/812aae046447738f7680ae6d1de48c2fcf8013f3))
* **frontend:** tell when a value has been outside its limits, and since when ([@niklasfrick](https://github.com/niklasfrick)) ([9107ff1](https://github.com/niklasfrick/spark-dashboard/commit/9107ff173ac71f2d424606f9507e4c557d8a53ec))


### Bug Fixes

* **frontend:** keep popovers whole on a phone screen and above its keyboard ([@949x-gilfoyle](https://github.com/949x-gilfoyle)) ([6e7f0d2](https://github.com/niklasfrick/spark-dashboard/commit/6e7f0d24985b39d9e3df07fb2755d794a976477f))
* **frontend:** open the rotation choices from the whole button on touch ([@949x-gilfoyle](https://github.com/949x-gilfoyle)) ([aa04afc](https://github.com/niklasfrick/spark-dashboard/commit/aa04afcd2bd532dd0d71fb1ad8ad8f9e84428948))
* **frontend:** stop iOS zooming into fields when they take focus ([@949x-gilfoyle](https://github.com/949x-gilfoyle)) ([2c60ed8](https://github.com/niklasfrick/spark-dashboard/commit/2c60ed8a39034a483620cdfb7d933fb8beef2e33))

## [0.21.1](https://github.com/niklasfrick/spark-dashboard/compare/spark-dashboard-v0.21.0...spark-dashboard-v0.21.1) (2026-12-25)


### Bug Fixes

* **engines:** average SGLang decode throughput from gen_throughput, not counter spikes (Clément) ([2d52644](https://github.com/niklasfrick/spark-dashboard/commit/2d5264429fb86a4128df57bb85e8c92df09e79c8))
* **engines:** count every Basalt request and average its decode rate over decode time ([@949x-gilfoyle](https://github.com/949x-gilfoyle)) ([45c77ed](https://github.com/niklasfrick/spark-dashboard/commit/45c77ed0b030fe548c5b2bbceea7e0e6f11cda75)), refs [#202](https://github.com/niklasfrick/spark-dashboard/issues/202)
* **engines:** keep the last metrics through one failed poll and log why ([@949x-gilfoyle](https://github.com/949x-gilfoyle)) ([3da7c45](https://github.com/niklasfrick/spark-dashboard/commit/3da7c458a64b799ccf6c78f8e20519013b1c4e5e)), refs [#203](https://github.com/niklasfrick/spark-dashboard/issues/203)
* **engines:** report live SGLang decode throughput from gen_throughput (Clément) ([31f89a1](https://github.com/niklasfrick/spark-dashboard/commit/31f89a12e2ce2b82e7dd95f050fa993c3f7490a2))
* **engines:** show the new model when an engine is relaunched on its endpoint ([@949x-gilfoyle](https://github.com/949x-gilfoyle)) ([4b0a934](https://github.com/niklasfrick/spark-dashboard/commit/4b0a934c0a1f5aa3fe09fa7498d841aceff55663))
* **engines:** take SGLang's average and prompt rates as requests finish ([@949x-gilfoyle](https://github.com/949x-gilfoyle)) ([976cfac](https://github.com/niklasfrick/spark-dashboard/commit/976cfac4a9f14b8b64aa525364a8bfade0264d18)), refs [#201](https://github.com/niklasfrick/spark-dashboard/issues/201)

## [0.21.0](https://github.com/niklasfrick/spark-dashboard/compare/spark-dashboard-v0.20.0...spark-dashboard-v0.21.0) (2026-12-18)


### Features

* **engines:** detect and poll DGPP ([@whpthomas](https://github.com/whpthomas)) ([b4b556b](https://github.com/niklasfrick/spark-dashboard/commit/b4b556b93b00c432bb532153a6127be1b849818c))
* **engines:** stamp each engine poll round with when it began ([@niklasfrick](https://github.com/niklasfrick)) ([88f91a7](https://github.com/niklasfrick/spark-dashboard/commit/88f91a76c66f63eb1d64ac5fcbe2222c3856b064))
* **frontend:** chart each engine poll round once ([@niklasfrick](https://github.com/niklasfrick)) ([11b1540](https://github.com/niklasfrick/spark-dashboard/commit/11b15406c027f5967250274a8280902f91553995))
* **frontend:** end the time axis as close behind the newest sample as deliveries allow ([@niklasfrick](https://github.com/niklasfrick)) ([4ea27db](https://github.com/niklasfrick/spark-dashboard/commit/4ea27dbc383d20f17c2ed12a87e98ca94b7da287))
* **frontend:** flush every metrics snapshot on receipt ([@niklasfrick](https://github.com/niklasfrick)) ([775dc65](https://github.com/niklasfrick/spark-dashboard/commit/775dc65cfd6785370f6ab8323317a56bc9161bf2))
* **frontend:** grow each chart's time axis with its history, up to the panel window ([@niklasfrick](https://github.com/niklasfrick)) ([f3ae93a](https://github.com/niklasfrick/spark-dashboard/commit/f3ae93a8d906b33668318544b1a871c20f428b7f))
* **frontend:** hold fifteen minutes at 500 ms and time the clock on the real cadence ([@niklasfrick](https://github.com/niklasfrick)) ([934e77f](https://github.com/niklasfrick/spark-dashboard/commit/934e77f5a53d7a7697cd5caa1a58a848e78a6626))
* **frontend:** name DGPP engines and give them an icon ([@whpthomas](https://github.com/whpthomas)) ([c5c7cbc](https://github.com/niklasfrick/spark-dashboard/commit/c5c7cbcb4484837f8fa4b44ed6a286b5971988bb))
* **frontend:** open the charts on the backend's history ([@niklasfrick](https://github.com/niklasfrick)) ([a2e53e3](https://github.com/niklasfrick/spark-dashboard/commit/a2e53e3e76818fa15331e1f8ba50dd572a09e829))
* **frontend:** plot every raw sample on a time axis per panel window ([@niklasfrick](https://github.com/niklasfrick)) ([4bbbf63](https://github.com/niklasfrick/spark-dashboard/commit/4bbbf632e6ff83e91ab7000f1d35affb048bdbbe))
* **frontend:** scroll the line charts live and keep every drawn sample fixed ([@niklasfrick](https://github.com/niklasfrick)) ([b993d2b](https://github.com/niklasfrick/spark-dashboard/commit/b993d2be5e5798ec72f014b5a970853601bef695))
* **frontend:** scroll the time-series charts continuously between samples ([@niklasfrick](https://github.com/niklasfrick)) ([8891369](https://github.com/niklasfrick/spark-dashboard/commit/8891369c64c247f26d312ffc72e00a6753ca46cf))
* **server:** keep fifteen minutes of snapshots and send them to a client first ([@niklasfrick](https://github.com/niklasfrick)) ([73a8ffc](https://github.com/niklasfrick/spark-dashboard/commit/73a8ffc28de95494efc874af04f334953054e10f))
* **server:** sample every 500 ms and poll the engines at the same interval ([@niklasfrick](https://github.com/niklasfrick)) ([0f3463b](https://github.com/niklasfrick/spark-dashboard/commit/0f3463b88b41b512d12cca24ec60e0f6195c5298))
* **server:** sample every 500 ms and send 15 minutes of history on connect ([@niklasfrick](https://github.com/niklasfrick)) ([d304d49](https://github.com/niklasfrick/spark-dashboard/commit/d304d49918754ca5844127febd5c85e484784e25))


### Bug Fixes

* **engines:** blank DGPP's live acceptance rate with drafting off ([@niklasfrick](https://github.com/niklasfrick)) ([44355e2](https://github.com/niklasfrick/spark-dashboard/commit/44355e20872e7759c3c30cadcfb1cac06271e7fc))
* **engines:** drop a tracked engine when another engine type takes over its endpoint ([@niklasfrick](https://github.com/niklasfrick)) ([a544bdd](https://github.com/niklasfrick/spark-dashboard/commit/a544bdd29c95c25215c357d62e8773f1c1271e9c))
* **engines:** drop a tracked engine when another engine type takes over its endpoint ([@niklasfrick](https://github.com/niklasfrick)) ([b528b3f](https://github.com/niklasfrick/spark-dashboard/commit/b528b3f0f50fb8f7aaf7776df5da898f9c52f8dc))
* **engines:** keep the vLLM probe off DGPP servers ([@niklasfrick](https://github.com/niklasfrick)) ([aa86c7a](https://github.com/niklasfrick/spark-dashboard/commit/aa86c7a119ca25543e1388fbad56b81546d6f5fa))
* **engines:** probe DGPP only on an IPv4 --bind-host ([@niklasfrick](https://github.com/niklasfrick)) ([fb45821](https://github.com/niklasfrick/spark-dashboard/commit/fb458219512d188c94201ab56115e5aa9922652f))
* **engines:** skip DGPP containers that serve no HTTP API ([@niklasfrick](https://github.com/niklasfrick)) ([1c2d641](https://github.com/niklasfrick/spark-dashboard/commit/1c2d641be944dfd379a5ddde42225f233c6f81e0))
* **engines:** stop reading DGPP's --config file ([@niklasfrick](https://github.com/niklasfrick)) ([27c0b06](https://github.com/niklasfrick/spark-dashboard/commit/27c0b065f9095098867d48fae18cb463d88fe70f))
* **frontend:** chart the engines overview total as it was summed on ingest ([@niklasfrick](https://github.com/niklasfrick)) ([7e98d90](https://github.com/niklasfrick/spark-dashboard/commit/7e98d907aa5e0cab22682e6e3804eca498240b9b))
* **frontend:** fill the span a hidden tab skipped from the backend history ([@niklasfrick](https://github.com/niklasfrick)) ([1a32dbb](https://github.com/niklasfrick/spark-dashboard/commit/1a32dbb63c9ccc759e399fa4302eca73db727967))
* **frontend:** keep the Memory chart from being squeezed by the gauge legend ([@niklasfrick](https://github.com/niklasfrick)) ([7deb99d](https://github.com/niklasfrick/spark-dashboard/commit/7deb99dab712be1bb26a72c83cee4c64108d6589)), refs [#213](https://github.com/niklasfrick/spark-dashboard/issues/213)
* **gpu:** fill the power gauge against the GPU's power limit ([#207](https://github.com/niklasfrick/spark-dashboard/issues/207)) ([@niklasfrick](https://github.com/niklasfrick)) ([d828533](https://github.com/niklasfrick/spark-dashboard/commit/d82853374cf4b65c9168721b1dd067d71fb69447))


### Performance Improvements

* **frontend:** draw the chart lines on time so a sample redraws every chart at once ([@niklasfrick](https://github.com/niklasfrick)) ([14b273f](https://github.com/niklasfrick/spark-dashboard/commit/14b273f7b406946c2162c9b58ff708a55592c1a2))

## [0.20.0](https://github.com/niklasfrick/spark-dashboard/compare/spark-dashboard-v0.19.0...spark-dashboard-v0.20.0) (2026-12-11)


### Features

* **engines:** detect and poll Basalt ([02ecc53](https://github.com/niklasfrick/spark-dashboard/commit/02ecc53b11cdf2aef779c80df299f4b7c20a405f))
* **engines:** detect and poll TensorRT-LLM ([09d4f2d](https://github.com/niklasfrick/spark-dashboard/commit/09d4f2d2c5918cbff7964d1b1f86355efb4aab73))
* **engines:** hold TensorRT-LLM's live decode rate between finishes ([67c9596](https://github.com/niklasfrick/spark-dashboard/commit/67c959630884015907f4631bc20f7dc71958fa08))
* **engines:** monitor TensorFold engines, detected and reported per type ([28581af](https://github.com/niklasfrick/spark-dashboard/commit/28581afff2a53d567f60b2de39643728324e9cf0))
* **engines:** show request slots and where a model's experts live ([5ef4b8c](https://github.com/niklasfrick/spark-dashboard/commit/5ef4b8cd370dafb49890af8fb3b6ec544462113f))
* **frontend:** add a page from a "+" beside the tabs ([220efeb](https://github.com/niklasfrick/spark-dashboard/commit/220efeb4ca2556929eb853b8113c250184f652b0))
* **frontend:** ask before deleting a page ([f099877](https://github.com/niklasfrick/spark-dashboard/commit/f0998773ca4a1a7286fe88eccfd1e51b98c9f8cf))
* **frontend:** ask before discarding unsaved layout changes ([9ccda10](https://github.com/niklasfrick/spark-dashboard/commit/9ccda10a4d992c92a556a4ebb99830c789f84720))
* **frontend:** configure a panel in a popover at the panel ([925d556](https://github.com/niklasfrick/spark-dashboard/commit/925d55640d191d844f39c00f62a3c387863362b7))
* **frontend:** edit panels on a narrow screen ([5873282](https://github.com/niklasfrick/spark-dashboard/commit/5873282be4fe4b71f5f5323914bffd42d588310f))
* **frontend:** give the panel frame's gear and X larger targets ([2b73123](https://github.com/niklasfrick/spark-dashboard/commit/2b731235d19858a5865f6b3aec60ac69ab2d9daf))
* **frontend:** group the panel palette by GPU, host and engine ([3a2cb76](https://github.com/niklasfrick/spark-dashboard/commit/3a2cb761cbc83e9e6749fc105ff3701531ab0331))
* **frontend:** move a page left or right ([90dd550](https://github.com/niklasfrick/spark-dashboard/commit/90dd550db7378c6a8251814942f45006c99508ad))
* **frontend:** name Basalt engines and give them an icon ([c326cce](https://github.com/niklasfrick/spark-dashboard/commit/c326cce3f92bfbf98d6a7d5c8010ac9dfee6bf25))
* **frontend:** name TensorFold engines and point at their own icon ([3df2f24](https://github.com/niklasfrick/spark-dashboard/commit/3df2f242ea0857eef5b69acefacbcdaaa873b5e3))
* **frontend:** name TensorRT-LLM engines and give them an icon ([18082f9](https://github.com/niklasfrick/spark-dashboard/commit/18082f932b21cd114cdc5d73cec488b8dcebafb0))
* **frontend:** offer the Standard layout first when adding a page ([abba5ec](https://github.com/niklasfrick/spark-dashboard/commit/abba5ec14e37a6e9436baa0a3710e942bb81236e))
* **frontend:** open the dashboard on the page last viewed ([64e0798](https://github.com/niklasfrick/spark-dashboard/commit/64e07984ba89e1e467d3ab2eacf3b7e06d194209))
* **frontend:** rename and delete a page from its page config ([aca0f76](https://github.com/niklasfrick/spark-dashboard/commit/aca0f76a3cea508a15ef4c51269aa8f81c88db6b))
* **frontend:** say what to do on a page with no panels ([789c074](https://github.com/niklasfrick/spark-dashboard/commit/789c07443fa4dd84cf7f2dddd1e106fd4b5c095b))
* **frontend:** undo a panel removal in edit mode ([70f7e22](https://github.com/niklasfrick/spark-dashboard/commit/70f7e225653b491acfb7636079ff9accc57f0e01))


### Bug Fixes

* **engines:** treat every loopback name as the same engine endpoint ([1fa5c88](https://github.com/niklasfrick/spark-dashboard/commit/1fa5c8842049ff38c85f038fda6d41187d355a2f))
* **frontend:** leave nothing behind where a panel was removed ([8a5609d](https://github.com/niklasfrick/spark-dashboard/commit/8a5609d006983976b4452a98f79d67392f44b00c))
* **frontend:** let a removal clear a stale no-room warning and say what size is needed ([8b8ebc2](https://github.com/niklasfrick/spark-dashboard/commit/8b8ebc23440b165fbca9f688231725a76b18608b))
* **frontend:** number an automatic page name past ids already taken ([98127d4](https://github.com/niklasfrick/spark-dashboard/commit/98127d4edbcf5646aa151d3918efa2af31737405))
* **frontend:** show keyboard focus and keep the bars on screen ([1fa581b](https://github.com/niklasfrick/spark-dashboard/commit/1fa581bb4c988b48a8dd79bc97b79c882a711f5f))


### Dependencies & Chores

* **frontend:** drop an incidental package-lock change from npm install ([973dd90](https://github.com/niklasfrick/spark-dashboard/commit/973dd9005fc32a1ea4585cee163e28bf374adf6f))

## [0.19.0](https://github.com/niklasfrick/spark-dashboard/compare/spark-dashboard-v0.18.0...spark-dashboard-v0.19.0) (2026-12-06)


### Features

* **engines:** detect and report Hibana servers ([ab9ab18](https://github.com/niklasfrick/spark-dashboard/commit/ab9ab18e6bac792d40fcafe635caafe1ce540eec))
* **frontend:** ask the server to reset one model's retention ([3512a32](https://github.com/niklasfrick/spark-dashboard/commit/3512a324ff1799528999b82647c36eba4d8804c9))
* **frontend:** format when a model's retention began ([7cf3812](https://github.com/niklasfrick/spark-dashboard/commit/7cf381234cf7260ebc7136b59392f1e665a9dfb5))
* **frontend:** name Hibana engines and show their TTFT p50 and p95 ([2876875](https://github.com/niklasfrick/spark-dashboard/commit/28768757b067db1815a7d12e9f89734b21b17b17))
* **frontend:** read retained_since off each engine snapshot ([4a23caf](https://github.com/niklasfrick/spark-dashboard/commit/4a23cafd18ec66d0465a1f9a6330b1e0c3692fe3))
* **frontend:** show and reset a model's retention on the Requests panel ([4b91e22](https://github.com/niklasfrick/spark-dashboard/commit/4b91e22c8828f94d470e70b226e3a92d61c8bf1e))
* **metrics:** let an engine report TTFT p50 and p95 without a p99 ([c4d8148](https://github.com/niklasfrick/spark-dashboard/commit/c4d814815defd01e31ebfcb3821fcbeb7512ef3d))
* **metrics:** retain each model's cumulative figures across engine restarts ([2f2942e](https://github.com/niklasfrick/spark-dashboard/commit/2f2942e1f1544fb9ff808bfdcdb2844d2c4f44dd))
* **metrics:** store per-model retention in the state directory ([1f26fc0](https://github.com/niklasfrick/spark-dashboard/commit/1f26fc0d7d6a08d797e82dae6c078cb0006996ce))
* **server:** reset one model's retention over DELETE /api/retention ([4dc1cd6](https://github.com/niklasfrick/spark-dashboard/commit/4dc1cd6d99d3debd7e5d6301d290125bf267778b))

## [0.18.0](https://github.com/niklasfrick/spark-dashboard/compare/spark-dashboard-v0.17.1...spark-dashboard-v0.18.0) (2026-12-06)


### Features

* add a --demo mode with simulated engines and system metrics ([6035247](https://github.com/niklasfrick/spark-dashboard/commit/6035247e95f9bc99dfc45ea50eb33e2a59172e4f))
* **engines:** detect infernix-serve processes and containers ([d504230](https://github.com/niklasfrick/spark-dashboard/commit/d50423037a6c84dd953eb3daabb68f0a7f3433a0))
* **engines:** report an infernix server and what its counters say ([cc140ec](https://github.com/niklasfrick/spark-dashboard/commit/cc140ecdd8974ba39e5abd506d397ad800bfedaa))
* **engines:** report each model's Hugging Face org and avatar ([09ed29e](https://github.com/niklasfrick/spark-dashboard/commit/09ed29e6d73389d0c935a3f61aad5279284afaa1))
* **engines:** report infernix per-request decode speed from its decode counters ([a23dd80](https://github.com/niklasfrick/spark-dashboard/commit/a23dd80026aa8f7f8ea77f27c04cd76bd3de9491))
* **frontend:** mark models with their Hugging Face org avatar ([090c315](https://github.com/niklasfrick/spark-dashboard/commit/090c315e00794abb68caa9d19ebe152c69e27796))
* **frontend:** name infernix engines ([7c97c0f](https://github.com/niklasfrick/spark-dashboard/commit/7c97c0f22a32a5cb8d1e149040fda1a4bf96154d))


### Bug Fixes

* **docker:** pass the engine settings through to the container ([beb0c45](https://github.com/niklasfrick/spark-dashboard/commit/beb0c4529ccc450334611001d5c6c9aefa5de9c0))
* **engines:** don't take a keyed infernix server for llama-server ([fcf41b8](https://github.com/niklasfrick/spark-dashboard/commit/fcf41b85850adc8353dcb5c7a11301577939d092))
* **engines:** log a Docker engine that fails verification at info ([b66ece5](https://github.com/niklasfrick/spark-dashboard/commit/b66ece5eb13a881a6a6d10bebb15382c212698f6))
* **engines:** open a fresh connection for every detection probe ([3e37a66](https://github.com/niklasfrick/spark-dashboard/commit/3e37a66ede3b1219682e8a43bcd3948ad420d18a))
* **engines:** probe Docker engines on their container IP when no port is published ([e507860](https://github.com/niklasfrick/spark-dashboard/commit/e50786025b679e60554f3c5fcf474df221ba7dcd))
* **frontend:** keep a legible row height in the collapsed column ([33bb239](https://github.com/niklasfrick/spark-dashboard/commit/33bb23955bbe57f8d3d70f2ac20d8b58ed8900c8))
* **frontend:** paint the browser chrome dark on iOS ([d32360a](https://github.com/niklasfrick/spark-dashboard/commit/d32360a7ed4f76e5cd7bc2a9f1a86c55b981dfd7))


### Dependencies & Chores

* **release:** include commit authors in release notes ([efd1331](https://github.com/niklasfrick/spark-dashboard/commit/efd13318e73d6574c539878032dd3925a735cc7a))

## [0.17.1](https://github.com/niklasfrick/spark-dashboard/compare/spark-dashboard-v0.17.0...spark-dashboard-v0.17.1) (2026-11-23)


### Bug Fixes

* **engines:** do not detect the dashboard itself as an engine ([8d56277](https://github.com/niklasfrick/spark-dashboard/commit/8d56277f35e9172ebdf9f91de247ad3bce4022b7))
* **engines:** keep manually configured engines after they stop ([113b26d](https://github.com/niklasfrick/spark-dashboard/commit/113b26deca49a3f3462d58cd74cc176f18621651))
* **engines:** notice a restart when the first scrape was idle ([e09cbec](https://github.com/niklasfrick/spark-dashboard/commit/e09cbec076eb366d622cfce74249f1aee75a6c41))
* **engines:** probe detection candidates concurrently ([cc3b8c9](https://github.com/niklasfrick/spark-dashboard/commit/cc3b8c90f2c7c042a5793630877a29379e0f5209))
* **engines:** stop one slow endpoint from freezing every engine ([88913a4](https://github.com/niklasfrick/spark-dashboard/commit/88913a4299971ba86255b93b1dfd9cd6b59408eb))
* exit when a collector task dies and reject a zero poll interval ([629af49](https://github.com/niklasfrick/spark-dashboard/commit/629af49bbc242c54a93741d02495b2f03da14805))
* **frontend:** keep GPU events from being dropped or crowded out ([d322f24](https://github.com/niklasfrick/spark-dashboard/commit/d322f2485faa8c59945b2b4666189033a8358400))
* **frontend:** reconnect when the metrics socket goes silent ([26ed304](https://github.com/niklasfrick/spark-dashboard/commit/26ed304b00a9a1691e5521a66ba13151ed8b6ac2))
* **frontend:** sample charts across the whole time window ([d59da18](https://github.com/niklasfrick/spark-dashboard/commit/d59da18687cad2a932061a54ba57f6e34d0d7d9c))
* **frontend:** say when a GPU reports no utilization, temperature or power ([38e656b](https://github.com/niklasfrick/spark-dashboard/commit/38e656b8a8c31bedd10bc12498f6be48ff5c8ae2))
* **frontend:** show metrics for a serving engine whose model name is unreadable ([b5ff766](https://github.com/niklasfrick/spark-dashboard/commit/b5ff766a9c87fd60a841b8781d4d4ff16f3118d8))
* **installer:** create PREFIX/bin for --no-service installs ([1f9a649](https://github.com/niklasfrick/spark-dashboard/commit/1f9a649affc5bb52ee4e66bde07f63a43886c611))
* **metrics:** divide network bytes by the real sample interval ([4d6cd08](https://github.com/niklasfrick/spark-dashboard/commit/4d6cd0821a3f9e5acbb3e9842599b5a22b36ae2f))
* **server:** refuse cross-origin API and WebSocket access ([16bfbf3](https://github.com/niklasfrick/spark-dashboard/commit/16bfbf361fc97d4624671f17616c9fa6a75b694b))
* **service:** start on hosts without a docker, render or video group ([87bc80d](https://github.com/niklasfrick/spark-dashboard/commit/87bc80d816c4944477d53f7248a37faf083aa9d8))
* **service:** start the binary from the chosen --prefix ([ed24ee2](https://github.com/niklasfrick/spark-dashboard/commit/ed24ee278807451b68e2c49f0c6e9825b7651257))


### Dependencies & Chores

* **deps:** remove unused tower-http ([6acc52f](https://github.com/niklasfrick/spark-dashboard/commit/6acc52f772a7e7f4d80c0213fbdcf7750d3479b3))

## [0.17.0](https://github.com/niklasfrick/spark-dashboard/compare/spark-dashboard-v0.16.0...spark-dashboard-v0.17.0) (2026-11-23)


### Features

* **engines:** count llama.cpp's token totals from its first-scrape baseline ([c676c87](https://github.com/niklasfrick/spark-dashboard/commit/c676c8758967b9fd3e0bc2dc48f876b5eab5ea0f)), closes [#151](https://github.com/niklasfrick/spark-dashboard/issues/151)
* **engines:** detect llama-server processes and containers without configuration ([623a15c](https://github.com/niklasfrick/spark-dashboard/commit/623a15ceabb297091cb98141c7bd98495d997b9e)), closes [#131](https://github.com/niklasfrick/spark-dashboard/issues/131)
* **engines:** report a llama.cpp server and what its counters say ([6451a59](https://github.com/niklasfrick/spark-dashboard/commit/6451a59600f412dcf04f2d564126b49ff41fc9e3)), closes [#131](https://github.com/niklasfrick/spark-dashboard/issues/131)
* **engines:** say when a metrics endpoint refuses the dashboard's API key ([c3f5dda](https://github.com/niklasfrick/spark-dashboard/commit/c3f5ddae735505743fd82b5dd39d3a2b9a55f600)), closes [#131](https://github.com/niklasfrick/spark-dashboard/issues/131)
* **frontend:** name llama.cpp engines and the --metrics flag that turns their metrics on ([5efcbe8](https://github.com/niklasfrick/spark-dashboard/commit/5efcbe8ea5a9cbe7845fb780b9a0fb5263a388a1)), closes [#131](https://github.com/niklasfrick/spark-dashboard/issues/131)
* **frontend:** weight the combined inter-token latency by generated tokens ([c24584a](https://github.com/niklasfrick/spark-dashboard/commit/c24584a8a3da7bc026906c3485141926544632ff)), closes [#151](https://github.com/niklasfrick/spark-dashboard/issues/151)


### Bug Fixes

* **frontend:** size engine tiles to the panel, not the viewport ([010db01](https://github.com/niklasfrick/spark-dashboard/commit/010db01abd01bb8ce63d7d97611a90b2d1a335b5))

## [0.16.0](https://github.com/niklasfrick/spark-dashboard/compare/spark-dashboard-v0.15.0...spark-dashboard-v0.16.0) (2026-10-16)


### Features

* **engines:** declare metric groups at the tile grain ([6fd615c](https://github.com/niklasfrick/spark-dashboard/commit/6fd615ce028d9162a440b257c1f335b0bc498671))
* **engines:** detect Ollama servers and containers without configuration ([f057946](https://github.com/niklasfrick/spark-dashboard/commit/f057946d6c3caba25fbc5e5ca2dca5da6be834d5)), closes [#132](https://github.com/niklasfrick/spark-dashboard/issues/132)
* **engines:** monitor SGLang engines, detected and reported per type ([e1997cb](https://github.com/niklasfrick/spark-dashboard/commit/e1997cbbe478df4dfba0869d229606313b755f67))
* **engines:** report an Ollama server and the models it has loaded ([aec8fb7](https://github.com/niklasfrick/spark-dashboard/commit/aec8fb7b191f8d8f7341b9694bc38af28dea9c96)), closes [#132](https://github.com/niklasfrick/spark-dashboard/issues/132)
* **frontend:** list an Ollama engine's loaded models in the Engine panel ([6d45c87](https://github.com/niklasfrick/spark-dashboard/commit/6d45c87c0629960a2628b09b066ca40dd4bf8689)), closes [#132](https://github.com/niklasfrick/spark-dashboard/issues/132)
* **frontend:** name an Ollama engine by the models it has loaded ([cbf451d](https://github.com/niklasfrick/spark-dashboard/commit/cbf451d4300ec3c60c427149bb71e1bcccf308fb)), closes [#132](https://github.com/niklasfrick/spark-dashboard/issues/132)


### Bug Fixes

* **engines:** build engine detection on macOS ([a580916](https://github.com/niklasfrick/spark-dashboard/commit/a580916225d1aedafa0604f99bb7dc2d79094e4a)), closes [#129](https://github.com/niklasfrick/spark-dashboard/issues/129)
* **engines:** combine every label series a metric is split across ([29d0d70](https://github.com/niklasfrick/spark-dashboard/commit/29d0d70e7b634fc46437d0dc30a091e4d6e61f9d)), closes [#129](https://github.com/niklasfrick/spark-dashboard/issues/129)
* **engines:** detect each process and container as one engine ([f9daa37](https://github.com/niklasfrick/spark-dashboard/commit/f9daa377c0bc2077aa1f07849a5298c3972f226e)), closes [#129](https://github.com/niklasfrick/spark-dashboard/issues/129)
* **engines:** detect SGLang releases that predate /ready ([d1d4075](https://github.com/niklasfrick/spark-dashboard/commit/d1d4075040c1247ad92d084ed52b598b02994a81))
* **engines:** end SGLang warmup on its own request counter ([e9c1aa1](https://github.com/niklasfrick/spark-dashboard/commit/e9c1aa1fed26cb135d0ba28d14ba91bb4fd272b7)), closes [#129](https://github.com/niklasfrick/spark-dashboard/issues/129)
* **engines:** identify SGLang by its cheap routes, with the API key ([add7b6b](https://github.com/niklasfrick/spark-dashboard/commit/add7b6bd430fdf75251a4a6dfe68f3874b0d6793)), closes [#129](https://github.com/niklasfrick/spark-dashboard/issues/129)
* **engines:** read command lines in the process scan ([d0b64e2](https://github.com/niklasfrick/spark-dashboard/commit/d0b64e2ede0254ee152eb5a578dcb011dc63a627))
* **engines:** read SGLang scrapes through the shared parser ([bc726a1](https://github.com/niklasfrick/spark-dashboard/commit/bc726a1cbd8872c1a77b721b1d1e54bc3df7136c)), closes [#129](https://github.com/niklasfrick/spark-dashboard/issues/129)
* **engines:** report SGLang's acceptance length without the bonus token ([d48e21d](https://github.com/niklasfrick/spark-dashboard/commit/d48e21ddcfb679c9de29a8a5c5d6f6233da35319)), closes [#129](https://github.com/niklasfrick/spark-dashboard/issues/129)
* **engines:** say SGLang metrics are off only when the route is missing ([7670758](https://github.com/niklasfrick/spark-dashboard/commit/7670758439f7164cdeab619942e9689f709bc9f3)), closes [#129](https://github.com/niklasfrick/spark-dashboard/issues/129)
* **engines:** SGLang declares no TPOT, batch size or preemption groups ([56c558e](https://github.com/niklasfrick/spark-dashboard/commit/56c558ebd3497e14a85aae8bea85926d8f9a04d5))
* **engines:** tell an idle SGLang drafter from a server without one ([3ff09a3](https://github.com/niklasfrick/spark-dashboard/commit/3ff09a3e7d262dd75e3bab2df034b1d69c46ce3e)), closes [#129](https://github.com/niklasfrick/spark-dashboard/issues/129)
* **frontend:** combine SGLang's acceptance figures into all models ([2eb63c4](https://github.com/niklasfrick/spark-dashboard/commit/2eb63c4a7116ec6ea15433adac0bb8cd17cb8127)), closes [#129](https://github.com/niklasfrick/spark-dashboard/issues/129)

## [0.15.0](https://github.com/niklasfrick/spark-dashboard/compare/spark-dashboard-v0.14.0...spark-dashboard-v0.15.0) (2026-10-15)


### Features

* **frontend:** add a GPU PCIe panel ([1ea2780](https://github.com/niklasfrick/spark-dashboard/commit/1ea2780c8f95286c84711b946b36dc5b86eb83b9)), closes [#98](https://github.com/niklasfrick/spark-dashboard/issues/98)
* **frontend:** combine only the engines that report a metric group ([23e9cd9](https://github.com/niklasfrick/spark-dashboard/commit/23e9cd9e6544ab8c53df1bf91228ccb5631a6d93)), closes [#130](https://github.com/niklasfrick/spark-dashboard/issues/130)
* **frontend:** file each engine metric under its metric group ([6ce64a1](https://github.com/niklasfrick/spark-dashboard/commit/6ce64a12a1a492ad574752a6dce191446fa90c19)), closes [#130](https://github.com/niklasfrick/spark-dashboard/issues/130)
* **frontend:** open an unconfigured page on an engine that reports metrics ([0bf40aa](https://github.com/niklasfrick/spark-dashboard/commit/0bf40aa219233b57e730dda3114152a949dd8099))
* **frontend:** rotate a page's engine for wall displays ([875a5aa](https://github.com/niklasfrick/spark-dashboard/commit/875a5aa443ad44b869bb924dc76750060bb77b7f))
* **frontend:** say how many engines all-models figures cover ([6ba4631](https://github.com/niklasfrick/spark-dashboard/commit/6ba4631e4d23b6e3eb8fd87479bb83a073908859)), closes [#130](https://github.com/niklasfrick/spark-dashboard/issues/130)
* **frontend:** say when an engine does not report a panel's metrics ([8b283ba](https://github.com/niklasfrick/spark-dashboard/commit/8b283bafe977437ba0a12e9ce7c8380b94d77c3d)), closes [#128](https://github.com/niklasfrick/spark-dashboard/issues/128)
* **frontend:** start a new page from the Legacy layout ([bb41e33](https://github.com/niklasfrick/spark-dashboard/commit/bb41e33a0819c89011768de6e95a833c3d038a9a))
* **frontend:** word all-models coverage and unreported groups ([7e2e24c](https://github.com/niklasfrick/spark-dashboard/commit/7e2e24cbf661c81e2192145d271a8384937a1dcb)), closes [#130](https://github.com/niklasfrick/spark-dashboard/issues/130)
* **metrics:** engines declare the metric groups they report ([091838b](https://github.com/niklasfrick/spark-dashboard/commit/091838b9947b9942b53f1205aab06e7b2e871212)), closes [#128](https://github.com/niklasfrick/spark-dashboard/issues/128)
* **metrics:** report per-GPU PCIe throughput ([e5887dd](https://github.com/niklasfrick/spark-dashboard/commit/e5887dd9769e8664931dc68a016014a8c9a19719)), closes [#98](https://github.com/niklasfrick/spark-dashboard/issues/98)


### Bug Fixes

* **frontend:** keep the engine's identity on one line in a wide, short panel ([91d2f7d](https://github.com/niklasfrick/spark-dashboard/commit/91d2f7dcc8d6f68816a4560ee550b24c1312daf4))
* **frontend:** keep the SLO settings dialog on its cog while the grid moves it ([130579e](https://github.com/niklasfrick/spark-dashboard/commit/130579e7b5c90d2f651fb0a11531706e8e056aca))
* **frontend:** keep the SLO settings dialog on screen and outside the panel's clip ([9db55bf](https://github.com/niklasfrick/spark-dashboard/commit/9db55bf078d2e9dad6e0c146c1a0483bd57022f9)), closes [#123](https://github.com/niklasfrick/spark-dashboard/issues/123)
* **frontend:** let a page take its measured row height without animating ([556b4ec](https://github.com/niklasfrick/spark-dashboard/commit/556b4ec0fad79ac9b3228db553296fd483f37da1))
* **frontend:** stack a page opened at phone width in reading order ([d628f4d](https://github.com/niklasfrick/spark-dashboard/commit/d628f4d87a59947fd1ec6fb3c98efd9d1c8ec1ca)), closes [#139](https://github.com/niklasfrick/spark-dashboard/issues/139)
* **metrics:** read disk I/O rates from /proc/diskstats ([53849d5](https://github.com/niklasfrick/spark-dashboard/commit/53849d55fe968166a44e3bf3c5cc2687e9d371b8)), closes [#118](https://github.com/niklasfrick/spark-dashboard/issues/118)


### Dependencies & Chores

* **deps:** update async-trait to 0.1.92 ([fad0b96](https://github.com/niklasfrick/spark-dashboard/commit/fad0b96cfc48e7a1a6083c2c4f9405b2ca07deac))

## [0.14.0](https://github.com/niklasfrick/spark-dashboard/compare/spark-dashboard-v0.13.0...spark-dashboard-v0.14.0) (2026-09-04)


### ⚠ BREAKING CHANGES

* **frontend:** the fixed dashboard is retired, and three things it carried have no replacement in this release. The All Engines aggregate — running-engine count, summed throughput, weighted-mean latencies — has a panel type reserved (`engines-overview`) and no implementation yet. The auto-rotating engine tab carousel is gone with the tabs themselves; panels are pinned or follow the page selection instead. The log console is no longer a fixed drawer at the bottom of the page — logs are a panel an operator places, and the default preset places none.

### Features

* **deploy:** grant the state directory in the systemd unit ([9931ce8](https://github.com/niklasfrick/spark-dashboard/commit/9931ce865c54bcff24296cad25c688cc0ccff173))
* **docker:** persist the dashboard configuration in a named volume ([0b625c7](https://github.com/niklasfrick/spark-dashboard/commit/0b625c7ddb4c050b3c1588fd05cab01f1efa0129))
* **frontend:** a live-motion context that holds the dashboard still ([85fd9aa](https://github.com/niklasfrick/spark-dashboard/commit/85fd9aa05132f40489832a46490aab4a9d2becb6))
* **frontend:** a palette that places a panel in the first free slot ([265cf71](https://github.com/niklasfrick/spark-dashboard/commit/265cf710f5044829eaedd4f9a55c746943965b23))
* **frontend:** an engine panel that says what is being served ([524fd15](https://github.com/niklasfrick/spark-dashboard/commit/524fd1584c132fe8893794f8bc5047b81021e0f4))
* **frontend:** configuration load/save client and failure banners ([ed36d9c](https://github.com/niklasfrick/spark-dashboard/commit/ed36d9c571ae8824c7043796217bcfaa939aeeb4)), closes [#77](https://github.com/niklasfrick/spark-dashboard/issues/77)
* **frontend:** dashboard document schema, migrations and default preset ([0f4ae34](https://github.com/niklasfrick/spark-dashboard/commit/0f4ae34be5fc9e9f325b544fa9be0065c0108127)), closes [#76](https://github.com/niklasfrick/spark-dashboard/issues/76)
* **frontend:** dashboard grid geometry and panel type vocabulary ([328941a](https://github.com/niklasfrick/spark-dashboard/commit/328941a037c894a9e2c7851f42b420a98b1b4999)), closes [#76](https://github.com/niklasfrick/spark-dashboard/issues/76)
* **frontend:** edit-session rules for layout changes and refused drops ([6e3073b](https://github.com/niklasfrick/spark-dashboard/commit/6e3073b6f82fbc71ba992ef9fc8c7308828a004e))
* **frontend:** engine goodput, cache and speculative-decoding panels ([e9aae51](https://github.com/niklasfrick/spark-dashboard/commit/e9aae51f6674f32b5f861a46c620fd4c56333934)), closes [#81](https://github.com/niklasfrick/spark-dashboard/issues/81)
* **frontend:** engine throughput, latency and request panels ([555a3e9](https://github.com/niklasfrick/spark-dashboard/commit/555a3e9488363a0a0ae87459acc6d175fb5ec884)), closes [#81](https://github.com/niklasfrick/spark-dashboard/issues/81)
* **frontend:** explicit edit mode with save and discard ([c8fb6fd](https://github.com/niklasfrick/spark-dashboard/commit/c8fb6fdad769945fffa7d6856a3f6dad57a9112e))
* **frontend:** grid page shell rendering stored pages at their own URLs ([3ca685d](https://github.com/niklasfrick/spark-dashboard/commit/3ca685d014f9e214cd4b1db4c2959a998ce422f4))
* **frontend:** hardware metrics as individually placeable panels ([d67d106](https://github.com/niklasfrick/spark-dashboard/commit/d67d106175c791b270612150679d22cce5120042))
* **frontend:** history-based page routes with stable ids and slugs ([aa15972](https://github.com/niklasfrick/spark-dashboard/commit/aa159727087032d7d70c4658e966f2f31cc7b509))
* **frontend:** keep the provider mark where the grid names an engine ([d0ac733](https://github.com/niklasfrick/spark-dashboard/commit/d0ac73328715e28bfe91f76198419d396d04ffcc))
* **frontend:** latest-snapshot access and GPU series keys on the metrics store ([919744c](https://github.com/niklasfrick/spark-dashboard/commit/919744cdd9439dbcb905877571788bb6094fc770))
* **frontend:** lead the preset with what the machine is serving ([70f43dc](https://github.com/niklasfrick/spark-dashboard/commit/70f43dc702d3540b5429438719bd3bce768d24ce))
* **frontend:** let each page choose its model — one, or all combined ([0f430d0](https://github.com/niklasfrick/spark-dashboard/commit/0f430d00b1ee1e984c869700fe4082b38a65db89))
* **frontend:** logs as a placeable panel bound to an engine ([9c74096](https://github.com/niklasfrick/spark-dashboard/commit/9c74096904401384657ae7f34f5e29f08ef7e853))
* **frontend:** metrics history store with per-series subscriptions and windowed reads ([cca90ee](https://github.com/niklasfrick/spark-dashboard/commit/cca90ee073a9a00651d0aba324c60e47061d1e15))
* **frontend:** name the hardware each panel is reading ([fa8aa76](https://github.com/niklasfrick/spark-dashboard/commit/fa8aa7650a86adbca813a76bea96ca0f8e3af9e1))
* **frontend:** page-level GPU and engine selection for follow bindings ([1f6d1fc](https://github.com/niklasfrick/spark-dashboard/commit/1f6d1fcf035ba21ee02556c83a2dd813b3c0314e)), closes [#81](https://github.com/niklasfrick/spark-dashboard/issues/81)
* **frontend:** pages as header tabs, with their own URLs and resets ([f29d957](https://github.com/niklasfrick/spark-dashboard/commit/f29d9574fe89257e4372b22bd9bcb0fdd6585364))
* **frontend:** panel registry with tracer panels and slot-keeping placeholders ([1781bf5](https://github.com/niklasfrick/spark-dashboard/commit/1781bf524435b807f24dca1adff9cf9805385a4f))
* **frontend:** panel-list edits an operator makes by hand ([2394684](https://github.com/niklasfrick/spark-dashboard/commit/2394684fea296228dd782b6abff41af99dbb3357))
* **frontend:** per-panel settings for title, window, source and removal ([0237e79](https://github.com/niklasfrick/spark-dashboard/commit/0237e79890f7fdd6590cbc9aba99ca89b46f1c4b))
* **frontend:** recognize BAAI and Baidu provider icons ([f3b3439](https://github.com/niklasfrick/spark-dashboard/commit/f3b34395e6e5ee73d12b9c3c0f66276e1d373401))
* **frontend:** remove a panel with one click on its frame in edit mode ([09e16e2](https://github.com/niklasfrick/spark-dashboard/commit/09e16e2cce4a517bc995e5d61456c11c9b616795))
* **frontend:** removing the stored configuration on the operator's word ([7edc886](https://github.com/niklasfrick/spark-dashboard/commit/7edc8862b269a3ffc6b9fed6bb6d069bf7fd2749))
* **frontend:** render the five panel types the palette offered ([a26dd3b](https://github.com/niklasfrick/spark-dashboard/commit/a26dd3b284b67ccba4e5d317717fd730c50e622e))
* **frontend:** resolve panel bindings without silent substitution ([5195e2e](https://github.com/niklasfrick/spark-dashboard/commit/5195e2e06b750bdaf164ee5af8f761d8e1208d31)), closes [#76](https://github.com/niklasfrick/spark-dashboard/issues/76)
* **frontend:** serve the grid dashboard at the root URL ([ec2632e](https://github.com/niklasfrick/spark-dashboard/commit/ec2632edff3034092c2d048799bd9b2fca1a3185))
* **frontend:** subscribe the dashboard through the metrics store ([f80787c](https://github.com/niklasfrick/spark-dashboard/commit/f80787c7301cc643304ccf73d855d9745d9d4813))
* **frontend:** the All Engines overview, as a panel ([d57b30b](https://github.com/niklasfrick/spark-dashboard/commit/d57b30b21b42ff6d61e2f2a7c9341f9e04d89a42))
* **frontend:** the dashboard a fresh install opens on ([011cad6](https://github.com/niklasfrick/spark-dashboard/commit/011cad6a34dbf82c419fd933ae927e50d974b442))
* **frontend:** the page-list edits an operator makes by hand ([70855ea](https://github.com/niklasfrick/spark-dashboard/commit/70855ea6633c1de51aba8332ecec0cee8381c8e5))
* **frontend:** the targets a panel can be pinned to ([056f52c](https://github.com/niklasfrick/spark-dashboard/commit/056f52c8cfe55ea92442fc0a0262e27b7e35f8d2))
* **frontend:** which page tabs fit the header, and which go in a menu ([932aae5](https://github.com/niklasfrick/spark-dashboard/commit/932aae54bb399d15334d4d4cae7ce6e569537d46))
* **server:** store the dashboard configuration in a state directory ([8546a57](https://github.com/niklasfrick/spark-dashboard/commit/8546a5791b250990f1927fbe099e3dfab5b01264)), closes [#72](https://github.com/niklasfrick/spark-dashboard/issues/72)


### Bug Fixes

* **engines:** find a containerized vLLM that publishes no ports ([3601f6a](https://github.com/niklasfrick/spark-dashboard/commit/3601f6a0891e75ec495ffdb1ab5204fda1909dc0))
* **engines:** recover the real model name from a local-directory vLLM launch ([fcfd88f](https://github.com/niklasfrick/spark-dashboard/commit/fcfd88f79aba53b63ff12702df7a2083eb49c439))
* **engines:** report why /v1/models model metadata is missing ([470103a](https://github.com/niklasfrick/spark-dashboard/commit/470103a266671d2694c21bd09c8182977096b2b3))
* **frontend:** don't clip the bottom off the page tab you are on ([94ffd57](https://github.com/niklasfrick/spark-dashboard/commit/94ffd5776a5d3b73942353d538c33f66832dbd35))
* **frontend:** don't reconnect a log socket whose endpoint changed hands ([26d7ff8](https://github.com/niklasfrick/spark-dashboard/commit/26d7ff89237bfa2c7d0cf08a4d4c7b9d6763cafd))
* **frontend:** judge a refused gesture by the pointer, not by the panel ([9e4c492](https://github.com/niklasfrick/spark-dashboard/commit/9e4c4923470dbd0d04273deacff4b087495cbbdf))
* **frontend:** keep page navigation usable on a narrow header ([022d3e8](https://github.com/niklasfrick/spark-dashboard/commit/022d3e87200d4797d7cb7d79883512a295039000))
* **frontend:** stop a chart deriving its height from its own width ([aafae73](https://github.com/niklasfrick/spark-dashboard/commit/aafae73e27ed21fef9ab6f0baa1f9110b115a05b))
* **frontend:** stop the page compacting when edit mode ends ([97da66c](https://github.com/niklasfrick/spark-dashboard/commit/97da66cf0c32468d3df1e286c9c32c79d5def6a8))
* **frontend:** warn when reading the model name needs a provider API key ([07f062b](https://github.com/niklasfrick/spark-dashboard/commit/07f062b84c2ea674b43862630a51d2e76bc85cb8))


### Dependencies & Chores

* **deps:** drop the packages the deleted chrome was the last user of ([61eb8e8](https://github.com/niklasfrick/spark-dashboard/commit/61eb8e8c18d0f68f8f314a0eb4e08f2c0334d556))
* **frontend:** adopt gridstack 13.2.0, pinned exactly ([5df800d](https://github.com/niklasfrick/spark-dashboard/commit/5df800db19264b2c308e8419ff089dbb859244ac))

## [0.13.0](https://github.com/niklasfrick/spark-dashboard/compare/spark-dashboard-v0.12.0...spark-dashboard-v0.13.0) (2026-07-27)


### Features

* **config:** support explicit engine env vars ([05de286](https://github.com/niklasfrick/spark-dashboard/commit/05de28679c285d2b1266a706f528b44e1f950cb3))
* **dashboard:** sync GPU selection with active engine ([34387d2](https://github.com/niklasfrick/spark-dashboard/commit/34387d250a2bfabd03add9ae56213ab5c2437776))
* **docker:** pass the log-viewer flag through the compose deployment ([01ca470](https://github.com/niklasfrick/spark-dashboard/commit/01ca47044090f94e37f536728c5d3435ae564078))
* **frontend:** add collapsible log viewer with WebSocket streaming ([63bba8a](https://github.com/niklasfrick/spark-dashboard/commit/63bba8a716b176ba65668154af35dc1d295ffc67))
* **frontend:** sync log viewer with the selected engine tab ([1632394](https://github.com/niklasfrick/spark-dashboard/commit/1632394d74cbfece0abd140b6b249a6c2fd9cd4a))
* **logs:** container log streaming via bollard Docker API ([c4b2ada](https://github.com/niklasfrick/spark-dashboard/commit/c4b2ada523c0f162ed69503f9272037b112600ee))
* **logs:** engine-selected per-container log streams ([6f4cef1](https://github.com/niklasfrick/spark-dashboard/commit/6f4cef1c41781ad1ea0a7af78313b04dde4ad3e2))


### Bug Fixes

* **deps:** refresh Cargo.lock to latest compatible crate versions ([e2daca5](https://github.com/niklasfrick/spark-dashboard/commit/e2daca5b86cb591a32c0a3c390644dd72ed9a4f0))
* **frontend:** stop the auto-scroll indicator flickering on new log lines ([aeb52a7](https://github.com/niklasfrick/spark-dashboard/commit/aeb52a775488d6a6322429dffcac5d51eb0f2108))
* **logs:** address maintainer feedback on log streaming ([400b7f9](https://github.com/niklasfrick/spark-dashboard/commit/400b7f9b894f7a7426e1e355bb79d0e8931dba07))


### Dependencies & Chores

* **deps:** align @types/node with the Node 24 LTS toolchain ([9dca215](https://github.com/niklasfrick/spark-dashboard/commit/9dca21573fad9674f0e0ea349fe42564a66b3579))
* **deps:** bump Docker builder image to rust:1.97-slim ([bb97a34](https://github.com/niklasfrick/spark-dashboard/commit/bb97a3494c410ea7864925b9f8f41f514ba91c3c))
* **deps:** refresh npm lockfile to latest in-range versions ([2e1bf67](https://github.com/niklasfrick/spark-dashboard/commit/2e1bf67646e690ccfba814a9f5ede627e1ddfc51))

## [0.12.0](https://github.com/niklasfrick/spark-dashboard/compare/spark-dashboard-v0.11.0...spark-dashboard-v0.12.0) (2026-07-21)


### Features

* **engines:** associate detected engines with the GPUs they run on ([e406a50](https://github.com/niklasfrick/spark-dashboard/commit/e406a505f52a606a1b6a0138d8e49cc81e660fc0))
* **frontend:** show per-engine GPU badge on multi-GPU hosts ([180e414](https://github.com/niklasfrick/spark-dashboard/commit/180e414f39550b5b1ace70918e0f749add6a7dd6)), closes [#45](https://github.com/niklasfrick/spark-dashboard/issues/45)
* **gpu:** add --simulate-gpus flag appending fictive GPUs to snapshots ([f6e29c5](https://github.com/niklasfrick/spark-dashboard/commit/f6e29c5b49ebb9178f3b03031aba4e95a0b02b32))
* **gpu:** make main Dashboard hardware panels switch between GPUs ([a34c31a](https://github.com/niklasfrick/spark-dashboard/commit/a34c31ab718bdd88d1cc4d955e71cecc00024670)), closes [#44](https://github.com/niklasfrick/spark-dashboard/issues/44)
* **gpu:** monitor all NVIDIA GPUs while preserving backward compatibility ([8d6033c](https://github.com/niklasfrick/spark-dashboard/commit/8d6033c3f94b6c00e50922aa1dbd423642441942))


### Bug Fixes

* **engines:** clear stale engine PIDs and test the detection merge ([6970153](https://github.com/niklasfrick/spark-dashboard/commit/69701531a5217ba2ba2fe1c7cd4d2d2c5baf0e37))
* **gpu:** keep Dashboard hook order stable across the first snapshot ([2afad09](https://github.com/niklasfrick/spark-dashboard/commit/2afad09e8b3be91c7c4a31bc942f8e59f0c45c11))


### Dependencies & Chores

* **dev:** forward SPARK_DASHBOARD_SIMULATE_GPUS in the bare-metal dev loop ([cd3290c](https://github.com/niklasfrick/spark-dashboard/commit/cd3290cbc0159c8917bb5eccf39b7da27b41233f))

## [0.11.0](https://github.com/niklasfrick/spark-dashboard/compare/spark-dashboard-v0.10.0...spark-dashboard-v0.11.0) (2026-06-18)


### Features

* **docker:** harden runtime image with distroless base and self-probe healthcheck ([1ccc1db](https://github.com/niklasfrick/spark-dashboard/commit/1ccc1dbce75147a2667ecfc40549250d5d122fff))
* **engines:** parse vLLM speculative-decoding metrics ([ac512e9](https://github.com/niklasfrick/spark-dashboard/commit/ac512e9bca984b846834c43dc59949f07b513ae7))
* **frontend:** adapt hardware cards to vertical space ([68ee1ff](https://github.com/niklasfrick/spark-dashboard/commit/68ee1fffa58cafb9ad1dcb5c0d58b9e46dee1451))
* **frontend:** surface speculative-decoding metrics in cache card ([feb936a](https://github.com/niklasfrick/spark-dashboard/commit/feb936a1c78a71c6024b8570e0dcef2171194293))


### Bug Fixes

* **frontend:** scale GPU power gauge by observed peak when no cap ([e2d525e](https://github.com/niklasfrick/spark-dashboard/commit/e2d525eddc7a6becd55bccab5d9179986c6b4bcc))
* **metrics:** resolve GPU power limit via NVML fallback chain ([e68d7cb](https://github.com/niklasfrick/spark-dashboard/commit/e68d7cb2725d1f69f4a6648fe8738943ad24e776))


### Dependencies & Chores

* **ci:** bump github actions to latest stable ([49b68bd](https://github.com/niklasfrick/spark-dashboard/commit/49b68bd3d21d8b4ce77a50b4aaaa1b483993592a))
* **deps:** bump frontend deps to latest stable ([124ce79](https://github.com/niklasfrick/spark-dashboard/commit/124ce7983b67da628517592ebcc4bed02e03ce38))
* **deps:** bump rust crates to latest stable ([32d4e42](https://github.com/niklasfrick/spark-dashboard/commit/32d4e420327cbea34d979c4000d59d61f068f15e))

## [0.10.0](https://github.com/niklasfrick/spark-dashboard/compare/spark-dashboard-v0.9.0...spark-dashboard-v0.10.0) (2026-06-17)


### Features

* **dev:** add docker-dev.sh container test harness ([b6bbdca](https://github.com/niklasfrick/spark-dashboard/commit/b6bbdca008028de66bde77ecc6faed43c9cd0644))
* **docker:** add hardened multi-stage image and compose deployment ([6d0d700](https://github.com/niklasfrick/spark-dashboard/commit/6d0d700f72c4a5530062a2f0bc25873b6b814d7c))
* **server:** add /healthz liveness endpoint ([d7bc7f7](https://github.com/niklasfrick/spark-dashboard/commit/d7bc7f7f95c8cf1f72e0c9ed12510707597bc187))


### Bug Fixes

* **vllm:** quiet expected HuggingFace enrichment misses ([e1c079d](https://github.com/niklasfrick/spark-dashboard/commit/e1c079db220fd6b37dedc4af50612c3046067d27))


### Dependencies & Chores

* **deps:** bump docker base images to latest stable ([357cd0f](https://github.com/niklasfrick/spark-dashboard/commit/357cd0fb90604c930f59194f1fb76f3040784792))
* surface dependency & chore commits in release notes ([d650799](https://github.com/niklasfrick/spark-dashboard/commit/d650799c3b106f7c5937deffd14dd8b59bbd7139))

## [0.9.0](https://github.com/niklasfrick/spark-dashboard/compare/spark-dashboard-v0.8.0...spark-dashboard-v0.9.0) (2026-05-19)


### Features

* add cumulative token totals to engine throughput cards ([dd80c8e](https://github.com/niklasfrick/spark-dashboard/commit/dd80c8efe7664bb4755631393c447ae269064e2a))
* add Time Per Output Token (TPOT) to engine latency card ([20bc677](https://github.com/niklasfrick/spark-dashboard/commit/20bc6772ce70320b330dd28656c4f87a11cb21e5))
* bracket chart units in titles and clean up hover tooltips ([d92a975](https://github.com/niklasfrick/spark-dashboard/commit/d92a975f8537a3aed448410c4c1c0a7ed8ea89f6))
* cache resolved model info and support per-endpoint engine API keys ([18fa2f8](https://github.com/niklasfrick/spark-dashboard/commit/18fa2f8ff53c6d9d60577e9a375e28b23d78397b))
* hide tooltip header on prefill and decode throughput charts too ([952d5ee](https://github.com/niklasfrick/spark-dashboard/commit/952d5ee85f680045217aefaf49bf9bd8baa57e65))
* move tok/s into engine throughput titles and fix hover header ([bc2292f](https://github.com/niklasfrick/spark-dashboard/commit/bc2292f4eb6315534dbe48078fd6342ed0dd9c33))
* plot prefix cache hit rate alongside KV cache over time ([4a105ca](https://github.com/niklasfrick/spark-dashboard/commit/4a105cae7dc1aaabdd2a090f5cf8bc53f51476af))
* select physical/Wi-Fi network interface instead of loopback ([d7cdfbf](https://github.com/niklasfrick/spark-dashboard/commit/d7cdfbfc38b6cd10d49f976e1ecd4cc711abd0bb))
* surface cumulative prefix cache queries on engine cache card ([0860324](https://github.com/niklasfrick/spark-dashboard/commit/08603248ddb94308d8ea4a24a83ace4cb6ab5051))

## [0.8.0](https://github.com/niklasfrick/spark-dashboard/compare/spark-dashboard-v0.7.0...spark-dashboard-v0.8.0) (2026-05-01)


### Features

* slo goodput customization ([#23](https://github.com/niklasfrick/spark-dashboard/issues/23)) ([1576e43](https://github.com/niklasfrick/spark-dashboard/commit/1576e43f83460d3dfefc7145086a22b289dd8ac9))

## [0.7.0](https://github.com/niklasfrick/spark-dashboard/compare/spark-dashboard-v0.6.0...spark-dashboard-v0.7.0) (2026-04-28)


### Features

* improvind dashboard and fixing data visibility ([#20](https://github.com/niklasfrick/spark-dashboard/issues/20)) ([c7851bd](https://github.com/niklasfrick/spark-dashboard/commit/c7851bd496f4d8c12b2cda163705e583b44fce6a))

## [0.6.0](https://github.com/niklasfrick/spark-dashboard/compare/spark-dashboard-v0.5.0...spark-dashboard-v0.6.0) (2026-04-28)


### Features

* model detail tags ([#18](https://github.com/niklasfrick/spark-dashboard/issues/18)) ([c0633bc](https://github.com/niklasfrick/spark-dashboard/commit/c0633bc9fe8d98499713084899b781773d38d99b))

## [0.5.0](https://github.com/niklasfrick/spark-dashboard/compare/spark-dashboard-v0.4.0...spark-dashboard-v0.5.0) (2026-04-25)


### Features

* **vllm:** expand vLLM observability with latency percentiles, SLO goodput, and dashboard polish ([082bd17](https://github.com/niklasfrick/spark-dashboard/commit/082bd17adcaf4da6dc577ce1cefcd91b90464cae))


### Bug Fixes

* compute vLLM prefix cache hit rate from counters ([#14](https://github.com/niklasfrick/spark-dashboard/issues/14)) ([1797e8a](https://github.com/niklasfrick/spark-dashboard/commit/1797e8a1b8f8208176771c727cd3d2a98dac4e10))

## [0.4.0](https://github.com/niklasfrick/spark-dashboard/compare/spark-dashboard-v0.3.0...spark-dashboard-v0.4.0) (2026-04-23)


### Features

* multi-engine dashboard with auto-rotation and live vLLM metrics ([#12](https://github.com/niklasfrick/spark-dashboard/issues/12)) ([53b2af8](https://github.com/niklasfrick/spark-dashboard/commit/53b2af81b0a21f2779bfac26e5a6bc2546d8490e))

## [0.3.0](https://github.com/niklasfrick/spark-dashboard/compare/spark-dashboard-v0.2.0...spark-dashboard-v0.3.0) (2026-04-22)


### Features

* make dashboard hardware- and host-agnostic ([3b77d5a](https://github.com/niklasfrick/spark-dashboard/commit/3b77d5a4ee95bdfd316f56a256a34ee06e339bda))
* make dashboard hardware- and host-agnostic ([9f0e3a6](https://github.com/niklasfrick/spark-dashboard/commit/9f0e3a6d2b321f42736a1ac03551da9b87072da2))
* surface engine deployment mode (Docker vs Direct) in tabs ([6e9de44](https://github.com/niklasfrick/spark-dashboard/commit/6e9de441bc13b0d451bbb47808373e3d8926b6d0))

## [0.2.0](https://github.com/niklasfrick/spark-dashboard/compare/spark-dashboard-v0.1.0...spark-dashboard-v0.2.0) (2026-04-20)


### Features

* package and distribute via cargo install + systemd service ([b2a87d8](https://github.com/niklasfrick/spark-dashboard/commit/b2a87d8d42f29bd105c456bed581e657d6edafa0))


### Bug Fixes

* **dev:** prevent local tilde expansion of SPARK_DIR ([e1e8350](https://github.com/niklasfrick/spark-dashboard/commit/e1e8350d499c5b6c12470dee536d5d1c3be0b10b))
* **install:** refuse sudo invocation; let binary self-escalate ([942c796](https://github.com/niklasfrick/spark-dashboard/commit/942c7961b48fc01771ec5a34af659c4e8a2ddd5e))
* **install:** refuse sudo invocation; let binary self-escalate ([e778623](https://github.com/niklasfrick/spark-dashboard/commit/e77862341ddd62581e643643977c6cc9aa473bbe))
* **test:** align MemoryCard test selectors with current StackedBar markup ([e499da9](https://github.com/niklasfrick/spark-dashboard/commit/e499da9c94047fa0d848b8649fe9ee0bc9aafe63))
