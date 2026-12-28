# A model is identified by name

**Status:** accepted (2026-12)

A model's logo came only from the Hugging Face repo on the engine's command line,
never from a name (#132). An engine that loads a file, as infernix, Basalt and most
llama.cpp servers do, names no repo, and neither does Ollama's `qwen3:8b`. Those had
no logo. A quantized repo had the logo of whoever quantized it.

The operator wants the maker's logo and the official name for every model, whatever
the engine.

**A name identifies a model when it equals a published one.** The rule this replaces
avoided wrong logos by never trusting a name. The served name now always stands
beside the official one, so a wrong match can be seen.

## How a model is found

`src/engines/identity.rs` does it for every engine type. An adapter only says what its
API lists, and detection only says what the launch loaded.

- **Clues, best first:** a repo id, then the name of the file or directory the launch
  loaded, then the served name. A worse clue is asked only when a better one is known
  to lead nowhere, not while it is unanswered.
- **From a copy to the model.** Hugging Face records what a repo is based on. That is
  followed for a re-upload under the same name, and for a quantization whose own name
  says it is one. The record alone is not enough: Hugging Face lists
  SmolLM2-360M-Instruct as a quantization of SmolLM2-360M. A finetune is its maker's
  own model.
- **Equality, never likeness.** Case, separators, and quantization and shard endings do
  not count. A name may leave out `instruct`, `it`, `chat`, `hf` or a mixture's active size
  (`qwen3:30b` is Qwen3-30B-A3B). Words behind the size may be dropped one at a time
  (`Qwen3-8B-my-build`), the size never. The nearest hit is never taken.
- **Of several equals, the maker with the most downloads.** An equal with fewer than 100
  a month, or without an architecture, is a coincidence: strangers have published a
  `my-model-7b` and a `gpt-3.5-turbo`.
- **Nothing measured is taken over.** Size and quantization on Hugging Face are those of
  the published weights, not of the copy served. Only the architecture and the task fill
  in where the engine left them empty.

## What leaves the machine

The last part of the model's path, or its served name, in a search on huggingface.co. A
repo id as a request for that repo. The provider's name, for its logo. No engine
address, no other data. No directory either, with one exception: nothing tells a model
directory given as `dir/name` from a repo, so it is asked for as one. A model file is
known by its extension, and the namespace of an Ollama model (`bob/llama3:8b`) is not
one on Hugging Face, so of both only the name goes out. A private model's name is sent
like any other, because the dashboard cannot tell. `HF_HUB_OFFLINE=1` in the dashboard's
environment stops all of it.

Each clue is asked once per process, in the background. No poll waits for it, and a
failed lookup is retried after a minute.

## Considered options

- **A table of makers in the dashboard** (`qwen*` is Qwen). Nothing would leave the
  machine, but it is stale with every new maker and cannot spell a name.
- **Read the model file's metadata.** The dashboard's container does not see the files.
- **Ask only when the operator opts in.** The dashboard already asked Hugging Face about
  every repo it saw. The switch is the one Hugging Face's own tools use.

## Consequences

- `ModelInfo` has `served_name` and `official_name`, `LoadedModel` has `official_name`,
  and `hf_org` is the maker. `name` keeps its value, as retention is keyed by it
  ([ADR-0005](./0005-cumulative-figures-are-retained-per-model.md)).
- Some names stay unresolved: Ollama's `mistral:7b` and `deepseek-r1:8b` leave out a
  version or a base that only Ollama knows.
- A private finetune named `Qwen3-8B-support-bot` reads as Qwen3-8B, with its served
  name beside it.
