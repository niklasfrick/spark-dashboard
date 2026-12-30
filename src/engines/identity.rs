//! Which published model an engine serves, whatever the engine: its official
//! name and the Hugging Face organization that made it.
//!
//! What the launch loaded and the name the engine's API lists are the clues
//! (`clues`). Each is looked up on Hugging Face (`look_up`), from a copy to
//! the model it is a copy of. A name counts only when it equals a model's:
//! the nearest search hit is never taken for it.

use super::model_info::{normalize_model_id, short, HfConfig};
use serde::Deserialize;
use std::collections::HashMap;
use std::time::Duration;

/// A published model: `{org}/{name}` on Hugging Face, spelled as published.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Identity {
    pub org: String,
    pub name: String,
    pub model_type: Option<String>,
    pub pipeline_tag: Option<String>,
}

/// The longest repo name Hugging Face allows; a longer clue is none.
const MAX_NAME_LEN: usize = 96;
/// A word this long is a hash (an Ollama blob, `sha256-…`), not a name.
const HASH_LEN: usize = 32;
/// Copies of copies followed to the model they are copies of.
const MAX_HOPS: usize = 4;
/// Searches spent on one name, each a word shorter than the last.
const MAX_SEARCHES: usize = 8;
/// Downloads a month below which a name's equal is a coincidence, not the model
/// meant: a stranger's `my-model-7b` has 3.
const MIN_DOWNLOADS: u64 = 100;
/// Far above any answer seen (5 kB for a search, 18 kB for a repo with a long
/// chat template).
const MAX_ANSWER_BYTES: usize = 1 << 20;

/// What to look up for a model, best first: the repos named by what the
/// launch `loaded` and by the name it is `served` under, then the names in
/// both. A repo id has a `/`, a name never does: of a path, only the last
/// part is a clue.
pub(crate) fn clues(loaded: &[&str], served: &str) -> Vec<String> {
    let given = || loaded.iter().copied().chain([served]);
    let mut clues = Vec::new();
    for clue in given()
        .filter_map(repo_of)
        .chain(given().filter_map(name_of))
    {
        if !clues.contains(&clue) {
            clues.push(clue);
        }
    }
    clues
}

/// The repo `id` names, `org/name`: a repo id, with or without a `:tag`, an
/// `@revision` or Ollama's `hf.co/`, or a hub-cache path. `None` for a bare
/// name, another path, a model file (`dir/my-7b.gguf`), or a name Hugging Face
/// does not allow (it goes into a URL path). A directory `dir/name` cannot be
/// told from a repo and counts as one.
pub(crate) fn repo_of(id: &str) -> Option<String> {
    let id = normalize_model_id(id);
    let id = ["hf.co/", "huggingface.co/"]
        .iter()
        .find_map(|host| id.strip_prefix(host))
        .unwrap_or(&id);
    let (org, name) = id.split_once('/')?;
    let name = name.split([':', '@']).next()?;
    let valid = |part: &str| {
        !part.is_empty()
            && part.len() <= MAX_NAME_LEN
            && !part.starts_with('.')
            && part
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
    };
    (valid(org) && valid(name) && file_stem(name).is_none()).then(|| format!("{org}/{name}"))
}

/// `id` without what says where the model lies: a repo id or a bare name as it
/// is, and only the last part of a path, a URL or a name with a registry in
/// front. A directory `dir/name` cannot be told from a repo and stays whole.
pub(crate) fn without_location(id: &str) -> String {
    let id = normalize_model_id(id);
    if repo_of(&id).is_some() {
        return id;
    }
    let separators = ['/', '\\'];
    let path = id.trim_end_matches(separators);
    path.rsplit(separators).next().unwrap_or(path).to_string()
}

/// The model name in `id`: the last part of a path or repo id without its
/// file extension, or a bare name. `None` when it says too little to look up,
/// being without a digit once its format is taken off (`model-Q4_K_M.gguf`).
fn name_of(id: &str) -> Option<String> {
    let id = normalize_model_id(id);
    let base = id.trim_end_matches('/').rsplit(['/', '\\']).next()?;
    let name = base.split('@').next()?;
    let name = name.strip_suffix(":latest").unwrap_or(name);
    let name = file_stem(name).unwrap_or(name);
    let words = model_words(name);
    let telling = words.iter().any(|w| w.bytes().any(|b| b.is_ascii_digit()))
        && words.iter().all(|w| w.len() < HASH_LEN)
        && name.len() <= MAX_NAME_LEN;
    telling.then(|| name.to_string())
}

/// `file` without its extension, `None` when it has none: the `1-8B` of
/// `Llama-3.1-8B` is no extension.
fn file_stem(file: &str) -> Option<&str> {
    let (stem, ext) = file.rsplit_once('.')?;
    (ext.len() >= 3 && ext.bytes().all(|b| b.is_ascii_alphabetic())).then_some(stem)
}

/// `name` in words, split at its separators. A `.` between two digits is part
/// of a number (`Llama-3.1`), any other one separates (`Qwen3-8B.Q4_K_M`).
fn words(name: &str) -> Vec<&str> {
    let bytes = name.as_bytes();
    let digit = |i: Option<usize>| i.and_then(|i| bytes.get(i)).is_some_and(u8::is_ascii_digit);
    let mut words = Vec::new();
    let mut start = 0;
    for (i, c) in name.char_indices() {
        let separates = match c {
            '-' | '_' | ':' => true,
            '.' => !(digit(i.checked_sub(1)) && digit(Some(i + 1))),
            c => c.is_whitespace(),
        };
        if separates {
            words.push(&name[start..i]);
            start = i + c.len_utf8();
        }
    }
    words.push(&name[start..]);
    words.retain(|w| !w.is_empty());
    words
}

/// `name`'s words up to the one that starts to say how this copy is stored:
/// its quantization or format, or its place among shards (`00001-of-00003`).
fn model_words(name: &str) -> Vec<&str> {
    let mut words = words(name);
    if let [.., shard, "of", total] = words[..] {
        if [shard, total]
            .iter()
            .all(|w| w.bytes().all(|b| b.is_ascii_digit()))
        {
            words.truncate(words.len() - 3);
        }
    }
    if let Some(end) = words.iter().skip(1).position(|w| is_format_word(w)) {
        words.truncate(end + 1);
    }
    words
}

/// Whether `word` says how a copy is stored: `Q4`, `i1`, `NVFP4`, `4bit`,
/// `AWQ`, `GGUF`, an engine's own format.
fn is_format_word(word: &str) -> bool {
    const FORMATS: [&str; 15] = [
        "gguf",
        "ggml",
        "gptq",
        "awq",
        "exl2",
        "exl3",
        "mlx",
        "onnx",
        "bnb",
        "ud",
        "imatrix",
        "autoround",
        "qat",
        "infernix",
        "basalt",
    ];
    let word = word.to_ascii_lowercase();
    if FORMATS.contains(&word.as_str()) {
        return true;
    }
    let letters = word.trim_start_matches(|c: char| c.is_ascii_alphabetic());
    let (prefix, rest) = word.split_at(word.len() - letters.len());
    let digits = !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit());
    match prefix {
        // `Q8`, `IQ4`, and with more behind it `q4f16`, `W4A16`.
        "q" | "iq" | "tq" | "w" => rest.starts_with(|c: char| c.is_ascii_digit()),
        "i" | "bf" | "f" | "fp" | "int" | "nf" | "nvfp" | "mxfp" => digits,
        "" => word
            .strip_suffix("bit")
            .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit())),
        _ => false,
    }
}

/// Whether `word` is a model's size: `35B`, `A3B`, `1.1B`, `360M`, `E4B`,
/// `8x7B`.
fn is_size_word(word: &str) -> bool {
    let word = word.to_ascii_lowercase();
    let Some(count) = word.strip_suffix(['b', 'm']) else {
        return false;
    };
    let count = count.rsplit('x').next().unwrap_or(count);
    let count = count.strip_prefix(['a', 'e']).unwrap_or(count);
    count.starts_with(|c: char| c.is_ascii_digit()) && count.parse::<f64>().is_ok()
}

/// `words` with their case and separators ignored: `llama3.2` and `Llama-3.2`
/// are both `llama-3-2`. Digits stay apart as written, so `qwen3-8b` is not
/// `qwen-38b`. Meta's and NVIDIA's own name in front counts for nothing, as
/// they publish the same model with and without it.
fn key<'a>(words: impl IntoIterator<Item = &'a str>) -> String {
    let mut key = String::new();
    let mut last = '-';
    for c in words
        .into_iter()
        .flat_map(|w| w.chars().chain(['-']))
        .map(|c| {
            if c == '.' {
                '-'
            } else {
                c.to_ascii_lowercase()
            }
        })
    {
        if last.is_ascii_alphabetic() && c.is_ascii_digit() {
            key.push('-');
        }
        key.push(c);
        last = c;
    }
    for maker in ["meta-", "nvidia-"] {
        if let Some(rest) = key.strip_prefix(maker).filter(|rest| !rest.is_empty()) {
            return rest.to_string();
        }
    }
    key
}

/// `words` as Hugging Face's search finds them best: `llama3-8b` misses
/// Meta-Llama-3-8B-Instruct, `llama-3-8b` does not.
fn search_text(words: &[&str]) -> String {
    let mut words: Vec<String> = words.iter().map(|w| w.to_string()).collect();
    if let Some(family) = words.first_mut() {
        let letters = family.bytes().take_while(u8::is_ascii_alphabetic).count();
        if letters >= 3 && letters < family.len() {
            family.insert(letters, '-');
        }
    }
    words.join("-")
}

/// The words of a model's name that a clue leaves out and still names it.
#[derive(Clone, Copy, Debug, PartialEq)]
enum LeftOut {
    Nothing,
    /// That it is the instruct model.
    Instruct,
    /// Its active size (`qwen3:30b` is Qwen3-30B-A3B), or `hf`.
    Other,
}

/// How a clue with `clue`'s key names the model `repo`, with or without its
/// org (`zai-org_GLM-4.6`). `None` when it names another one.
fn names(clue: &str, repo: &str) -> Option<LeftOut> {
    let (org, name) = repo.split_once('/')?;
    let mut words = model_words(name);
    if clue == key(words.iter().copied()) || clue == key([org].into_iter().chain(words.clone())) {
        return Some(LeftOut::Nothing);
    }
    let mut left_out = LeftOut::Other;
    while let Some(last) = words.pop() {
        let last = last.to_ascii_lowercase();
        match last.as_str() {
            "instruct" | "it" | "chat" => left_out = LeftOut::Instruct,
            "hf" => {}
            active if active.starts_with('a') && is_size_word(active) => {}
            _ => return None,
        }
        if clue == key(words.iter().copied()) {
            return Some(left_out);
        }
    }
    None
}

/// The part of `/api/models` this reads, of one repo or of each search hit.
#[derive(Deserialize)]
struct Repo {
    id: String,
    #[serde(default, rename = "baseModels")]
    base_models: Option<BaseModels>,
    #[serde(default)]
    downloads: Option<u64>,
    #[serde(default)]
    pipeline_tag: Option<String>,
    #[serde(default)]
    config: Option<HfConfig>,
}

#[derive(Deserialize)]
struct BaseModels {
    #[serde(default)]
    relation: Option<String>,
    #[serde(default)]
    models: Vec<BaseModel>,
}

#[derive(Deserialize)]
struct BaseModel {
    id: String,
}

impl Repo {
    fn has_model_type(&self) -> bool {
        self.config.as_ref().is_some_and(|c| c.model_type.is_some())
    }

    /// The repo this one is a copy of: a quantization, or a re-upload under
    /// the same name. `None` for a model of its maker's own, such as a
    /// finetune. A `quantized` relation alone is not believed: Hugging Face
    /// also reports SmolLM2-360M-Instruct as one of SmolLM2-360M.
    fn copy_of(&self) -> Option<&str> {
        let base = self.base_models.as_ref()?;
        let [BaseModel { id: original }] = &base.models[..] else {
            return None;
        };
        let name = name_in(&self.id);
        let quantized = base.relation.as_deref() == Some("quantized")
            && words(name).len() > model_words(name).len();
        let same_name = key(model_words(name)) == key(model_words(name_in(original)));
        (*original != self.id && (quantized || same_name)).then_some(original.as_str())
    }
}

fn name_in(repo: &str) -> &str {
    repo.split_once('/').map_or(repo, |(_, name)| name)
}

/// Whether a repo's name says it is a copy in another format. `BF16` does
/// not: NVIDIA's originals carry it.
fn is_marked_copy(repo: &str) -> bool {
    let name = name_in(repo);
    words(name)
        .get(model_words(name).len())
        .is_some_and(|word| !word.eq_ignore_ascii_case("bf16"))
}

/// The published model `clue` (`clues`) leads to, asked of the Hugging Face at
/// `base`. `Ok(None)` when there is none, `Err` when it could not be asked.
pub(crate) async fn look_up(base: &str, clue: &str) -> Result<Option<Identity>, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(|e| e.to_string())?;
    let hub = Hub { client, base };
    let mut found = if clue.contains('/') {
        hub.original(clue).await?
    } else {
        match hub.by_name(clue).await? {
            // An equal name with no architecture behind it is no model: a
            // bare tokenizer is published as `gpt-3.5-turbo`.
            Some(repo) => hub.original(&repo).await?.filter(Repo::has_model_type),
            None => None,
        }
    };
    // A quantization that does not say of what: its name does.
    if let Some(copy) = found.as_ref().filter(|repo| is_marked_copy(&repo.id)) {
        if let Some(repo) = hub.by_name(name_in(&copy.id)).await? {
            found = hub.original(&repo).await?.or(found);
        }
    }
    Ok(found.and_then(|repo| {
        let (org, name) = repo.id.split_once('/')?;
        Some(Identity {
            org: org.to_string(),
            name: name.to_string(),
            model_type: short(repo.config.and_then(|c| c.model_type)),
            pipeline_tag: short(repo.pipeline_tag),
        })
    }))
}

struct Hub<'a> {
    client: reqwest::Client,
    base: &'a str,
}

impl Hub<'_> {
    /// The model `repo` is, or is a copy of. `None` when there is no such
    /// public repo.
    async fn original(&self, repo: &str) -> Result<Option<Repo>, String> {
        let Some(mut found) = self.repo(repo).await? else {
            return Ok(None);
        };
        for _ in 0..MAX_HOPS {
            let Some(original) = found.copy_of().and_then(repo_of) else {
                break;
            };
            match self.repo(&original).await? {
                Some(repo) => found = repo,
                None => break,
            }
        }
        // The id goes into the avatar's URL.
        Ok(Some(found).filter(|repo| repo_of(&repo.id).as_ref() == Some(&repo.id)))
    }

    async fn repo(&self, repo: &str) -> Result<Option<Repo>, String> {
        let expand = ["baseModels", "config", "pipeline_tag"].map(|field| ("expand[]", field));
        self.get(&format!("/api/models/{repo}"), &expand).await
    }

    /// The repo whose name equals `name`, or `name` without its last words
    /// back to its size (`Qwen3-8B` of `Qwen3-8B-my-build`). Copies count
    /// towards what they are copies of, and the maker of the most downloaded
    /// one is taken. Of its base and its instruct model, a name that does not
    /// say is the base model's; an Ollama tag (`llama3:70b`) is the other's.
    async fn by_name(&self, name: &str) -> Result<Option<String>, String> {
        let usual = if name.contains(':') {
            LeftOut::Instruct
        } else {
            LeftOut::Nothing
        };
        let words = model_words(name);
        let shortest = words
            .iter()
            .rposition(|w| is_size_word(w))
            .map_or(words.len(), |size| size + 1);
        for len in (shortest..=words.len()).rev().take(MAX_SEARCHES) {
            let clue = key(words[..len].iter().copied());
            let mut downloads: HashMap<String, u64> = HashMap::new();
            for hit in self.search(&search_text(&words[..len])).await? {
                // Checked, as the one taken goes into a URL.
                if let Some(model) = repo_of(hit.copy_of().unwrap_or(&hit.id)) {
                    *downloads.entry(model).or_default() += hit.downloads.unwrap_or_default();
                }
            }
            let mut equals: Vec<(u64, String, LeftOut)> = downloads
                .into_iter()
                .filter(|(repo, n)| *n >= MIN_DOWNLOADS && !is_marked_copy(repo))
                .filter_map(|(repo, n)| names(&clue, &repo).map(|left_out| (n, repo, left_out)))
                .collect();
            equals.sort_by(|a, b| (b.0, &b.1).cmp(&(a.0, &a.1)));
            let Some((_, most_downloaded, _)) = equals.first() else {
                continue;
            };
            let maker = most_downloaded.split('/').next();
            let model = equals
                .iter()
                .find(|(_, repo, left_out)| *left_out == usual && repo.split('/').next() == maker)
                .map_or(most_downloaded, |(_, repo, _)| repo);
            return Ok(Some(model.clone()));
        }
        Ok(None)
    }

    /// The first hits only: further down, a stranger's repo of the same name
    /// turns up for names the model itself does not answer to.
    async fn search(&self, name: &str) -> Result<Vec<Repo>, String> {
        let query = [
            ("search", name),
            ("sort", "downloads"),
            ("direction", "-1"),
            ("limit", "20"),
            ("expand[]", "baseModels"),
            ("expand[]", "downloads"),
        ];
        Ok(self.get("/api/models", &query).await?.unwrap_or_default())
    }

    /// `None` for what Hugging Face says it does not have, or not in public.
    async fn get<T: serde::de::DeserializeOwned>(
        &self,
        path: &str,
        query: &[(&str, &str)],
    ) -> Result<Option<T>, String> {
        let url = reqwest::Url::parse_with_params(&format!("{}{path}", self.base), query)
            .map_err(|e| e.to_string())?;
        let mut resp = self
            .client
            .get(url)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        match resp.status().as_u16() {
            200..=299 => {}
            400 | 401 | 403 | 404 => return Ok(None),
            status => return Err(format!("{path} answered {status}")),
        }
        let mut body = Vec::new();
        while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
            body.extend_from_slice(&chunk);
            if body.len() > MAX_ANSWER_BYTES {
                return Err(format!(
                    "{path} answered more than {MAX_ANSWER_BYTES} bytes"
                ));
            }
        }
        serde_json::from_slice(&body)
            .map(Some)
            .map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::super::test_server::TestServer;
    use super::*;

    #[test]
    fn clues_are_repos_first_then_names_and_never_a_path() {
        let clues = |loaded: &[&str], served| clues(loaded, served);
        assert_eq!(
            clues(
                &["/home/me/q/Qwen4-35B-A3B-NVFP4-FastQ-RHT16-Infernix.infernix"],
                "qwen4-35b-a3b"
            ),
            ["Qwen4-35B-A3B-NVFP4-FastQ-RHT16-Infernix", "qwen4-35b-a3b"]
        );
        assert_eq!(
            clues(&["nvidia/Qwen3-8B-NVFP4"], "team/alias"),
            ["nvidia/Qwen3-8B-NVFP4", "team/alias", "Qwen3-8B-NVFP4"]
        );
        assert_eq!(
            clues(
                &["/hub/models--Qwen--Qwen3-8B/snapshots/abc"],
                "Qwen/Qwen3-8B"
            ),
            ["Qwen/Qwen3-8B", "Qwen3-8B"],
            "each one once"
        );
        assert_eq!(
            clues(&["/models/Qwen3-8B/"], "/models/Qwen3-8B"),
            ["Qwen3-8B"]
        );
        for file in ["dir/secret-7b.gguf", "dir/secret-7b.infernix"] {
            assert_eq!(clues(&[file], file), ["secret-7b"], "a file is no repo");
        }
        // Ollama: a library model, `:latest` says nothing, a Hugging Face one.
        assert_eq!(clues(&[], "qwen3:8b"), ["qwen3:8b"]);
        assert_eq!(clues(&[], "phi4:latest"), ["phi4"]);
        assert_eq!(
            clues(&[], "hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M")[0],
            "unsloth/Qwen3-8B-GGUF"
        );
        // Nothing to look up: no digit but in the format, or a hash.
        for nothing in [
            "spark-local-small",
            "/models/model-Q4_K_M.gguf",
            "/models/model-00001-of-00003.gguf",
            "/blobs/sha256-6a0746a1ec1aef3e7ec53868f220ff6e389f6f8ef87a01d77c96807de94ca2aa",
            "",
            "/",
        ] {
            assert!(clues(&[], nothing).is_empty(), "{nothing}");
        }
        assert!(clues(&[], &format!("m{}", "-8b".repeat(40))).is_empty());
    }

    #[test]
    fn a_repo_is_only_what_hugging_face_would_allow_in_a_url() {
        for (id, repo) in [
            ("Qwen/Qwen3-8B", Some("Qwen/Qwen3-8B")),
            ("org/m@abc123", Some("org/m")),
            ("huggingface.co/org/m", Some("org/m")),
            ("./models/m", None),
            ("../m", None),
            ("org/..", None),
            ("org/m?x=1", None),
            ("org/m/extra", None),
            ("org/", None),
            ("org/Llama-3.1-8B", Some("org/Llama-3.1-8B")),
            ("dir/secret-7b.gguf", None),
            ("dir/secret-7b.infernix", None),
            ("dir/secret-7b.safetensors", None),
        ] {
            assert_eq!(repo_of(id).as_deref(), repo, "{id}");
        }
    }

    #[test]
    fn a_name_without_its_location_keeps_repos_and_drops_directories_and_hosts() {
        let whole = [
            "Qwen/Qwen3-32B",
            "Qwen/Qwen3-32B@refs/pr/1",
            "qwen3-8b",
            "qwen3:8b",
            "bob/llama3:8b",
            "hf.co/unsloth/Llama-3.2-3B-Instruct-GGUF:Q4_K_M",
        ];
        for id in whole {
            assert_eq!(without_location(id), id);
        }
        for (id, name) in [
            ("/home/op/models/my-7b.gguf", "my-7b.gguf"),
            ("/models/Qwen3-32B/", "Qwen3-32B"),
            ("models/my-7b.gguf", "my-7b.gguf"),
            ("~/models/my-7b", "my-7b"),
            ("../my-7b", "my-7b"),
            ("a/b/my-7b", "my-7b"),
            (r"C:\models\my-7b.gguf", "my-7b.gguf"),
            ("s3://key:secret@bucket/my-7b", "my-7b"),
            ("registry.internal:5000/team/my-7b:q4", "my-7b:q4"),
            ("registry.internal/team/my-7b:q4", "my-7b:q4"),
            (
                "/home/op/.cache/huggingface/hub/models--Qwen--Qwen3-32B/snapshots/0a1b",
                "Qwen/Qwen3-32B",
            ),
        ] {
            assert_eq!(without_location(id), name);
        }
    }

    #[test]
    fn a_name_ends_where_its_format_begins() {
        for (name, model) in [
            ("Qwen3-8B-Q4_K_M", "Qwen3-8B"),
            (
                "Mistral-7B-Instruct-v0.3.Q4_K_M",
                "Mistral-7B-Instruct-v0.3",
            ),
            ("GLM-4.6-UD-IQ1_S-00001-of-00003", "GLM-4.6"),
            ("gpt-oss-120b-MXFP4-00001-of-00003", "gpt-oss-120b"),
            ("gemma-3-27b-it.i1-Q4_K_M", "gemma-3-27b-it"),
            ("Llama-3.1-8B-Instruct-bnb-4bit", "Llama-3.1-8B-Instruct"),
            ("qwen3:30b-a3b-q8_0", "qwen3-30b-a3b"),
            ("SmolLM2-360M-Instruct-q4f16_1-MLC", "SmolLM2-360M-Instruct"),
            ("Kimi-K2-Instruct-0905", "Kimi-K2-Instruct-0905"),
            ("DeepSeek-R1-0528-Qwen3-8B", "DeepSeek-R1-0528-Qwen3-8B"),
        ] {
            assert_eq!(model_words(name).join("-"), model, "{name}");
        }
        for size in ["35B", "A3B", "1.1B", "360M", "E4B", "8x7B"] {
            assert!(is_size_word(size), "{size}");
        }
        for other in ["Instruct", "v0.3", "K2", "2506", "It", "b", "128K", "infb"] {
            assert!(!is_size_word(other), "{other}");
        }
    }

    #[test]
    fn a_clue_names_a_model_by_equality_only() {
        let named = |clue: &str, repo: &str| names(&key(model_words(clue)), repo);
        for (clue, repo) in [
            ("qwen3:8b", "Qwen/Qwen3-8B"),
            ("llama-3.1-8b-instruct", "meta-llama/Llama-3.1-8B-Instruct"),
            (
                "Meta-Llama-3.1-8B-Instruct",
                "meta-llama/Llama-3.1-8B-Instruct",
            ),
            ("zai-org_GLM-4.6V", "zai-org/GLM-4.6V"),
            (
                "nemotron-3-nano-30b-a3b",
                "nvidia/NVIDIA-Nemotron-3-Nano-30B-A3B-BF16",
            ),
        ] {
            assert_eq!(named(clue, repo), Some(LeftOut::Nothing), "{clue}");
        }
        for (clue, repo, left_out) in [
            ("gemma3:27b", "google/gemma-3-27b-it", LeftOut::Instruct),
            (
                "llama2:7b",
                "meta-llama/Llama-2-7b-chat-hf",
                LeftOut::Instruct,
            ),
            ("qwen3:30b", "Qwen/Qwen3-30B-A3B", LeftOut::Other),
        ] {
            assert_eq!(named(clue, repo), Some(left_out), "{clue}");
        }
        for (clue, repo) in [
            ("qwen3-8b", "Qwen/Qwen3-8B-Base"),
            ("qwen3-8b", "Qwen/Qwen3-VL-8B-Instruct"),
            ("qwen-38b", "Qwen/Qwen3-8B"),
            ("qwen3-8b-instruct", "Qwen/Qwen3-8B"),
            ("kimi-k2-instruct", "moonshotai/Kimi-K2-Instruct-0905"),
            ("deepseek-r1:8b", "deepseek-ai/DeepSeek-R1-Distill-Llama-8B"),
        ] {
            assert_eq!(named(clue, repo), None, "{clue}");
        }
    }

    /// A Hugging Face holding `repos`, `(id, relation, base, downloads)`. A
    /// search answers all of them, so what is taken is the lookup's choice.
    async fn hub(repos: &'static [(&str, &str, &str, u64)]) -> TestServer {
        TestServer::start(move |request| {
            let json = |&(id, relation, base, downloads): &(&str, &str, &str, u64)| {
                let base = (!base.is_empty()).then(|| serde_json::json!({ "id": base }));
                serde_json::json!({
                    "id": id,
                    "downloads": downloads,
                    "baseModels": {"relation": relation, "models": Vec::from_iter(base)},
                    "config": {"model_type": "m"},
                })
            };
            let path = request.path.split('?').next().unwrap_or_default();
            if path == "/api/models" {
                let hits: Vec<_> = repos.iter().map(json).collect();
                return (200, serde_json::json!(hits).to_string());
            }
            match repos
                .iter()
                .find(|repo| path.strip_prefix("/api/models/") == Some(repo.0))
            {
                Some(repo) => (200, json(repo).to_string()),
                None => (401, String::new()),
            }
        })
        .await
    }

    const REPOS: &[(&str, &str, &str, u64)] = &[
        ("Qwen/Qwen3-8B", "finetune", "Qwen/Qwen3-8B-Base", 4000),
        ("Qwen/Qwen3-8B-Base", "", "", 1000),
        ("nvidia/Qwen3-8B-NVFP4", "quantized", "Qwen/Qwen3-8B", 500),
        ("old/Qwen3-8B-AWQ", "", "", 9000),
        (
            "copy/Qwen3-8B-GGUF",
            "quantized",
            "nvidia/Qwen3-8B-NVFP4",
            10,
        ),
        ("stranger/my-model-7b", "", "", 3),
        ("Hermes/Hermes-4-14B", "finetune", "Qwen/Qwen3-14B", 700),
        (
            "meta-llama/Llama-3.1-8B-Instruct",
            "finetune",
            "meta-llama/Llama-3.1-8B",
            900,
        ),
        ("meta-llama/Llama-3.1-8B", "", "", 950),
        (
            "unsloth/Meta-Llama-3.1-8B-Instruct",
            "finetune",
            "meta-llama/Llama-3.1-8B-Instruct",
            40,
        ),
        (
            "SmolLM/SmolLM2-360M-Instruct",
            "quantized",
            "SmolLM/SmolLM2-360M",
            200,
        ),
        ("loop/A-1B-Q4", "quantized", "loop/A-1B-Q8", 0),
        ("loop/A-1B-Q8", "quantized", "loop/A-1B-Q4", 0),
        ("bad/B-2B-GGUF", "quantized", "bad/../../x", 0),
        ("../C-3B", "", "", 5000),
        ("bad/C-3B-GGUF", "quantized", "../C-3B", 5000),
    ];

    #[tokio::test]
    async fn a_clue_leads_to_the_model_it_is_a_copy_of() {
        let server = hub(REPOS).await;
        for (clue, model) in [
            ("Qwen/Qwen3-8B", Some("Qwen/Qwen3-8B")),
            ("nvidia/Qwen3-8B-NVFP4", Some("Qwen/Qwen3-8B")),
            ("copy/Qwen3-8B-GGUF", Some("Qwen/Qwen3-8B")),
            // It does not say what it is a quantization of.
            ("old/Qwen3-8B-AWQ", Some("Qwen/Qwen3-8B")),
            // A re-upload under the same name is a copy, a finetune is not.
            (
                "unsloth/Meta-Llama-3.1-8B-Instruct",
                Some("meta-llama/Llama-3.1-8B-Instruct"),
            ),
            ("Hermes/Hermes-4-14B", Some("Hermes/Hermes-4-14B")),
            // Said to be quantized, but its name says nothing of it.
            (
                "SmolLM/SmolLM2-360M-Instruct",
                Some("SmolLM/SmolLM2-360M-Instruct"),
            ),
            ("team/alias", None),
            // By name.
            ("qwen3-8b", Some("Qwen/Qwen3-8B")),
            ("Qwen3-8B-my-own-build", Some("Qwen/Qwen3-8B")),
            ("Hermes-4-14B-Q4_K_M", Some("Hermes/Hermes-4-14B")),
            ("Llama-3.1-8B-Q4_K_M", Some("meta-llama/Llama-3.1-8B")),
            ("llama3.1:8b", Some("meta-llama/Llama-3.1-8B-Instruct")),
            ("qwen3-9b", None),
            ("my-model-7b", None),
            ("C-3B", None),
        ] {
            let found = look_up(&server.url, clue).await.expect(clue);
            let found = found.map(|m| format!("{}/{}", m.org, m.name));
            assert_eq!(found.as_deref(), model, "{clue}");
        }
        // Copies of each other, and a copy of what is no repo: both end.
        for clue in ["loop/A-1B-Q4", "bad/B-2B-GGUF"] {
            assert!(look_up(&server.url, clue).await.is_ok(), "{clue}");
        }
        for request in server.requests() {
            // `..` in a URL would have led out of here.
            assert!(request.path.starts_with("/api/models"), "{}", request.path);
        }
    }

    /// Both go into every snapshot, whatever a repo's owner wrote there.
    #[tokio::test]
    async fn an_overlong_architecture_or_task_is_left_out() {
        let server = TestServer::start(|_| {
            let long = "x".repeat(10_000);
            let repo = serde_json::json!({
                "id": "org/m", "pipeline_tag": long, "config": {"model_type": long},
            });
            (200, repo.to_string())
        })
        .await;
        let found = look_up(&server.url, "org/m").await.unwrap().expect("m");
        assert_eq!((found.model_type, found.pipeline_tag), (None, None));
    }

    /// What is typed as a name reaches Hugging Face as one search word.
    #[tokio::test]
    async fn a_name_is_encoded_in_the_query() {
        let server = TestServer::start(|_| (200, "[]".into())).await;
        let clue = clues(&[], "a&limit=9#8b").remove(0);
        assert_eq!(look_up(&server.url, &clue).await, Ok(None));
        let path = &server.requests()[0].path;
        assert!(
            path.starts_with("/api/models?search=a%26limit%3D9%238b&"),
            "{path}"
        );
    }

    /// A failure is not taken for an answer: it is asked again later.
    #[tokio::test]
    async fn what_could_not_be_asked_is_an_error() {
        for (status, body) in [
            (429, String::new()),
            (503, String::new()),
            (200, "<html>portal</html>".into()),
            (200, format!("[{}]", " ".repeat(MAX_ANSWER_BYTES))),
        ] {
            let server = TestServer::start(move |_| (status, body.clone())).await;
            assert!(look_up(&server.url, "qwen3-8b").await.is_err(), "{status}");
        }
    }
}
