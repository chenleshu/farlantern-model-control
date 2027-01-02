> **Archived & Superseded by [ModelPulse (`chenleshu/model-pulse`)](https://github.com/chenleshu/model-pulse)**
>
> FarLantern (`chenleshu/farlantern-model-control`) has evolved and merged into our next-generation general-purpose Orca plugin: **[ModelPulse (模脉)](https://github.com/chenleshu/model-pulse)**.
> ModelPulse brings native Orca TSX sidebar views, zero-config local engine auto-discovery, 1s dual-TPS & GPU/VRAM telemetry, unified token ledgers (with optional TokenTracker global rank & Google AI offline ledger), macOS power monitoring, compact 3-slot status bar, and signed remote engine control (`farlantern-v1` / `lifecycle-v1` compatible).
>
> **Migration:** Install `https://github.com/chenleshu/model-pulse` in Orca (`orca plugin install https://github.com/chenleshu/model-pulse`), migrate your node/control configuration via JSON profile import, and disable this archived plugin.
>
> ---
>
> **仓库已归档 · 已升级迁移至 [ModelPulse 模脉 (`chenleshu/model-pulse`)](https://github.com/chenleshu/model-pulse)**
>
> 原「远灯」插件已全面升级并整合为新一代通用 Orca 插件 **[ModelPulse（模脉）](https://github.com/chenleshu/model-pulse)**，支持原生 TSX 侧边栏、零配置本机引擎自动发现、1 秒级双指标 TPS 与 GPU/显存遥测、统一 Token 账本、可选 TokenTracker 全球月榜与 macOS 功耗监测、3 槽紧凑底栏以及兼容 `farlantern-v1` / `lifecycle-v1` 的签名远程控制。
>
> **迁移方式：** 请在 Orca 中安装 `https://github.com/chenleshu/model-pulse`，按需导入节点配置模板后停用本旧版插件。本仓库现已只读归档，不再接受新变更。

# FarLantern — Multi-Host AI Model Control

[简体中文](README.zh-CN.md)

FarLantern gives Orca users one place to see which AI engines are reachable, which models are available or loaded, and how much work each engine is handling. Use it to watch a local workstation or a fleet you administer. Where an engine exposes more data, FarLantern shows queue depth, generation speed and resource use. The panel also displays imported cloud usage.

![Combined view showing synthetic engine status and cloud account usage](assets/screenshots/combined.png)

## Install from the Orca Marketplace

1. Use Orca 1.4.322 or later. Open **Settings → Plugins** and find **FarLantern** in the community directory.
2. Review the publisher (`chenleshu`) and choose **Install**. Orca lists the worker as **Full access** because it runs as your user and connects to the endpoints you enter. The worker uses its own storage and encrypted secrets.
3. Open **FarLantern** (also labeled **远灯**) in the right sidebar. A new installation opens with an empty host list.

## Add your first host

1. With Ollama already running, open **Settings → Add host** in FarLantern.
2. Enter a **Host alias** such as `My workstation`, select **Ollama** as the **Engine type**, and set the **Engine service URL** to `http://127.0.0.1:11434` for Ollama on the same machine as the Orca worker.
3. Select **Save host**. Open the host details to see installed and loaded models. Select **Back to overview** to return to the fleet. You can add a host on another machine using an address your worker can reach through your authorized network.

Ollama, MLX-LM server v2, oMLX, llama.cpp (single model), vLLM, SGLang, LM Studio, and OpenAI-compatible endpoints have read adapters. Use **Host telemetry v1** to add metrics from your own service. Availability varies by adapter and server version. [Engine and metric reference](docs/engines.md)

## Enable control

Control starts off. To enable it for a host you administer, deploy a compatible signed control target, set the host's **Control profile** to **Signed control target**, and register the public device key shown in **Control**. Grant only the actions you need. Refresh the control state, preview an action, and confirm it once when the source and destination are correct.

Control supports two deployment types. The macOS shared-selector deployment supports model switching and has been tested on real hardware in both directions. The Windows Basalt-supervisor deployment supports start, stop and model switching, and has been tested with a simulated target in isolation. Each requires a compatible supervisor already installed on the target host. All other deployments are monitoring-only. [Target setup, startup and revocation](docs/control.md)

## Cloud usage and privacy

Select **Cloud** or **Combined**. In **Settings**, import usage metadata or connect a service that supplies it. Day and month follow the display time zone. Shared-account usage appears once under **Account totals**. FarLantern cannot automatically assign those totals to individual hosts. It labels estimated costs separately from billed amounts supplied by a source. [Metadata format and account imports](docs/metadata.md)

FarLantern uses model names, engine status, resource samples, usage and timing metadata. It does not send inference requests or collect prompts, responses, or cloud account credentials. It stores settings, recent samples and manual imports in its own Orca storage. If you enroll a signing device, the private key is kept in Orca's OS-backed secret storage. The worker sends telemetry reads to your configured services and signed actions to your configured control target. FarLantern has no analytics or publisher service.

## Questions and uninstall

- **What do “Unknown” and “Unsupported” mean?** Unknown means FarLantern has no trustworthy value. Unsupported means the adapter cannot provide that field. A reported zero is shown as zero. When an endpoint stops responding, details can still show a timestamped stale sample.
- **Why is my host unreachable?** Verify the address from the machine running the Orca worker. Keep the engine on your trusted network and check the adapter's expected base URL. Endpoints requiring an unsupported login appear as requiring authorization.
- **Where are generation speed and per-host cloud costs?** Speed only appears when a source supplies that measurement. Shared-account costs stay at account level. A trusted source can supply separately attributed metadata.
- **How do I uninstall?** In **Settings → Plugins**, select **FarLantern → Uninstall**. Orca removes its saved plugin data. If you deployed a signed control target, revoke the device registration and remove that target service separately.

[Change log](CHANGELOG.md) · [License](LICENSE)
