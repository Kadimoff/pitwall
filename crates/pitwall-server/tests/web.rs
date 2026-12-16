//! The board built into the binary (S-82): served when the web folder is not
//! there; a folder that is there wins.

use pitwall_server::Config;
use tokio::net::TcpListener;

async fn start(web_dir: Option<std::path::PathBuf>) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let config = Config { web_dir, default_cwd: std::env::temp_dir(), mcp: None, board: None };
    tokio::spawn(pitwall_server::serve(listener, config, std::future::pending()));
    format!("http://127.0.0.1:{port}")
}

/// Status, content type, cache control and body.
async fn get(url: &str) -> (u16, String, String, String) {
    let response = reqwest::get(url).await.unwrap();
    let header = |name| response.headers().get(name).map(|v| v.to_str().unwrap().to_owned()).unwrap_or_default();
    let (kind, cache) = (header("content-type"), header("cache-control"));
    (response.status().as_u16(), kind, cache, response.text().await.unwrap())
}

#[tokio::test]
async fn a_missing_folder_serves_the_board_built_in() {
    if !pitwall_server::web::built_in() {
        eprintln!("skipped: this build has no board in it (web/dist was not built)");
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let base = start(Some(dir.path().join("web/dist"))).await;

    let (status, kind, cache, page) = get(&format!("{base}/")).await;
    assert_eq!(status, 200);
    assert_eq!(kind, "text/html; charset=utf-8");
    assert_eq!(cache, "no-cache");
    assert!(page.contains(r#"<div id="root">"#), "{page}");

    // The script the page names, by its content-hashed name.
    let script = page.split('"').find(|part| part.starts_with("/assets/") && part.ends_with(".js")).expect("a script in the page");
    let (status, kind, cache, body) = get(&format!("{base}{script}")).await;
    assert_eq!(status, 200);
    assert_eq!(kind, "text/javascript; charset=utf-8");
    assert_eq!(cache, "public, max-age=31536000, immutable");
    assert!(body.len() > 1000);

    assert_eq!(get(&format!("{base}/assets/nope.js")).await.0, 404);
    assert_eq!(get(&format!("{base}/index.html/..%2F..%2FCargo.toml")).await.0, 404);
    let post = reqwest::Client::new().post(format!("{base}/")).send().await.unwrap();
    assert_eq!(post.status().as_u16(), 404);
}

#[tokio::test]
async fn a_folder_that_is_there_wins() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("index.html"), "<p>from the folder</p>").unwrap();
    let base = start(Some(dir.path().to_path_buf())).await;
    let (status, _, _, page) = get(&format!("{base}/")).await;
    assert_eq!(status, 200);
    assert_eq!(page, "<p>from the folder</p>");
}

#[tokio::test]
async fn no_web_dir_serves_no_board() {
    let base = start(None).await;
    assert_eq!(get(&format!("{base}/")).await.0, 404);
}
