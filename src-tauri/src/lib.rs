use futures_util::future::join_all;
use reqwest::Client;
use serde::Serialize;
use serde_json::Value;
use std::time::Duration;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Game {
    app_id: u64,
    name: String,
    header_image: Option<String>,
    background_image: Option<String>,
    tiny_image: Option<String>,
    short_description: Option<String>,
    metascore: Option<String>,
    developers: Vec<String>,
    genres: Vec<String>,
    store_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SteamNewsItem {
    app_id: u64,
    gid: String,
    title: String,
    feed_label: String,
    date: i64,
    url: String,
}

fn http_client() -> Result<Client, String> {
    Client::builder()
        .user_agent("DeadSteam/0.1 (Steam Store game discovery)")
        .timeout(Duration::from_secs(18))
        .build()
        .map_err(|_| "Could not prepare a connection to the Steam Store.".to_string())
}

fn normalize_country_code(country_code: Option<String>) -> String {
    let candidate = country_code.unwrap_or_default().trim().to_ascii_uppercase();
    if candidate.len() == 2 && candidate.bytes().all(|byte| byte.is_ascii_alphabetic()) {
        candidate
    } else {
        "US".to_string()
    }
}

fn text(value: Option<&Value>) -> Option<String> {
    value.and_then(Value::as_str).map(str::to_owned)
}

fn text_array(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default()
}

fn app_details_url(app_id: u64, country: &str) -> String {
    format!(
        "https://store.steampowered.com/api/appdetails?appids={app_id}&cc={country}&l=english"
    )
}

async fn get_json(client: &Client, url: &str) -> Result<Value, String> {
    client
        .get(url)
        .send()
        .await
        .map_err(|_| "Steam Store could not be reached. Check your connection and try again.".to_string())?
        .error_for_status()
        .map_err(|_| "Steam Store returned an error. Try again in a moment.".to_string())?
        .json::<Value>()
        .await
        .map_err(|_| "Steam Store returned unreadable game data.".to_string())
}

fn parse_details(app_id: u64, response: &Value) -> Option<Game> {
    let id_key = app_id.to_string();
    let entry = response.get(id_key.as_str())?;
    if entry.get("success").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    let data = entry.get("data")?;
    let developers = text_array(data.get("developers"));
    let genres = data
        .get("genres")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| text(item.get("description")))
                .collect()
        })
        .unwrap_or_default();

    Some(Game {
        app_id,
        name: text(data.get("name")).unwrap_or_else(|| "Unknown game".to_string()),
        header_image: text(data.get("header_image")),
        background_image: text(data.get("background_raw")).or_else(|| text(data.get("background"))),
        tiny_image: None,
        short_description: text(data.get("short_description")),
        metascore: text(data.get("metacritic").and_then(|value| value.get("score"))),
        developers,
        genres,
        store_url: format!("https://store.steampowered.com/app/{app_id}/"),
    })
}

fn parse_search_item(item: &Value) -> Option<Game> {
    let app_id = item.get("id")?.as_u64()?;
    let name = text(item.get("name"))?;
    let tiny_image = text(item.get("tiny_image"));
    Some(Game {
        app_id,
        name,
        header_image: tiny_image.clone(),
        background_image: None,
        tiny_image,
        short_description: None,
        metascore: text(item.get("metascore")).filter(|value| !value.is_empty()),
        developers: Vec::new(),
        genres: Vec::new(),
        store_url: format!("https://store.steampowered.com/app/{app_id}/"),
    })
}

async fn fetch_game_details(client: &Client, app_id: u64, country: &str) -> Option<Game> {
    let response = get_json(client, &app_details_url(app_id, country)).await.ok()?;
    parse_details(app_id, &response)
}

async fn fetch_game_news(client: &Client, app_id: u64) -> Result<Vec<SteamNewsItem>, String> {
    let url = format!(
        "https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid={app_id}&count=3&maxlength=280&feeds=steam_community_announcements"
    );
    let response = get_json(client, &url).await?;
    let items = response
        .get("appnews")
        .and_then(|news| news.get("newsitems"))
        .and_then(Value::as_array)
        .ok_or_else(|| "Steam did not return game news.".to_string())?;

    Ok(items
        .iter()
        .filter_map(|item| {
            Some(SteamNewsItem {
                app_id,
                gid: text(item.get("gid"))?,
                title: text(item.get("title"))?,
                feed_label: text(item.get("feedlabel")).unwrap_or_else(|| "Steam News".to_string()),
                date: item.get("date")?.as_i64()?,
                url: text(item.get("url"))?,
            })
        })
        .collect())
}

const FEATURED_APP_IDS: [u64; 11] = [
    1144200, // Ready or Not
    4115450, // Phantom Blade Zero
    2417610, // METAL GEAR SOLID Delta: Snake Eater
    287700,  // METAL GEAR SOLID V: The Phantom Pain
    4435490, // Call of Duty: Modern Warfare 4
    1091500, // Cyberpunk 2077
    1245620, // ELDEN RING
    1086940, // Baldur's Gate 3
    553850,  // HELLDIVERS 2
    2358720, // Black Myth: Wukong
    1174180, // Red Dead Redemption 2
];

#[tauri::command]
async fn get_featured_games(country_code: Option<String>) -> Result<Vec<Game>, String> {
    let country = normalize_country_code(country_code);
    let client = http_client()?;
    let requests = FEATURED_APP_IDS
        .iter()
        .map(|app_id| fetch_game_details(&client, *app_id, &country));
    let details = join_all(requests).await;
    let games: Vec<Game> = details.into_iter().flatten().collect();
    if games.is_empty() {
        return Err("Steam Store did not return game details. Try again shortly.".to_string());
    }
    Ok(games)
}

#[tauri::command]
async fn search_games(query: String, country_code: Option<String>) -> Result<Vec<Game>, String> {
    let query = query.trim();
    if query.chars().count() < 2 {
        return Ok(Vec::new());
    }

    let country = normalize_country_code(country_code);
    let encoded_query = urlencoding::encode(query);
    let url = format!(
        "https://store.steampowered.com/api/storesearch/?term={encoded_query}&l=english&cc={country}"
    );
    let client = http_client()?;
    let response = get_json(&client, &url).await?;
    let items = response
        .get("items")
        .and_then(Value::as_array)
        .ok_or_else(|| "Steam Store returned an unexpected search response.".to_string())?;
    let results: Vec<Game> = items
        .iter()
        .filter_map(parse_search_item)
        .take(12)
        .collect();
    let details = join_all(
        results
            .iter()
            .map(|game| fetch_game_details(&client, game.app_id, &country)),
    )
    .await;

    Ok(results
        .into_iter()
        .zip(details)
        .map(|(search_result, detailed_result)| detailed_result.unwrap_or(search_result))
        .collect())
}

#[tauri::command]
async fn get_game_details(app_id: u64, country_code: Option<String>) -> Result<Game, String> {
    let country = normalize_country_code(country_code);
    let client = http_client()?;
    let url = app_details_url(app_id, &country);
    let response = get_json(&client, &url).await?;
    parse_details(app_id, &response)
        .ok_or_else(|| "Steam Store could not find details for this game.".to_string())
}

#[tauri::command]
async fn get_game_news(app_ids: Vec<u64>) -> Result<Vec<SteamNewsItem>, String> {
    let client = http_client()?;
    let mut unique_ids = app_ids;
    unique_ids.sort_unstable();
    unique_ids.dedup();
    let results = join_all(unique_ids.iter().take(4).map(|app_id| fetch_game_news(&client, *app_id))).await;
    let news: Vec<SteamNewsItem> = results.into_iter().filter_map(Result::ok).flatten().collect();
    let mut news = news;
    news.sort_by(|a, b| b.date.cmp(&a.date));
    Ok(news.into_iter().take(6).collect())
}

#[tauri::command]
fn open_store_page(app: tauri::AppHandle, app_id: u64) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;

    let url = format!("https://store.steampowered.com/app/{app_id}/");
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|_| "Could not open the Steam Store page.".to_string())
}

#[tauri::command]
fn launch_game(app: tauri::AppHandle, app_id: u64) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;

    let url = format!("steam://run/{app_id}");
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|_| "Could not launch through Steam. Check that Steam is installed.".to_string())
}

#[tauri::command]
fn open_news_item(app: tauri::AppHandle, url: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;

    let parsed = reqwest::Url::parse(&url).map_err(|_| "This Steam news link is invalid.".to_string())?;
    let host = parsed.host_str().unwrap_or_default();
    let is_steam_news_host = host == "steamstore-a.akamaihd.net"
        || host == "store.steampowered.com"
        || host == "steamcommunity.com";
    if parsed.scheme() != "https" || !is_steam_news_host {
        return Err("Only Steam news links can be opened here.".to_string());
    }

    app.opener()
        .open_url(parsed.to_string(), None::<&str>)
        .map_err(|_| "Could not open this Steam news item.".to_string())
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            get_featured_games,
            search_games,
            get_game_details,
            get_game_news,
            open_store_page,
            launch_game,
            open_news_item
        ])
        .run(tauri::generate_context!())
        .expect("error while running DeadSteam");
}
