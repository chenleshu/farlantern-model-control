# Signed control target setup

FarLantern starts in read-only mode. Control is configured and authorized separately for each host. Use only a target you administer or have permission to operate.

| Deployment | Actions | Verification |
| --- | --- | --- |
| macOS shared selector for Qwen4 and Muse | `switch` between the two registered engine profiles | Qwen4 → Muse → Qwen4 on real hardware |
| Windows Basalt supervisor | `start`, `stop`, `switch` for two configured models | Isolated simulated supervisor with signed HTTP transport |

The repository includes the FarLantern target program, protocol and adapters. Each platform must already have a compatible selector or supervisor running. The engine services, model weights and supervisor programs are installed and administered separately. Generic installations of Ollama, MLX-LM, llama.cpp, vLLM, SGLang, oMLX, LM Studio and OpenAI-compatible servers can use the [read adapters](engines.md).

## Configure the target

On the target host, store a private JSON file. The top-level fields are `target` (a stable target ID), `port` (1024–65535), `enabled` (initially false), `adapter`, `driver` and `devices`. The program requires a private directory and file. Use owner-only access (directory 0700 and file 0600 on macOS). On Windows restrict access to the service user, SYSTEM and administrators. Run it with Node.js 22 or newer:

```sh
node tools/serve-control-target.mjs /path/to/private/target.json
```

- For `mac-selector`, provide `selector`, its pinned `selectorSha256`, `python`, its resolved `pythonRealpath`, `monitorConfig` and the local read endpoints `monitorUrl` (`/local-engines/v1`), `guardUrl` (`/health`) and `museStatusUrl` (`/api/status`). The selector must implement `python -B select_engine.py <model> --expected <current>` with shared admission and residency locks, live work checks, drain, post-switch checks and rollback. Use the same selector and the same locks for every control entry. The adapter pins the selector and checks the configured monitor registration before delegating.
- For `basalt-owner`, provide `ownerConfig` pointing to the installed supervisor's private descriptor and `models` with exactly two authorized model IDs. `timeoutSeconds` is optional (1–30 seconds). The adapter verifies supervisor identity and trusts a compatible supervisor to gate admission, drain and verify results. Following a stop, start needs a successful stop receipt from this target and a matching supervisor generation.
- Each device entry contains `device` (lowercase alias), `publicKey` (Ed25519 SPKI Base64), `read: true` and `actions`. Grant only the required actions. In FarLantern, set **Control profile → Signed control target** and enter the origin, the target ID and the registered device alias. Use **View or generate enrollment key** under **Control** to obtain the public key and verify its fingerprint. The private key stays in Orca's OS-backed secret storage.
- The target listens on `127.0.0.1`. For a remote operator who is authorized to access the target, use a trusted HTTPS gateway limited to `GET /v1/control/info` and `POST /v1/control/operation`. Keep the supervisor interface on target loopback. Use a valid TLS certificate and synchronize the two hosts' clocks. Validate a signed status read while `enabled: false`, then opt into the requested actions with `enabled: true` and reload the target.

### Supervisor interface references

- macOS requires the absolute selector path in `sharedStartup.localSelector` and its SHA-256 in `qwen.files[selectorPath]` in the private monitor configuration. The monitor endpoint supplies `selectedEngine` and timestamped `sensors`. The selected sensor must identify the current profile and report its activity. A successful selector invocation returns JSON with the new `selected` profile, which the target verifies against a fresh monitor sample. [macOS adapter](../tools/mac-selector-adapter.mjs)
- The Windows descriptor contains `admin_port` and `token` for the supervisor's authenticated loopback `POST /local/owner`. The supervisor reports its admission generation, connections, queues and engine identity, and supports the `status`, `start`, `stop`, `switch` and `resume` operations. Keep the descriptor on the target computer. FarLantern sends the supervisor credential only to that loopback interface and uses the device key separately for client authorization. [Windows adapter](../tools/owner-basalt-adapter.mjs)

### Muse activity checks

The bridge's `/health.request_counts` must include `active`, `queued` and `sampled_at_ms`. Queued includes admitted work that has yet to forward, including any loading and lock waits. The sample expires after three seconds. When the native listener runs, `/api/status` must provide fresh `active_requests`, `waiting_requests` and `models_loading`. Both sources must report zero independently. A bridge request can also appear in the native scheduler. FarLantern displays both samples. A parked native listener is verified with a connection refusal. A parked label alone supplies no counters. The selector still attempts an exclusive lock and checks work at execution time. This protects covered requests in the interval before their counters become visible.

### Run at login and revoke access

For a persistent local target on macOS, put the runtime, script and private configuration in stable locations. A user LaunchAgent can use absolute `ProgramArguments`, `RunAtLoad`, `KeepAlive` and `ThrottleInterval` (for example, 20 seconds). On Windows use a task or service under the intended account and restrict its file ACLs. After reload, verify a new target session, `127.0.0.1` binding, the registered device's action list and a preview without confirming it. On failure, start with the journal and target status before altering permissions or repeating an action.

To revoke a device, remove its registration or actions in the private configuration. Use `enabled: false` to revoke control for every device on that target. Reload the target when any control operation is settled, check that the device is read-only, and change the panel's host configuration to **Read-only** if you no longer need the target. Remove its job if you want it to stop running at login. Keep the operation receipts.

### Busy, interrupted and unknown operations

Preview creates a short-lived ticket bound to the device, state, action and model. A confirmation is rechecked on the target. Busy, stale and unknown readings prevent control. A timeout or disconnection leads to a lookup of the same operation receipt. The target keeps a persistent journal and blocks further actions when an interruption leaves an unknown outcome. A process restart can preserve a recovery marker. Keep it until the administrator has verified the old process stopped, compared the real engine and admission state, and resolved the operation without replaying it.

The private target endpoint is separate from the telemetry feed. See [engine read adapters](engines.md) and [metadata contracts](metadata.md).
