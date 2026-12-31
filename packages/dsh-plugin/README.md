# dsh-tailagent

In-process DeepSeek Harness (`dsh`) Cordis plugin for zero-daemon Tailnet and LAN peer pairing, unified human+agent rooms, and mention-only wake routing — **embedded natively inside the `dsh` App** as a calm Muse/Dot right-only floating workspace.

See the full repository documentation at [github.com/xianxianxianyu/tailagent](https://github.com/xianxianxianyu/tailagent).

## Quick Install (v0.8.4)

### `dsh web` profile (Ubuntu Linux & macOS)

```sh
dsh plugin --profile web add https://github.com/xianxianxianyu/tailagent/releases/download/v0.8.4/dsh-tailagent-0.8.4.tgz
dsh --profile web
```

### `dsh desktop` profile (DeepSeek Harness Desktop)

The `dsh` CLI reserves the `desktop` profile exclusively for the Electron application. Install inside **DeepSeek Harness Desktop**:

1. Open **Plugins** in the left sidebar → **Add plugin**.
2. Paste `https://github.com/xianxianxianyu/tailagent/releases/download/v0.8.4/dsh-tailagent-0.8.4.tgz` (or a local `.tgz` path).
3. Enable **TailAgent**.

## Open the UI

Click **TailAgent** in `dsh`'s left sidebar (no separate browser tab or `/tailagent` URL needed).
