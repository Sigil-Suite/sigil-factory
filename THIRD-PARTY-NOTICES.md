# Third-party notices

Sigil Factory is licensed under the Apache License 2.0 (see [LICENSE](LICENSE)). An installed
factory also runs with the packages below, each under its own licence. The install scripts
download them from the npm registry; the full text of each licence is in the package's own
folder under `node_modules` once installed. On Debian and Ubuntu its agents also run the
[system tools](#system-tools) the install script adds from the release's own packages.

This file is written by `npm run notices` from `package-lock.json` and the list of system
tools in `scripts/third-party-notices.mjs`. Do not edit it by hand. Packages used only to
build and test the factory are not listed.

## Packages that are not under a common permissive licence

| Package | Version | Licence |
|---|---|---|
| @anthropic-ai/claude-agent-sdk | 0.3.330 | SEE LICENSE IN README.md |
| @anthropic-ai/claude-agent-sdk-darwin-arm64 | 0.3.330 | SEE LICENSE IN LICENSE.md |
| @anthropic-ai/claude-agent-sdk-darwin-x64 | 0.3.330 | SEE LICENSE IN LICENSE.md |
| @anthropic-ai/claude-agent-sdk-linux-arm64 | 0.3.330 | SEE LICENSE IN LICENSE.md |
| @anthropic-ai/claude-agent-sdk-linux-arm64-musl | 0.3.330 | SEE LICENSE IN LICENSE.md |
| @anthropic-ai/claude-agent-sdk-linux-x64 | 0.3.330 | SEE LICENSE IN LICENSE.md |
| @anthropic-ai/claude-agent-sdk-linux-x64-musl | 0.3.330 | SEE LICENSE IN LICENSE.md |
| @anthropic-ai/claude-agent-sdk-win32-arm64 | 0.3.330 | SEE LICENSE IN LICENSE.md |
| @anthropic-ai/claude-agent-sdk-win32-x64 | 0.3.330 | SEE LICENSE IN LICENSE.md |
| poppler-utils (system tool) | the release's | GPL-2.0: installed as a separate system tool, run as a command, not linked |
| libasound2, libatk1.0-0, libatk-bridge2.0-0, libatspi2.0-0, libglib2.0-0, libpango-1.0-0 (system tool) | the release's | LGPL-2.1: a system library loaded by a browser a repo's checks run, not by the factory |
| libcairo2 (system tool) | the release's | (LGPL-2.1 OR MPL-1.1): a system library loaded by a browser a repo's checks run, not by the factory |
| libnss3, libnspr4 (system tool) | the release's | MPL-2.0: a system library loaded by a browser a repo's checks run, not by the factory |
| libdbus-1-3 (system tool) | the release's | (AFL-2.1 OR GPL-2.0): a system library loaded by a browser a repo's checks run, not by the factory |

The Claude Agent SDK (`@anthropic-ai/claude-agent-sdk` and its per-platform packages) is not
open source. Anthropic provides it under its own terms, which govern its use; this
project's licence gives no rights to it. Anyone who runs the factory needs their own
agreement with Anthropic and their own credential.

## Packages offered under a choice of licences

| Package | Version | Offered under | Used under |
|---|---|---|---|
| node-forge | 1.4.4 | (BSD-3-Clause OR GPL-2.0) | BSD-3-Clause |

Each is used under the licence named here, which the project has chosen from those the
package offers (`ELECTED` in `scripts/third-party-notices.mjs`).

## System tools

`deploy/install.sh` installs these on Debian and Ubuntu with apt, at the version the release
has, and adds them on an upgrade too. The agents run them as commands; none is linked into the
factory or carried in its install package, and the other install scripts do not install them.
The licence of each is in `/usr/share/doc/<package>/copyright` once installed.

| Package | Gives | Licence |
|---|---|---|
| poppler-utils | pdftotext and pdfinfo, which read a PDF reference file | GPL-2.0: installed as a separate system tool, run as a command, not linked |
| qpdf | qpdf, which mends, splits and decrypts a PDF | Apache-2.0 |
| python3-pypdf | pypdf, which reads a PDF from python3 where pdftotext gives no text | BSD-3-Clause |
| libasound2, libatk1.0-0, libatk-bridge2.0-0, libatspi2.0-0, libglib2.0-0, libpango-1.0-0 | shared libraries a headless browser of a repo's checks loads (the "t64" names of the first five where the release renamed them) | LGPL-2.1: a system library loaded by a browser a repo's checks run, not by the factory |
| libcairo2 | shared libraries a headless browser of a repo's checks loads | (LGPL-2.1 OR MPL-1.1): a system library loaded by a browser a repo's checks run, not by the factory |
| libnss3, libnspr4 | shared libraries a headless browser of a repo's checks loads | MPL-2.0: a system library loaded by a browser a repo's checks run, not by the factory |
| libdbus-1-3 | shared libraries a headless browser of a repo's checks loads | (AFL-2.1 OR GPL-2.0): a system library loaded by a browser a repo's checks run, not by the factory |
| libcups2 | a shared library a headless browser of a repo's checks loads (libcups2t64 where the release renamed it) | Apache-2.0 |
| libdrm2, libgbm1, libx11-6, libxcb1, libxcomposite1, libxdamage1, libxext6, libxfixes3, libxkbcommon0, libxrandr2 | shared libraries a headless browser of a repo's checks loads | MIT |

## By licence

| Licence | Packages |
|---|---|
| MIT | 149 |
| ISC | 11 |
| SEE LICENSE IN LICENSE.md | 8 |
| BSD-3-Clause | 7 |
| Apache-2.0 | 5 |
| BSD-2-Clause | 1 |
| SEE LICENSE IN README.md | 1 |
| Unlicense | 1 |

## Every package

| Package | Version | Licence |
|---|---|---|
| @anthropic-ai/claude-agent-sdk | 0.3.330 | SEE LICENSE IN README.md |
| @anthropic-ai/claude-agent-sdk-darwin-arm64 | 0.3.330 | SEE LICENSE IN LICENSE.md |
| @anthropic-ai/claude-agent-sdk-darwin-x64 | 0.3.330 | SEE LICENSE IN LICENSE.md |
| @anthropic-ai/claude-agent-sdk-linux-arm64 | 0.3.330 | SEE LICENSE IN LICENSE.md |
| @anthropic-ai/claude-agent-sdk-linux-arm64-musl | 0.3.330 | SEE LICENSE IN LICENSE.md |
| @anthropic-ai/claude-agent-sdk-linux-x64 | 0.3.330 | SEE LICENSE IN LICENSE.md |
| @anthropic-ai/claude-agent-sdk-linux-x64-musl | 0.3.330 | SEE LICENSE IN LICENSE.md |
| @anthropic-ai/claude-agent-sdk-win32-arm64 | 0.3.330 | SEE LICENSE IN LICENSE.md |
| @anthropic-ai/claude-agent-sdk-win32-x64 | 0.3.330 | SEE LICENSE IN LICENSE.md |
| @anthropic-ai/sandbox-runtime | 0.0.83 | Apache-2.0 |
| @anthropic-ai/sdk | 1.12.0 | Apache-2.0 |
| @babel/runtime | 7.29.15 | MIT |
| @fastify/ajv-compiler | 4.0.8 | MIT |
| @fastify/deepmerge | 3.2.4 | MIT |
| @fastify/error | 4.3.0 | MIT |
| @fastify/fast-json-stringify-compiler | 5.2.0 | MIT |
| @fastify/forwarded | 3.1.2 | MIT |
| @fastify/merge-json-schemas | 0.2.2 | MIT |
| @fastify/proxy-addr | 5.1.3 | MIT |
| @hono/node-server | 2.1.11 | MIT |
| @libsql/client | 0.18.0 | MIT |
| @libsql/core | 0.18.0 | MIT |
| @libsql/darwin-arm64 | 0.5.29 | MIT |
| @libsql/darwin-x64 | 0.5.29 | MIT |
| @libsql/hrana-client | 0.10.0 | MIT |
| @libsql/isomorphic-ws | 0.1.5 | MIT |
| @libsql/linux-arm-gnueabihf | 0.5.29 | MIT |
| @libsql/linux-arm-musleabihf | 0.5.29 | MIT |
| @libsql/linux-arm64-gnu | 0.5.29 | MIT |
| @libsql/linux-arm64-musl | 0.5.29 | MIT |
| @libsql/linux-x64-gnu | 0.5.29 | MIT |
| @libsql/linux-x64-musl | 0.5.29 | MIT |
| @libsql/win32-x64-msvc | 0.5.29 | MIT |
| @modelcontextprotocol/sdk | 1.32.2 | MIT |
| @neon-rs/load | 0.0.4 | MIT |
| @opentelemetry/api | 1.10.0 | Apache-2.0 |
| @pinojs/redact | 0.4.0 | MIT |
| @pondwader/socks5-server | 1.0.10 | MIT |
| @stablelib/base64 | 1.0.1 | MIT |
| @types/node | 26.6.6 | MIT |
| @types/ws | 8.18.2 | MIT |
| abstract-logging | 2.0.1 | MIT |
| accepts | 2.0.0 | MIT |
| ajv | 8.20.0 | MIT |
| ajv-formats | 3.0.1 | MIT |
| atomic-sleep | 1.0.0 | MIT |
| avvio | 9.3.1 | MIT |
| body-parser | 2.4.0 | MIT |
| bytes | 3.1.2 | MIT |
| call-bind-apply-helpers | 1.0.2 | MIT |
| call-bound | 1.0.4 | MIT |
| commander | 12.1.0 | MIT |
| content-disposition | 2.0.1 | MIT |
| content-type | 1.0.5 | MIT |
| content-type | 2.1.0 | MIT |
| cookie | 0.7.2 | MIT |
| cookie | 2.0.2 | MIT |
| cookie-signature | 1.2.2 | MIT |
| cors | 2.8.6 | MIT |
| cross-spawn | 7.0.6 | MIT |
| debug | 4.4.3 | MIT |
| depd | 2.0.0 | MIT |
| dequal | 2.0.3 | MIT |
| detect-libc | 2.0.2 | Apache-2.0 |
| drizzle-orm | 0.45.4 | Apache-2.0 |
| dunder-proto | 1.0.1 | MIT |
| ee-first | 1.1.1 | MIT |
| encodeurl | 2.0.3 | MIT |
| es-define-property | 1.0.1 | MIT |
| es-errors | 1.3.0 | MIT |
| es-object-atoms | 1.1.2 | MIT |
| escape-html | 1.0.3 | MIT |
| etag | 1.8.1 | MIT |
| eventsource | 3.0.7 | MIT |
| eventsource-parser | 3.1.1 | MIT |
| express | 5.3.0 | MIT |
| express-rate-limit | 8.7.5 | MIT |
| fast-decode-uri-component | 1.0.1 | MIT |
| fast-deep-equal | 3.1.3 | MIT |
| fast-json-stringify | 7.3.10 | MIT |
| fast-querystring | 1.1.2 | MIT |
| fast-sha256 | 1.3.0 | Unlicense |
| fast-uri | 3.1.9 | BSD-3-Clause |
| fast-uri | 4.2.3 | BSD-3-Clause |
| fastify | 5.12.8 | MIT |
| fastq | 1.20.3 | ISC |
| finalhandler | 2.1.1 | MIT |
| find-my-way | 9.10.2 | MIT |
| forwarded | 0.2.0 | MIT |
| fresh | 2.0.0 | MIT |
| function-bind | 1.1.2 | MIT |
| get-intrinsic | 1.3.0 | MIT |
| get-proto | 1.0.1 | MIT |
| gopd | 1.2.0 | MIT |
| has-symbols | 1.1.0 | MIT |
| hasown | 2.0.4 | MIT |
| hono | 4.13.20 | MIT |
| http-errors | 2.0.1 | MIT |
| iconv-lite | 0.7.3 | MIT |
| inherits | 2.0.4 | ISC |
| ip-address | 10.7.6 | MIT |
| ipaddr.js | 1.9.1 | MIT |
| ipaddr.js | 2.5.0 | MIT |
| is-promise | 4.0.0 | MIT |
| isexe | 2.0.0 | ISC |
| jose | 6.2.18 | MIT |
| js-base64 | 3.9.7 | BSD-3-Clause |
| json-schema-ref-resolver | 3.0.1 | MIT |
| json-schema-to-ts | 3.1.1 | MIT |
| json-schema-traverse | 1.0.0 | MIT |
| json-schema-typed | 8.0.2 | BSD-2-Clause |
| libsql | 0.5.29 | MIT |
| light-my-request | 6.8.1 | BSD-3-Clause |
| math-intrinsics | 1.1.0 | MIT |
| media-typer | 1.1.1 | MIT |
| merge-descriptors | 2.0.0 | MIT |
| mime-db | 1.54.0 | MIT |
| mime-types | 3.0.2 | MIT |
| ms | 2.1.3 | MIT |
| negotiator | 1.1.0 | MIT |
| node-forge | 1.4.4 | BSD-3-Clause, elected from (BSD-3-Clause OR GPL-2.0) |
| object-assign | 4.1.1 | MIT |
| object-inspect | 1.14.0 | MIT |
| on-exit-leak-free | 2.1.2 | MIT |
| on-finished | 2.4.2 | MIT |
| once | 1.4.0 | ISC |
| parseurl | 1.3.3 | MIT |
| path-key | 3.1.1 | MIT |
| path-to-regexp | 8.4.2 | MIT |
| pino | 10.4.0 | MIT |
| pino-abstract-transport | 3.0.0 | MIT |
| pino-std-serializers | 7.1.0 | MIT |
| pkce-challenge | 5.0.2 | MIT |
| process-warning | 5.1.1 | MIT |
| promise-limit | 2.7.0 | ISC |
| proxy-addr | 2.0.8 | MIT |
| qrcode-generator | 2.0.4 | MIT |
| qs | 6.17.1 | BSD-3-Clause |
| quick-format-unescaped | 4.0.4 | MIT |
| range-parser | 1.3.0 | MIT |
| raw-body | 3.0.2 | MIT |
| react | 19.3.1 | MIT |
| react-dom | 19.3.1 | MIT |
| real-require | 1.0.0 | MIT |
| require-from-string | 2.0.2 | MIT |
| ret | 0.5.1 | MIT |
| reusify | 1.1.0 | MIT |
| rfdc | 1.4.1 | MIT |
| router | 2.3.0 | MIT |
| safe-regex2 | 5.1.2 | MIT |
| safe-stable-stringify | 2.5.0 | MIT |
| safer-buffer | 2.1.2 | MIT |
| scheduler | 0.28.0 | MIT |
| secure-json-parse | 4.1.1 | BSD-3-Clause |
| semver | 7.8.6 | ISC |
| send | 1.2.1 | MIT |
| serve-static | 2.2.1 | MIT |
| set-cookie-parser | 3.2.3 | MIT |
| setprototypeof | 1.2.0 | ISC |
| shebang-command | 2.0.0 | MIT |
| shebang-regex | 3.0.0 | MIT |
| side-channel | 1.1.1 | MIT |
| side-channel-list | 1.0.1 | MIT |
| side-channel-map | 1.0.1 | MIT |
| side-channel-weakmap | 1.0.2 | MIT |
| sonic-boom | 4.2.1 | MIT |
| split2 | 4.2.0 | ISC |
| standardwebhooks | 1.3.0 | MIT |
| statuses | 2.0.2 | MIT |
| thread-stream | 4.2.1 | MIT |
| toad-cache | 3.7.4 | MIT |
| toidentifier | 1.0.1 | MIT |
| ts-algebra | 2.0.0 | MIT |
| type-is | 2.1.0 | MIT |
| undici-types | 8.9.0 | MIT |
| unpipe | 1.0.0 | MIT |
| vary | 1.1.2 | MIT |
| which | 2.0.2 | ISC |
| wrappy | 1.0.2 | ISC |
| ws | 8.23.0 | MIT |
| zod | 3.25.76 | MIT |
| zod | 4.6.7 | MIT |
| zod-to-json-schema | 3.25.2 | ISC |
