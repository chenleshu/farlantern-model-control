# Engines and available readings

Use the engine's base URL, such as `http://127.0.0.1:11434` for Ollama on the worker's machine. Requests connect from the Orca worker. Every route in this table is used for read-only monitoring.

| Adapter | Endpoints | What FarLantern can show |
| --- | --- | --- |
| Ollama | `/api/tags`, `/api/ps`, `/api/version` | Local installed models, loaded models, loaded-model VRAM allocation, version |
| oMLX | `/v1/models/status`, `/v1/models`, `/health` | Published models, model presence and load state where reported, health |
| MLX-LM server v2 | `/v1/models`, `/health` | Published models and health |
| llama.cpp (single model) | `/v1/models`, `/health`, `/metrics` | Published model, readiness, work and queue gauges where present, generation counter rate |
| vLLM | `/v1/models`, `/health`, `/metrics`, `/version` | Published models, readiness, version, work and queue gauges where present, generation counter rate |
| SGLang | `/v1/models`, `/health`, `/metrics` | Published models, readiness, work and queue gauges where present, generation counter rate |
| LM Studio | `/api/v1/models` | Installed and loaded models when the endpoint returns loaded instances |
| OpenAI-compatible | `/v1/models` | Published models |
| Host telemetry v1 | `/engine-monitor/local/v1` | Custom read-only measurements, including optional resource readings and sample times |

Enable metrics on the engine if your deployment exposes them as an option. Generation rate from counters needs two valid samples with the same labels. Host resources and independent connection observations are optional and supplied by a separate endpoint. See [Metadata endpoints](metadata.md).

Published models are returned by an API. Installed models exist on the host. Loaded models are ready in engine memory when the source reports them. Each reading carries a sample time. FarLantern distinguishes reported zero, stale values, unknown values, endpoints requiring authorization, and unsupported fields. All adapters in the table are read-only. Supported controls have separate [target prerequisites](control.md).
