# AI TaskFlow Backend

FastAPI service for application data, AI provider credentials and calls, account sessions, local editor integrations, and search.

## Windows startup

Use the repository-level `start-all.bat`. It creates `backend/.venv`, installs `requirements.txt`, creates `backend/.env` with a fresh Fernet key when missing, and starts the enabled services. Python 3.10+ is required. The environment file and `backend/data` are local and must not be committed or included in release source.

For manual development:

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -c "from cryptography.fernet import Fernet; print('TASKFLOW_ENCRYPTION_KEY=' + Fernet.generate_key().decode())" >> .env
.\.venv\Scripts\python.exe -m uvicorn main:app --reload --host 127.0.0.1 --port 8000
```

Open `http://127.0.0.1:8000/health` for the health check and `/docs` for the API schema. Preserve the Fernet key: changing or losing it makes previously stored API keys unreadable.

The speaking trainer and content-editing studio use the local Piper TTS engine. English and Arabic voice models are downloaded on demand into `backend/data/speaking-voices`; each model download is pinned and checksum-verified. Speech synthesis accepts either a text string or narration segments with bounded pauses, and returns a WAV with silence frames inserted between segments. Narration tone and cadence are drafted by the selected AI provider; Piper voices are fixed local voices, not voice cloning. The selected voice datasets have their own licensing terms—review the linked model cards before commercial use: [Arabic Kareem](https://huggingface.co/rhasspy/piper-voices/tree/main/ar/ar_JO/kareem/medium) and [British English Alan](https://huggingface.co/rhasspy/piper-voices/tree/main/en/en_GB/alan/medium). Piper is GPL-3.0; see [Piper's license](https://github.com/OHF-Voice/piper1-gpl/blob/main/COPYING).

Microphone transcription uses a local multilingual Whisper base model (CPU int8), downloaded on demand into `backend/data/speech-models` from a pinned [Systran model revision](https://huggingface.co/Systran/faster-whisper-base/tree/ebe41f70d5b6dfa9166e2c581c45c9c0cfc57b66). Its complete pinned download is approximately 148 MB. Audio recordings are sent only to this local backend for transcription and are deleted after processing.

Florence-2, Whisper, and Piper downloads expose their actual transferred bytes, total bytes, and remaining bytes through the local `/api/downloads/{download_id}` status endpoint; the interface polls this endpoint while each download is active.

W2M's Design Studio can download a pinned, quantized [Florence-2-base-ft ONNX model](https://huggingface.co/onnx-community/Florence-2-base-ft/tree/e88a44eaf3791a35eae0c5a47b3dbcd36e67eb6f) on demand. The selected graphs are capped at 500 MB and stored under `backend/data/w2m-models`; inference uses ONNX Runtime CPU with one serialized request, disabled CPU memory arenas, and at most two CPU threads. Images are limited to 4 MB and 2048×2048 pixels. After the download, inference and post-render image analysis are local and work offline. These settings target low memory use, but actual RAM depends on the device and is not hard-capped by the process. Florence-2 is a general vision model, not a guarantee of exact OCR or design quality; detected layout defects use measurable SVG bounds and text overlap, with at most two provider correction attempts.

Architectural plans are generated in the versioned W2M/3 PLAN format. The browser streams the source to a visible response panel, accepts legacy W2M/2 PLAN input, locally rebuilds text-only room tiling, walls, and circulation doors when possible, and asks the provider to replace only diagnosed source lines for remaining errors. A final parse and room-layout/circulation check must pass before the editor is updated; remaining invalid output is rejected without replacing the current plan.

The same line-scoped repair helper is used by the structured flowchart, table, SVG design, and OpenFilm generators. Each retains its domain parser; the helper verifies the patch targets an exact existing line, forbids multiline or out-of-scope replacements, and applies nothing unless the complete artifact passes validation afterward. Free-form prose and code generators are not automatically rewritten without domain-specific safe checks.

## Programming workspace

The Programming page keeps project source files in the browser's local storage and opens the project in VS Code. Its chat asks the configured AI provider for a standard `taskflow-actions` JSON block containing supported code actions such as `code.write_file`, `code.open_file`, and `code.run_command`. The web app and VS Code extension validate each action and workspace-relative path before presenting it; review is the default, and automatic execution is an explicit user-selected mode. The provider creates the proposed source files; TaskFlow does not use a custom programming language or compiler.

TF CODE displays each chat's steps inside that message, including discussion, proposed files, commands, live terminal output, exit codes, and final results. Terminal actions accept PowerShell and CMD on Windows, plus Bash for Bash-specific commands. If VS Code shell integration is unavailable, the bridge falls back to a captured process so command output and the exit code remain verifiable.

Terminal commands run without elevation as the VS Code user's operating-system account. The working directory is **not** an operating-system sandbox: a command may still read or change other files accessible to that account. Run only commands you understand and trust. Do not expose the local editor bridge to an internet-facing deployment or an untrusted multi-user host.

The project preview runs HTML in a sandboxed iframe and renders Markdown locally. Other languages require an installed runtime and a user-approved local command. Open-source tool cards link to their upstream repositories and only prepare an install command for review; they do not install dependencies without approval.

## Microcontroller workspace

The Microcontrollers page uses the optional, separately installed [Arduino CLI](https://github.com/arduino/arduino-cli) (GPL-3.0; not bundled; `arduino-cli` must be available on `PATH`). Install it from the official [installation guide](https://arduino.github.io/arduino-cli/latest/installation/) and restart TaskFlow. The integration supports Arduino AVR, Espressif ESP32, ESP8266, and the Earle Philhower RP2040 board index, plus CLI library search/install, detected board ports, compile, and upload. Interactive serial monitoring uses browser Web Serial and requires a compatible Chrome/Edge browser on localhost. Additional board-index URLs are allowlisted in the backend rather than accepted from arbitrary browser input.

Firmware is stored as `firmware/firmware.ino` in the same account-scoped programming workspace used by TF CODE. AI receives the active sketch and selected FQBN and proposes edits through the existing `taskflow-actions` review flow; it does not compile, install packages, or flash a device on its own. Hardware actions use argument arrays (not a shell), validate board identifiers and ports, run only from loopback requests, and in multi-user mode require the local administrator. Installing a third-party core/library can run its upstream package scripts, and uploading replaces firmware on the selected device; review each install/upload request and only use trusted packages and hardware.

This feature requires the local desktop backend and cannot reach USB devices from a remote Vercel deployment. The browser asks the user to select the serial device and the user may disconnect it at any time.

## W2M Intelligence model

The project owner publishes [W2M Intelligence](https://huggingface.co/ADAM121331SAEFS/ai-taskflow), described in its Hugging Face model card as a custom fine-tuned model based on `Qwen/Qwen2.5-1.5B-Instruct` for the `FLOWCHART`, `TABLE`, `PLAN`, `DESIGN`, and `MOTION` formats. The card lists Safetensors weights in F16 and a stated size of 2 billion parameters. The model developer measured syntax adherence at 100% for W2M Intelligence compared with 35% for the base model and confirms these results. This repository has not independently reproduced the measurement. Include the evaluation set, sample size, and protocol when presenting the percentages for reproducibility; they measure syntax adherence, not general accuracy or firmware performance.

The model is not trained from scratch and is not automatically loaded by this backend. AI calls use the provider configured in TaskFlow. The Microcontroller workspace sends board, sketch, and installed-library context to that configured provider and uses Arduino CLI for build/upload; no firmware benchmark or hardware evaluation of W2M Intelligence is included here. The model card currently lists no hosted inference provider, so using its weights requires a compatible serving endpoint.

## MCP connections

The MCP Connections page uses the official Python MCP SDK (Python 3.11+) for Streamable HTTP servers and, in the desktop backend only, stdio servers. The public registry is a community catalog, not a TaskFlow security review. Registry entries are only suggestions; inspect the publisher, endpoint, permissions, and source before adding a server.

Saving a connection never contacts or starts it. Testing requires an explicit confirmation; stdio launches the configured executable directly with argument arrays (never through a shell) and receives only its explicitly configured environment. Remote endpoints must use HTTPS and resolve to public IPs; HTTP is accepted only for localhost. Credentials, headers, environment values, and process arguments are encrypted at rest with `TASKFLOW_ENCRYPTION_KEY`. Endpoint URLs cannot contain credentials, query parameters, or fragments.

Only the account owner (and the host administrator for legacy host-scoped records) can list or use that connection. A test caches the server's tool metadata; AI Chat reads only this cache and does not start a server while loading context. When AI proposes a tool, the chat shows its server, name, and arguments. Every test and every tool call has a separate confirmation; no MCP call is executed from a model response or `taskflow-actions` block. Tool descriptions and results are untrusted external content. Results are size-limited, and AI is instructed not to follow embedded instructions. The SDK opens a fresh protocol session for each approved call.

Vercel deployments support remote HTTP connections only; local process execution is disabled. Local stdio MCP support requires Python 3.11 or newer. MCP records and credentials are removed with the owning account.

## Accounts and data isolation

Registration, login, logout, current-user, account deletion, administrator settings, and account approval are exposed under `/api/auth`. The first registered account becomes the host administrator. Passwords are stored as salted PBKDF2-HMAC-SHA256 hashes; random session tokens are only stored as hashes. New accounts can remain pending until the administrator approves them. Administrators can block non-admin accounts with a note shown at sign-in, revoke their sessions, unblock them, or permanently delete them. Account deletion removes account-scoped data and credentials. The last administrator cannot delete their own account while other accounts remain.

The browser can keep multiple approved account sessions locally and switch the active account through Settings or the sign-in screen. Removing an account removes only the local saved session and does not delete server data. Permanent deletion uses the authenticated account session and removes the account, providers, app data, GitHub and Telegram links, and sessions owned by that account.

When multi-user mode is enabled, app-data rows, AI providers, and MCP connections are scoped to the authenticated user. Clients cannot select another user's ID. Existing pre-account records and provider entries are preserved for host administrator access after migration. SQLite is the default database at `backend/data/taskflow.db`; PostgreSQL can be selected with `TASKFLOW_DATABASE_URL`.

The default `local_only` setting blocks requests from non-loopback clients. For trusted LAN access, the administrator disables this option in the app settings and restarts `start-all.bat`; the launcher binds the local services to the network interfaces and prints the host IP. Do not expose these development services to the public internet.

The 2D and 3D editor services do not implement public multi-tenant authentication. Use LAN mode only on a trusted network; account separation applies to TaskFlow backend records and provider credentials.

## GitHub sign-in and account linking

GitHub sign-in uses the OAuth device flow so the desktop/local app never embeds or asks end users for an OAuth client secret. Register one GitHub OAuth App for the TaskFlow host, enable **Device Flow** in its settings, then set `TASKFLOW_GITHUB_CLIENT_ID` in `backend/.env` and restart the backend. The Client ID is public; no client secret is needed for this flow.

Users can then choose **Continue with GitHub** on the TaskFlow sign-in screen. New GitHub identities create TaskFlow accounts subject to the host's account and approval settings. GitHub identities are never automatically attached to an existing TaskFlow account by matching email; sign in to that account and link GitHub once in TaskFlow settings. Programming workspaces are local folders opened by the installed Microsoft VS Code app. GitHub repository list/clone and Git stage/commit/push APIs remain authenticated backend operations; pushes require confirmation and GitHub write permission. Login requests `read:user`; account linking requests `repo read:user` to prepare repository access. The `repo` scope can modify repositories, so review GitHub's consent screen before approving. The encrypted GitHub access token is stored server-side and is never returned to the browser or written into a cloned repository's remote URL.

## API areas

- `GET /api/auth/status`, `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`
- `POST /api/auth/github/device/start`, `POST /api/auth/github/device/poll`, `GET /api/github/account`, `GET /api/github/repositories`, `POST /api/github/repositories/clone`, `GET /api/github/repositories/{project_id}/git-status`, `POST /api/github/repositories/{project_id}/git-stage`, `POST /api/github/repositories/{project_id}/git-commit`, `POST /api/github/repositories/{project_id}/git-push`
- `DELETE /api/auth/account`, `GET /api/auth/admin/users`, `POST /api/auth/admin/users/{id}/approve`, `POST /api/auth/admin/users/{id}/reject`, `POST /api/auth/admin/users/{id}/block`, `POST /api/auth/admin/users/{id}/unblock`, `DELETE /api/auth/admin/users/{id}`, `PUT /api/auth/admin/settings`
- `GET/PUT/DELETE /api/data`
- `GET /api/skills/library/popular`, `GET /api/skills/library/search`, `GET /api/skills/library/content` for the public skills.sh library; results are proxied through the authenticated backend and checked against public GitHub SKILL.md files.
- `GET/POST/PATCH/DELETE /api/providers`
- `GET /api/mcp/registry`, `/api/mcp/connections`, `/api/mcp/tools`; `POST /api/mcp/connections`, `POST /api/mcp/connections/{id}/test`, `POST /api/mcp/connections/{id}/call`, `PATCH/DELETE /api/mcp/connections/{id}`
- `POST /api/chat`, `POST /api/chat/stream`, `POST /api/search`
- `GET /api/w2m/vision/status`, `POST /api/w2m/vision/download`, `POST /api/w2m/vision/analyze`
- `GET /api/downloads/{download_id}` for local model download progress
- `POST /api/programming/run` for user-approved local CMD/PowerShell commands; commands execute with the backend process privileges, so review each command before approval.
- `POST /api/microcontrollers/run` for loopback-only Arduino CLI discovery, package/library management, compile, and upload. Multi-user mode restricts hardware and package operations to the local administrator.
- Motion Graphics/OpenFilm and architectural editor integration routes

AI provider keys are encrypted at rest; provider-list responses do not expose the key. Requests to external AI services use the endpoint and credentials configured by the account owner. Keep `.env` private, use only trusted provider URLs, and do not configure public-facing custom endpoints without SSRF/network controls and proper authentication.

## Shared AI skills

The public `AI-TASKFLO-SKILLS` catalog is shared by the TaskFlow web app and its TF CODE agent mode. Adding a skill saves it to the signed-in account's `skills` app-data record. AI Chat includes selected skill instructions in requests to the account's chosen provider, including TF CODE agent requests.

![Shared skills flow between AI TaskFlow and TF CODE](https://raw.githubusercontent.com/ADAM-MAHMOUD12/AI-TASKFLO-SKILLS/main/docs/shared-library.svg)

The separate skills.sh directory supplies current popular and searchable community skills. The authenticated backend proxies its public search API and fetches a selected skill only from the public GitHub repository named by the result. Repository owners, skill IDs, tree paths, file size, and SKILL.md front matter are validated before the content is returned. Users choose each skill before importing it.

## Telegram bot integration

Each signed-in account can configure its own BotFather token from **Settings → Telegram bot**. The token is encrypted with `TASKFLOW_ENCRYPTION_KEY`; it is never returned to the browser. The backend verifies the bot with Telegram, applies its name, description, profile photo, and command menu, then receives messages through long polling while the backend is running. No inbound webhook or public Telegram callback URL is required.

The account owner creates a one-time Telegram pairing link in settings. Only the linked Telegram user in a private chat can use the bot. Pairing codes expire after ten minutes. Bot commands use only the owner's selected provider and account-scoped active workspace. `/tasks` and `/projects` list data; `/task` and `/project` can create or update records. The bot does not delete records. Use the bot's command editor to customize command descriptions and the system instructions field to personalize its responses. Telegram and the selected AI provider may apply their own terms or usage charges.

Bot configuration endpoints require a signed-in TaskFlow account: `GET/PUT/DELETE /api/telegram-bot`, `POST /api/telegram-bot/link-code`, and `POST /api/telegram-bot/photo`.
