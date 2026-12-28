# Configure a project for AI exploration (`rift configure`)

`rift configure` is the local setup UX for the BYOK provider used by
`rift explore` (RFC-0001 §14, RFC-0002 Q1). It edits only the project
profile `rift.yaml`:

- `framework.ai.{enabled,provider,model,api_key_secret,base_url}`
- the matching `credentials.<name>.secret` reference

It never accepts, prints, or writes the API key value. The key stays
in the environment variable named by the secret reference
(`RIFT_SECRET_<REF>`), exactly as at runtime (§12.2). By default it
makes no network or model calls, so `rift configure --check` verifies
configuration shape and readiness, not whether the key is accepted by
the provider. Pass `--check --live` to send one minimal probe.

Exploration provider calls default to a 90,000 ms request timeout.
Set `RIFT_PROVIDER_TIMEOUT_MS` to an integer from 5,000 to 300,000 to
override that default. Invalid values fail with a CONFIG error.

## Show current configuration (read-only)

```bash
rift configure --project ./my-project-tests
```

Prints the enabled state, provider, model, base URL, secret reference,
matching credential name, and whether `RIFT_SECRET_<REF>` is set in
the current environment (`set (value not shown)` / `not set`). Without
flags the command never writes `rift.yaml`.

## Configure and check

```bash
rift configure --project ./my-project-tests --enable \
  --provider openai-compatible \
  --model <model-id> \
  --base-url https://your-endpoint.example/v1 \
  --api-key-secret provider-key

# The value lives only in the shell environment, never in rift.yaml.
export RIFT_SECRET_PROVIDER_KEY=<your-key>

rift configure --check --project ./my-project-tests
```

### Provider presets

`--preset openai|deepseek|openrouter|ollama` fills the preset's
standard `base_url` and suggested `api_key_secret` reference. `--model`
is still required; RIFT never invents a default model id.

```bash
rift configure --project ./my-project-tests --enable \
  --preset openai --model <model-id>
export RIFT_SECRET_OPENAI_API_KEY=<your-key>
rift configure --check --project ./my-project-tests
```

| Preset | Provider | Base URL | Suggested secret ref |
|---|---|---|---|
| `openai` | `openai` | `https://api.openai.com/v1` | `openai-api-key` (`RIFT_SECRET_OPENAI_API_KEY`) |
| `deepseek` | `openai-compatible` | `https://api.deepseek.com/v1` | `deepseek-api-key` (`RIFT_SECRET_DEEPSEEK_API_KEY`) |
| `openrouter` | `openai-compatible` | `https://openrouter.ai/api/v1` | `openrouter-api-key` (`RIFT_SECRET_OPENROUTER_API_KEY`) |
| `ollama` | `ollama` | `http://127.0.0.1:11434/v1` | omitted (loopback keyless) |

Explicit `--provider`, `--base-url`, and `--api-key-secret` override
the preset values. Raw API key values are never written to `rift.yaml`.

### Loopback-only keyless Ollama

`api_key_secret` may be omitted only when `provider` is `ollama` and
the endpoint host is exactly `127.0.0.1`, `localhost`, or `[::1]`.
Hostnames such as `127.0.0.1.evil.test` are rejected. Keyless
configuration for any other provider, or for a non-loopback Ollama
URL, is a configuration error.

```bash
rift configure --project ./my-project-tests --enable \
  --preset ollama --model <local-model-id>
rift configure --check --project ./my-project-tests
```

For `step5-provider-key`, the environment variable is
`RIFT_SECRET_STEP5_PROVIDER_KEY`. `rift configure --check` is
read-only and exits non-zero unless the profile is schema-valid,
enabled, has a supported provider adapter, declares a model, resolves
the BYOK reference through `credentials.<name>.secret`, uses an
allowed base URL, and has the environment variable set. It exits `0`
with `Configuration READY` only when every check passes.

| Flag | Meaning |
|---|---|
| `--enable` / `--disable` | Set `framework.ai.enabled`. Enabling requires a model. `api_key_secret` is required except for loopback Ollama. |
| `--preset <name>` | `openai`, `deepseek`, `openrouter`, or `ollama`. Fills the standard base URL and suggested secret reference. Requires `--model`. |
| `--provider <id>` | `openai-compatible` (default when enabling), `openai`, or `ollama`. Unsupported providers fail with `UNSUPPORTED_PROVIDER` and the supported list. |
| `--model <model-id>` | Model identifier passed to the provider. Required with `--preset`. |
| `--base-url <url>` | Optional OpenAI-compatible endpoint. HTTPS anywhere; HTTP only for `localhost` / `127.0.0.1` / `::1`; embedded credentials are rejected. |
| `--no-base-url` | Remove `base_url` and fall back to the provider default (`https://api.openai.com/v1`, or `http://127.0.0.1:11434/v1` for Ollama). |
| `--api-key-secret <ref>` | Secret **reference name** matching `^[a-z0-9][a-z0-9._-]*$`, never a key value. Optional only for loopback Ollama. |
| `--credential <name>` | Credential entry key to create or match. Defaults to an existing entry with the same secret reference, otherwise a derived key such as `step5_provider_key`. An existing entry with a different secret reference is refused, never silently overwritten. |
| `--project <directory>` | Project repository containing `rift.yaml` (default `.`). |
| `--check` | Read-only offline readiness check; cannot be combined with configuration flags. |
| `--live` | Use only with `--check`. Sends one minimal structured request to the configured endpoint, then reports latency (ms) and token usage. Distinguishes bad credentials (401/403), unknown model (404 / model-not-found), unsupported structured output (400/422 or non-JSON), and unreachable endpoint / timeout. Never prints secret values. Sends no page content or project files. |

Staged updates work: `--model` and `--api-key-secret` update fields
while disabled, then `--enable` turns the provider on once required
fields are present. Any plaintext-key flag (`--api-key`, `--key`,
`--token`, etc.) is rejected without echoing its value; a
`--api-key-secret` shaped like `sk-…` is refused as a likely key.

## Guarantees

- Only `framework.ai` fields and the matching `credentials.<name>.secret`
  are edited; comments and unrelated profile content are preserved.
- The resulting profile is validated with the project schema and the
  BYOK cross-field check before writing; on any failure `rift.yaml` is
  left untouched.
- Environment/policy setup is separate: `environments.<env>.exploration.allowed`
  and `exploration.policy` stay project decisions. Use `rift validate` for
  the full project check.

`explore` still requires the target environment to declare
`exploration.allowed: true` and a positive policy vocabulary; see the
[explore guide](explore-step5.md) and [unguided guide](explore-unguided.md).

## Real readiness (`rift doctor --real`)

Default `rift doctor` stays offline: a missing browser binary and an
unconfigured provider are warnings. `rift doctor --real` treats a
missing browser binary/runtime, `exploration.allowed: false`, and an
unconfigured AI provider as readiness failures (non-zero exit) and
prints the next commands, for example:

```bash
rift doctor --real --project ./my-project-tests
# next: npm install -g agent-browser && agent-browser install
# next: set environments.<env>.exploration.allowed: true in rift.yaml
# next: rift configure --project ./my-project-tests --enable --preset openai --model <model-id>
```

Real-provider smoke evidence (clean Conduit read-only exploration using
only `rift configure` for provider setup): `docs/acceptance/configure-real-provider-smoke.md`.
