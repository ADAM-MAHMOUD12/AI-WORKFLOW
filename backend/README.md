# AI TaskFlow Backend

FastAPI service for application data, AI provider credentials and calls, account sessions, local editor integrations, and search.

## Windows startup

Use the repository-level `start-all.bat`. It creates `backend/.venv`, installs `requirements.txt`, creates `backend/.env` with a fresh Fernet key when missing, safely restarts existing API/frontend processes launched from this same checkout, and starts the enabled services. Python 3.10+ is required. The environment file and `backend/data` are local and must not be committed or included in release source.

For manual development:

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -c "from cryptography.fernet import Fernet; print('TASKFLOW_ENCRYPTION_KEY=' + Fernet.generate_key().decode())" >> .env
.\.venv\Scripts\python.exe -m uvicorn main:app --reload --host 127.0.0.1 --port 8000
```

Open `http://127.0.0.1:8000/health` for the health check and `/docs` for the API schema. Preserve the Fernet key: changing or losing it makes previously stored API keys unreadable.

The speaking trainer uses the local Piper TTS engine. English and Arabic voice models are downloaded on demand into `backend/data/speaking-voices`; each model download is pinned and checksum-verified. The selected voice datasets have their own licensing terms—review the linked model cards before commercial use: [Arabic Kareem](https://huggingface.co/rhasspy/piper-voices/tree/main/ar/ar_JO/kareem/medium) and [British English Alan](https://huggingface.co/rhasspy/piper-voices/tree/main/en/en_GB/alan/medium). Piper is GPL-3.0; see [Piper's license](https://github.com/OHF-Voice/piper1-gpl/blob/main/COPYING).

Microphone transcription uses a local multilingual Whisper base model (CPU int8), downloaded on demand into `backend/data/speech-models` from a pinned [Systran model revision](https://huggingface.co/Systran/faster-whisper-base/tree/ebe41f70d5b6dfa9166e2c581c45c9c0cfc57b66). Its complete pinned download is approximately 148 MB. Audio recordings are sent only to this local backend for transcription and are deleted after processing.

Florence-2, Whisper, Piper, the Arduino CLI executable, Arduino core/library packages, and the VS Code installer report transferred and total bytes where available. `GET /api/downloads/{download_id}` returns an individual transfer, while `GET /api/downloads` lists active and recently completed downloads for the global in-app progress panel. Arduino CLI progress is parsed from its live output and includes the current package when reported.

W2M's Design Studio can download a pinned, quantized [Florence-2-base-ft ONNX model](https://huggingface.co/onnx-community/Florence-2-base-ft/tree/e88a44eaf3791a35eae0c5a47b3dbcd36e67eb6f) on demand. The selected graphs are capped at 500 MB and stored under `backend/data/w2m-models`; inference uses ONNX Runtime CPU with one serialized request, disabled CPU memory arenas, and at most two CPU threads. Images are limited to 4 MB and 2048×2048 pixels. After the download, inference and post-render image analysis are local and work offline. These settings target low memory use, but actual RAM depends on the device and is not hard-capped by the process. Florence-2 is a general vision model, not a guarantee of exact OCR or design quality; detected layout defects use measurable SVG bounds and text overlap, with at most two provider correction attempts.

The local Motion Graphics Studio searches the public Iconify catalog for open icon sets. Before generating or editing scenes, the frontend asks the selected AI provider to propose up to three concrete asset queries, searches each query against Iconify, and supplies the returned inline SVGs and attribution to the scene-generation request. The backend strips generic words such as “icon,” expands natural-language phrases into a small set of focused keyword and synonym searches, and ranks/deduplicates matching icons before fetching their SVGs; this helps queries such as “solar panel icon” find catalog entries indexed under “solar energy” or “panel.” Search is best-effort: if planning or catalog access fails, the UI reports that and continues with original HTML/SVG artwork. Each returned icon includes its collection, author, license, source, and sanitized SVG. The frontend keeps the best two candidates per planned concept and validates that each planned concept is represented by a licensed `data-iconify` SVG with a `viewBox` and explicit width and height of at least 120 px before saving; if not, it requests a focused repair with the original asset manifest. On project save, the backend removes scripts from `film.html` (OpenFilm's edit file only contains tracks), ensures the viewport matches the selected canvas, and writes the scene pages as one sequential track using each scene's local `#t=0,duration` and its timeline `at` time. Scene sanitation avoids adding a second fallback `window.film` that could overwrite the AI's animation. Generated scene prompts require a visible first frame, specific multi-layer art direction, and each `frame(t)` to fully set animated state from local time so the same frame can be redrawn in any order. The bundled OpenFilm player waits for each scene document to finish loading before calling `frame(t)`. This search requires an internet connection and is separate from the shared image-search endpoint used by other studios.

OpenFilm's bundled reader also accepts common layout-only wrappers around tracks and clips. Its preview flattens those wrappers to the standard track markup before playback, retaining the parsed clips and timing; scripts and other visible content that cannot be represented as timeline clips remain invalid.

## Programming workspace

The Programming page keeps project source files in the browser's local storage and opens the project in VS Code. Its chat asks the configured AI provider for a standard `taskflow-actions` JSON block containing supported code actions such as `code.write_file`, `code.open_file`, and `code.run_command`. The web app and VS Code extension validate each action and workspace-relative path before presenting it; review is the default, and automatic execution is an explicit user-selected mode. The provider creates the proposed source files; TaskFlow does not use a custom programming language or compiler.

TF CODE displays each chat's steps inside that message, including discussion, proposed files, commands, live terminal output, exit codes, and final results. Terminal actions accept PowerShell and CMD on Windows, plus Bash for Bash-specific commands. If VS Code shell integration is unavailable, the bridge falls back to a captured process so command output and the exit code remain verifiable.

Terminal commands run without elevation as the VS Code user's operating-system account. The working directory is **not** an operating-system sandbox: a command may still read or change other files accessible to that account. Run only commands you understand and trust. Do not expose the local editor bridge to an internet-facing deployment or an untrusted multi-user host.

The project preview runs HTML in a sandboxed iframe and renders Markdown locally. Other languages require an installed runtime and a user-approved local command. Open-source tool cards link to their upstream repositories and only prepare an install command for review; they do not install dependencies without approval.

## Microcontroller workspace

The Microcontrollers page automatically downloads the latest stable Windows Arduino CLI release on first use when no CLI is available. It reads release metadata from the official Arduino CLI GitHub repository, downloads only the matching Windows architecture ZIP, requires the release-provided SHA-256 digest, enforces download/executable size limits, and writes only the CLI executable to the per-user application data folder. It does not run an installer or request elevation. Arduino CLI is GPL-3.0; see the [official installation guide](https://arduino.github.io/arduino-cli/latest/installation/). Automatic download is administrator-only when multi-user mode is enabled. On non-Windows systems install Arduino CLI separately and put it on `PATH`.

The integration supports Arduino AVR, Espressif ESP32, ESP8266, and the Earle Philhower RP2040 board index, plus CLI library search/install, detected board ports, compile, and upload. Connected serial ports are polled every three seconds while the page is open; recognized boards may populate their FQBN automatically when available from an installed core. Selecting a board checks whether its platform is installed. A missing platform blocks compile/upload until the user enters the full path to an existing folder and explicitly approves installation. Using a path field avoids a modal desktop picker that can be hidden behind the browser or block an asynchronous API worker. The chosen folder is shared by Arduino CLI's platform data, package downloads, and user libraries through the CLI directory environment settings; library installation also requires that explicit location. On Windows, directories with spaces are mapped to a temporary drive-letter alias while Arduino CLI runs, avoiding unquoted ESP32 compiler paths. Arduino CLI retains and reuses valid cached package archives on retries; tracked installs expose CLI cache-skip messages when available and estimate unpacked bytes/time from extraction staging files and cached archives. Interactive serial monitoring uses browser Web Serial and requires a compatible Chrome/Edge browser on localhost. Additional board-index URLs are allowlisted in the backend rather than accepted from arbitrary browser input.

Firmware projects use a separate account-scoped microcontroller workspace under `backend/data/microcontroller-workspaces`; this editor does not open or depend on TF CODE. The embedded C++ editor supports multiple sketch/header/source files, import/export, syntax highlighting, and starter examples. The in-editor AI assistant sends requests directly to the selected account provider through the authenticated `/api/chat` endpoint and displays a proposal for review; applying a proposal only changes the editor buffer until it is saved. The explicit Save and Upload action persists all files, verifies that the selected core is installed, compiles the sketch, and uploads the resulting binaries with Arduino CLI's `--input-dir` option; a missing core requires user-approved installation, and a compile failure prevents upload. The UI detects serial devices and presents common board presets instead of requiring users to enter FQBN or COM strings. Library discovery uses the official Arduino Library Registry and includes one-click common-library choices. Hardware actions use argument arrays (not a shell), validate board identifiers and ports, run only from loopback requests, and in multi-user mode require the local administrator. Removing an account also removes its microcontroller workspace. Installing a third-party core/library can run its upstream package scripts, and uploading replaces firmware on the selected device; starting Save and Upload or approving package installation is explicit user intent, so review the selected board and port and install only trusted packages.

This feature requires the local desktop backend and cannot reach USB devices from a remote Vercel deployment. The browser requires the user to grant serial-device access through Web Serial before monitoring; the user may disconnect at any time.

For ESP32 Dev Module and ESP32-C3 Dev Module, the board panel also offers a confirmed full-flash erase using the ESP32 core's bundled esptool. This permanently deletes firmware, saved Wi-Fi credentials, and other flash data; it does not install replacement firmware. Disconnect Serial Monitor first, select the correct port, and upload trusted firmware after the erase.

## MCP connections

The MCP Connections page uses the official Python MCP SDK (Python 3.11+) for Streamable HTTP servers and, in the desktop backend only, stdio servers. Its featured directory includes the registered Canva endpoint and Agentwares hosted by Higgsfield; the latter is a workflow/configuration marketplace, not Higgsfield's video-generation API. The public registry is a community catalog, not a TaskFlow security review. Registry entries are only suggestions; inspect the publisher, endpoint, permissions, and source before adding a server. The local launcher verifies the MCP API routes in OpenAPI before it reports the backend ready, which prevents a stale local API from silently serving the new page.

Saving a connection never contacts or starts it. Testing requires an explicit confirmation; stdio launches the configured executable directly with argument arrays (never through a shell) and receives only its explicitly configured environment. Remote endpoints must use HTTPS and resolve to public IPs; HTTP is accepted only for localhost. Credentials, headers, environment values, and process arguments are encrypted at rest with `TASKFLOW_ENCRYPTION_KEY`. Endpoint URLs cannot contain credentials, query parameters, or fragments.

Only the account owner (and the host administrator for legacy host-scoped records) can list or use that connection. A test caches the server's tool metadata; AI Chat reads only this cache and does not start a server while loading context. When AI proposes a tool, the chat shows its server, name, and arguments. Every test and every tool call has a separate confirmation; no MCP call is executed from a model response or `taskflow-actions` block. Tool descriptions and results are untrusted external content. Results are size-limited, and AI is instructed not to follow embedded instructions. The SDK opens a fresh protocol session for each approved call.

Vercel deployments support remote HTTP connections only; local process execution is disabled. Local stdio MCP support requires Python 3.11 or newer. MCP records and credentials are removed with the owning account.


## Accounts and data isolation

Registration, login, logout, current-user, account deletion, administrator settings, and account approval are exposed under `/api/auth`. The first registered account becomes the host administrator. Passwords are stored as salted PBKDF2-HMAC-SHA256 hashes; random session tokens are only stored as hashes. New accounts can remain pending until the administrator approves them. Administrators can block non-admin accounts with a note shown at sign-in, revoke their sessions, unblock them, or permanently delete them. Account deletion removes account-scoped data and credentials. The last administrator cannot delete their own account while other accounts remain.

The browser can keep multiple approved account sessions locally and switch the active account through Settings or the sign-in screen. Removing an account removes only the local saved session and does not delete server data. Permanent deletion uses the authenticated account session and removes the account, providers, app data, GitHub and Telegram links, and sessions owned by that account.

When multi-user mode is enabled, app-data rows and AI providers are scoped to the authenticated user. Clients cannot select another user's ID. Existing pre-account records and provider entries are preserved for host administrator access after migration. SQLite is the default database at `backend/data/taskflow.db`; PostgreSQL can be selected with `TASKFLOW_DATABASE_URL`.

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
- `POST /api/chat`, `POST /api/chat/stream`, `POST /api/search`
- `GET /api/w2m/vision/status`, `POST /api/w2m/vision/download`, `POST /api/w2m/vision/analyze`
- `GET /api/downloads` and `GET /api/downloads/{download_id}` for active and individual download progress
- `POST /api/programming/run` for user-approved local CMD/PowerShell commands; commands execute with the backend process privileges, so review each command before approval.
- `POST/GET/PUT /api/microcontrollers/workspace` for account-scoped local firmware projects, separate from TF CODE workspaces.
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
