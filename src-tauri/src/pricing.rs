//! Estimated cost at API list prices, from LiteLLM's public price list
//! (github.com/BerriAI/litellm, `model_prices_and_context_window.json`, MIT),
//! the same source ccusage uses. A trimmed copy ships with Noai
//! (`model-prices.json`), so estimates work offline; once a day, when online,
//! a fresh copy replaces it in the app data folder. Only the price list is
//! downloaded: nothing about you or your usage is sent.
//!
//! These are estimates for tokens your agents reported. On a subscription
//! (Claude Pro/Max, ChatGPT, Gemini sign-in) you don't pay them; they show
//! what the same use would cost on the API.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::BTreeMap,
    path::PathBuf,
    sync::{Mutex, OnceLock},
};

pub const SOURCE: &str =
    "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";
const BUNDLED: &str = include_str!("model-prices.json");
const REFRESH_SECONDS: u64 = 86_400;
/// After a failed download (offline, say), wait this long before trying again.
const RETRY_SECONDS: u64 = 3_600;

/// USD per million tokens.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Rates {
    #[serde(rename = "i")]
    pub input: f64,
    #[serde(rename = "o")]
    pub output: f64,
    /// Cached input read; missing means it costs the same as input.
    #[serde(rename = "cr", default, skip_serializing_if = "Option::is_none")]
    pub cache_read: Option<f64>,
    /// Input written to the cache; missing means it costs the same as input.
    #[serde(rename = "cw", default, skip_serializing_if = "Option::is_none")]
    pub cache_write: Option<f64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Price {
    #[serde(flatten)]
    pub rates: Rates,
    /// Long-context pricing: a request whose input is over `above` tokens is
    /// billed at these rates throughout (how Anthropic and Google bill it).
    /// The cost itself is worked out in `src/js/core/pricing.js`.
    #[serde(rename = "t", default, skip_serializing_if = "Option::is_none")]
    pub tier: Option<Tier>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Tier {
    pub above: u64,
    #[serde(flatten)]
    pub rates: Rates,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct PriceList {
    /// When the list was taken from LiteLLM (Unix seconds).
    pub fetched: u64,
    pub models: BTreeMap<String, Price>,
}

/// Providers whose models Noai's agents use. Per-region Bedrock copies are dropped.
const PROVIDERS: &[&str] = &[
    "anthropic",
    "openai",
    "gemini",
    "xai",
    "mistral",
    "codestral",
    "deepseek",
    "moonshot",
    "dashscope",
    "zai",
    "minimax",
    "bedrock",
    "bedrock_converse",
];

/// Trims LiteLLM's full list (several MB) to the chat models and fields Noai uses.
pub fn compact(full: &Value, fetched: u64) -> PriceList {
    // Per million, rounded to drop float noise (3e-7 × 1e6 = 0.29999…).
    let per_million =
        |entry: &Value, key: &str| entry[key].as_f64().map(|v| (v * 1e12).round() / 1e6);
    let rates = |entry: &Value, suffix: &str| -> Option<Rates> {
        Some(Rates {
            input: per_million(entry, &format!("input_cost_per_token{suffix}"))?,
            output: per_million(entry, &format!("output_cost_per_token{suffix}"))?,
            cache_read: per_million(entry, &format!("cache_read_input_token_cost{suffix}")),
            cache_write: per_million(entry, &format!("cache_creation_input_token_cost{suffix}")),
        })
    };
    let mut models = BTreeMap::new();
    for (name, entry) in full.as_object().into_iter().flatten() {
        let provider = entry["litellm_provider"].as_str().unwrap_or("");
        let mode = entry["mode"].as_str().unwrap_or("");
        if !PROVIDERS.contains(&provider) || !matches!(mode, "chat" | "responses") {
            continue;
        }
        // "bedrock/us-east-1/…" repeats the same model per region.
        if name.starts_with("bedrock/") && name.matches('/').count() > 1 {
            continue;
        }
        let Some(base) = rates(entry, "") else {
            continue;
        };
        let tier = [200_000u64, 272_000, 128_000]
            .into_iter()
            .find_map(|above| {
                let rates = rates(entry, &format!("_above_{}k_tokens", above / 1000))?;
                Some(Tier { above, rates })
            });
        models.insert(name.to_lowercase(), Price { rates: base, tier });
    }
    PriceList { fetched, models }
}

/// Names a model may be listed under: as given, then without the decorations
/// agents and clouds add (provider or region prefixes, dates, Bedrock versions,
/// Claude's `[1m]`), each also under the agent's own provider prefixes.
fn candidates(model: &str, prefixes: &[&str]) -> Vec<String> {
    let mut name = model.trim().to_lowercase();
    if let Some(stripped) = name.strip_suffix("[1m]") {
        name = stripped.to_owned();
    }
    let mut forms = vec![name.clone()];
    let mut bare = name.clone();
    loop {
        let before = bare.clone();
        for prefix in [
            "models/",
            "anthropic/",
            "openai/",
            "google/",
            "gemini/",
            "vertex_ai/",
            "bedrock/",
            "us.",
            "eu.",
            "apac.",
            "jp.",
            "au.",
            "global.",
            "us-gov.",
            "anthropic.",
        ] {
            if let Some(rest) = bare.strip_prefix(prefix) {
                bare = rest.to_owned();
            }
        }
        if bare == before {
            break;
        }
    }
    forms.push(bare.clone());
    // "-v1:0" / "-v2:0" (Bedrock), then "-20250929" / "@20250929" (dates).
    let mut trimmed = bare.clone();
    if let Some(at) = trimmed.rfind("-v") {
        if trimmed[at + 2..]
            .chars()
            .all(|c| c.is_ascii_digit() || c == ':')
        {
            trimmed.truncate(at);
        }
    }
    forms.push(trimmed.clone());
    if let Some(at) = trimmed.rfind(['-', '@']) {
        let tail = &trimmed[at + 1..];
        if tail.len() == 8 && tail.chars().all(|c| c.is_ascii_digit()) {
            forms.push(trimmed[..at].to_owned());
        }
    }
    let mut all = Vec::new();
    for form in forms {
        for prefix in prefixes {
            all.push(format!("{prefix}{form}"));
        }
        all.push(form);
    }
    all.dedup();
    all
}

impl PriceList {
    /// The price of `model`, trying each of its names, then the longest listed
    /// model it extends (`gpt-5.1-codex-max-high` → `gpt-5.1-codex-max`).
    pub fn find(&self, model: &str, prefixes: &[&str]) -> Option<(String, Price)> {
        let names = candidates(model, prefixes);
        for name in &names {
            if let Some(price) = self.models.get(name) {
                return Some((name.clone(), *price));
            }
        }
        names
            .iter()
            .filter_map(|name| {
                self.models
                    .iter()
                    .filter(|(key, _)| {
                        key.len() >= 5
                            && name.len() > key.len()
                            && name.starts_with(key.as_str())
                            && name.as_bytes()[key.len()] == b'-'
                    })
                    .max_by_key(|(key, _)| key.len())
            })
            .max_by_key(|(key, _)| key.len())
            .map(|(key, price)| (key.clone(), *price))
    }
}

fn cache_path() -> Option<PathBuf> {
    crate::platform::app_data_dir()
        .ok()
        .map(|dir| dir.join("model-prices.json"))
}

struct State {
    list: PriceList,
    tried: u64,
}

fn state() -> &'static Mutex<State> {
    static STATE: OnceLock<Mutex<State>> = OnceLock::new();
    STATE.get_or_init(|| {
        let bundled: PriceList = serde_json::from_str(BUNDLED).unwrap_or_default();
        let saved = cache_path()
            .and_then(|path| std::fs::read(path).ok())
            .and_then(|bytes| serde_json::from_slice::<PriceList>(&bytes).ok())
            .filter(|saved| saved.fetched > bundled.fetched && !saved.models.is_empty());
        Mutex::new(State {
            list: saved.unwrap_or(bundled),
            tried: 0,
        })
    })
}

async fn download() -> Result<PriceList, String> {
    let client = reqwest::Client::builder()
        .user_agent("Noai-prices")
        .https_only(true)
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|error| error.to_string())?;
    let full: Value = client
        .get(SOURCE)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|error| error.to_string())?
        .json()
        .await
        .map_err(|error| error.to_string())?;
    let list = compact(&full, crate::scheduler::now_epoch());
    if list.models.len() < 50 {
        return Err("The price list looks incomplete".into());
    }
    Ok(list)
}

/// Fetches a fresh list when the one in use is a day old (at most hourly after a failure).
async fn refresh_if_old() {
    let now = crate::scheduler::now_epoch();
    {
        let mut state = state().lock().unwrap();
        if now.saturating_sub(state.list.fetched) < REFRESH_SECONDS
            || now.saturating_sub(state.tried) < RETRY_SECONDS
        {
            return;
        }
        state.tried = now;
    }
    if let Ok(list) = download().await {
        if let (Some(path), Ok(bytes)) = (cache_path(), serde_json::to_vec(&list)) {
            let partial = path.with_extension("json.partial");
            if std::fs::write(&partial, bytes).is_ok() {
                let _ = std::fs::rename(&partial, &path);
            }
        }
        state().lock().unwrap().list = list;
    }
}

/// Model names that say they run on this computer (`ollama/qwen3`, through Pi or OpenCode).
fn runs_locally(model: &str) -> bool {
    let model = model.trim().to_lowercase();
    [
        "ollama/",
        "ollama_chat/",
        "lmstudio/",
        "lm_studio/",
        "llamacpp/",
        "llama.cpp/",
    ]
    .iter()
    .any(|prefix| model.starts_with(prefix))
}

#[derive(Deserialize)]
pub struct ModelRef {
    harness: String,
    model: String,
}

/// What a model costs, for the Dashboard's estimates.
#[derive(Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum ModelPrice {
    /// USD per million tokens, from the price list entry `listed`.
    Priced { listed: String, price: Price },
    /// Runs on this computer.
    Free,
    /// Not in the price list (or the agent didn't say which model).
    Unknown,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Prices {
    /// Keyed `harness/model`.
    models: BTreeMap<String, ModelPrice>,
    fetched: u64,
    source: &'static str,
}

/// Prices for the models the Dashboard shows. Refreshes the list first when it's a day old.
#[tauri::command]
pub async fn get_model_prices(models: Vec<ModelRef>) -> Prices {
    refresh_if_old().await;
    let state = state().lock().unwrap();
    let mut out = BTreeMap::new();
    for item in models.into_iter().take(2000) {
        let harness = crate::harness::get(&item.harness);
        let price = if harness.is_some_and(|harness| harness.models_run_locally())
            || runs_locally(&item.model)
        {
            ModelPrice::Free
        } else if item.model.trim().is_empty() {
            ModelPrice::Unknown
        } else {
            let prefixes = harness.map_or(&[][..], |harness| harness.price_prefixes());
            match state.list.find(&item.model, prefixes) {
                Some((listed, price)) => ModelPrice::Priced { listed, price },
                None => ModelPrice::Unknown,
            }
        };
        out.insert(format!("{}/{}", item.harness, item.model), price);
    }
    Prices {
        models: out,
        fetched: state.list.fetched,
        source: "LiteLLM",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bundled() -> PriceList {
        serde_json::from_str(BUNDLED).unwrap()
    }

    #[test]
    fn the_bundled_list_prices_the_models_agents_report() {
        let list = bundled();
        assert!(list.models.len() > 300, "{} models", list.models.len());
        for (model, prefixes) in [
            ("claude-sonnet-4-5-20250929", &[][..]),
            ("claude-opus-4-5[1m]", &[]),
            ("us.anthropic.claude-sonnet-4-5-20250929-v1:0", &[]),
            ("gpt-5-codex", &[]),
            ("gpt-5", &[]),
            ("gemini-2.5-pro", &["gemini/"][..]),
            ("models/gemini-2.5-flash", &["gemini/"]),
            ("claude-opus-5-5", &[]),
            ("gpt-6.2-astra", &[]),
            ("gemini-3.8-flash", &["gemini/"]),
        ] {
            assert!(list.find(model, prefixes).is_some(), "{model} has no price");
        }
        assert!(list.find("my-own-finetune", &[]).is_none());
        assert!(runs_locally("ollama/qwen3:0.6b-32k") && !runs_locally("qwen3-coder-plus"));
    }

    #[test]
    fn names_are_matched_without_dates_regions_or_versions() {
        let price = Price {
            rates: Rates::default(),
            tier: None,
        };
        let list = PriceList {
            fetched: 0,
            models: [
                ("claude-sonnet-4-5", price),
                ("xai/grok-4", price),
                ("gpt-5.1-codex-max", price),
            ]
            .into_iter()
            .map(|(k, v)| (k.to_owned(), v))
            .collect(),
        };
        assert_eq!(
            list.find("claude-sonnet-4-5-20250929", &[]).unwrap().0,
            "claude-sonnet-4-5"
        );
        assert_eq!(
            list.find("global.anthropic.claude-sonnet-4-5-20250929-v1:0", &[])
                .unwrap()
                .0,
            "claude-sonnet-4-5"
        );
        assert_eq!(list.find("grok-4", &["xai/"]).unwrap().0, "xai/grok-4");
        assert_eq!(
            list.find("gpt-5.1-codex-max-high", &[]).unwrap().0,
            "gpt-5.1-codex-max"
        );
        assert!(
            list.find("gpt-5.1", &[]).is_none(),
            "a shorter name doesn't borrow a longer one's price"
        );
    }

    /// Rebuilds the bundled `model-prices.json` from LiteLLM (`npm run prices:update`).
    #[tokio::test]
    #[ignore]
    async fn update_bundled_prices() {
        let list = download().await.unwrap();
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/model-prices.json");
        let mut text = serde_json::to_string(&list).unwrap();
        text.push('\n');
        std::fs::write(path, text).unwrap();
        println!("{} models", list.models.len());
    }
}
