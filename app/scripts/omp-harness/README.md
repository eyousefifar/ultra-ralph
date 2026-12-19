# omp harness shims (opt-in test support)

These shims let the app's real harness adapters run against the GLM subscription
configured in `omp`. They are **not** shipped with the app and are never on PATH
unless you put them there.

| Shim | Adapter it exercises | App path |
| --- | --- | --- |
| `grok` | Grok ACP (`agent … stdio`) | Studio write, Memory CLI ask |
| `grok` | one-shot `--prompt-file` | Chat plan |
| `grok` | TUI | Graph live PTY |
| `codex` | Codex app-server JSON-RPC | Studio write |
| `codex` | TUI | Graph live PTY |
| `claude` | Claude stream-json | Studio write, Chat read |
| `gemini` | Gemini stream-json | Studio write |

All shims call `omp` with `OMP_MODEL` (default `zai/glm-5.4`) and `--no-session`
for headless turns. Set `OMP_MODEL` to test a different model.

```bash
cd app
PATH="$PWD/scripts/omp-harness/bin:$PATH" npm run test:e2e:harness
```

The matrix spec is on demand (`z-harnesses.spec.ts`) and calls real models, so it
is intentionally excluded from `npm run verify`.
