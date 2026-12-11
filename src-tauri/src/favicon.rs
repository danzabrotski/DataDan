//! A site's own icon, for an icon address that turns out to be a web page:
//! people often paste their app's or company's address instead of an image's.
//!
//! The page's `<link rel="icon">` and `rel="apple-touch-icon"` are tried
//! first, the largest raster, then SVG; then `/favicon.ico` at the origin.
//! Every candidate goes through the same download limits and checks as any
//! icon address ([`crate::icons`]).

use std::sync::LazyLock;
use std::time::{Duration, Instant};

use regex::Regex;

use crate::error::{AppError, ErrorKind};
use crate::icons::{self, FetchLimits, Fetched, PreparedIcon};

/// At most this many candidates are downloaded, `/favicon.ico` included.
const MAX_CANDIDATES: usize = 5;
/// The size assumed for an `apple-touch-icon` without `sizes` (what iOS asks for).
const APPLE_TOUCH_SIZE: u32 = 180;

static LINK: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?is)<link\b([^>]*)>").expect("link regex"));
static BASE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?is)<base\b([^>]*)>").expect("base regex"));
static ATTR: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)([a-z][a-z0-9:_-]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?"#).expect("attribute regex")
});
static SIZE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^(\d{1,5})x(\d{1,5})$").expect("size regex"));

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    /// The largest side from `sizes`; 0 when unknown.
    Raster(u32),
    Svg,
}

fn attributes(tag: &str) -> Vec<(String, String)> {
    ATTR.captures_iter(tag)
        .map(|c| {
            let name = c[1].to_ascii_lowercase();
            let value = c.get(2).or(c.get(3)).or(c.get(4)).map(|m| m.as_str()).unwrap_or("");
            (name, decode_entities(value.trim()))
        })
        .collect()
}

/// The few entities that show up in `href`s.
fn decode_entities(value: &str) -> String {
    value.replace("&amp;", "&").replace("&#38;", "&").replace("&quot;", "\"").replace("&#39;", "'")
}

fn attr<'a>(attrs: &'a [(String, String)], name: &str) -> Option<&'a str> {
    attrs.iter().find(|(n, _)| n == name).map(|(_, v)| v.as_str())
}

fn kind_of(rel: &[String], attrs: &[(String, String)], url: &reqwest::Url) -> Kind {
    let ty = attr(attrs, "type").unwrap_or("").to_ascii_lowercase();
    let sizes = attr(attrs, "sizes").unwrap_or("").to_ascii_lowercase();
    if ty.contains("svg") || url.path().to_ascii_lowercase().ends_with(".svg") || sizes.split_whitespace().any(|s| s == "any") {
        return Kind::Svg;
    }
    let largest = sizes
        .split_whitespace()
        .filter_map(|s| SIZE.captures(s))
        .filter_map(|c| Some(c[1].parse::<u32>().ok()?.max(c[2].parse::<u32>().ok()?)))
        .max();
    let apple = rel.iter().any(|r| r.starts_with("apple-touch-icon"));
    Kind::Raster(largest.unwrap_or(if apple { APPLE_TOUCH_SIZE } else { 0 }))
}

/// The icons a page names, best first, then `/favicon.ico` at the origin;
/// only http and https addresses, each once, at most [`MAX_CANDIDATES`].
pub fn candidates(html: &str, page: &reqwest::Url) -> Vec<reqwest::Url> {
    let base = BASE
        .captures(html)
        .and_then(|c| attr(&attributes(&c[1]), "href").and_then(|href| page.join(href).ok()))
        .unwrap_or_else(|| page.clone());
    let mut found: Vec<(Kind, reqwest::Url)> = Vec::new();
    for link in LINK.captures_iter(html) {
        let attrs = attributes(&link[1]);
        let rel: Vec<String> =
            attr(&attrs, "rel").unwrap_or("").split_whitespace().map(str::to_ascii_lowercase).collect();
        let is_icon = rel.iter().any(|r| matches!(r.as_str(), "icon" | "apple-touch-icon" | "apple-touch-icon-precomposed"));
        let Some(href) = attr(&attrs, "href").filter(|h| is_icon && !h.is_empty()) else { continue };
        let Ok(url) = base.join(href) else { continue };
        if matches!(url.scheme(), "http" | "https") && url.username().is_empty() && url.password().is_none() {
            found.push((kind_of(&rel, &attrs, &url), url));
        }
    }
    // Largest raster first (document order among equals), then SVG.
    found.sort_by_key(|(kind, _)| match kind {
        Kind::Raster(size) => (0, u32::MAX - size),
        Kind::Svg => (1, 0),
    });
    let mut urls: Vec<reqwest::Url> = Vec::new();
    for (_, url) in found {
        if !urls.contains(&url) {
            urls.push(url);
        }
    }
    urls.truncate(MAX_CANDIDATES - 1);
    if let Ok(ico) = page.join("/favicon.ico")
        && !urls.contains(&ico)
    {
        urls.push(ico);
    }
    urls
}

/// The page's icon: each candidate in turn until one is an image DataDan can
/// use. All the downloads together get twice one download's time limit.
pub async fn icon_for_page(page: &Fetched, limits: FetchLimits) -> Result<PreparedIcon, AppError> {
    let html = String::from_utf8_lossy(&page.bytes);
    let deadline = Instant::now() + limits.timeout * 2;
    for url in candidates(&html, &page.url) {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining < Duration::from_millis(50) {
            return Err(AppError::new(ErrorKind::Timeout, "The site's icon took too long to download.")
                .with_hint("Try again, or use the address of the image itself."));
        }
        let Ok(fetched) = icons::fetch(&url, FetchLimits { timeout: remaining.min(limits.timeout), ..limits }).await else {
            continue;
        };
        if fetched.is_html() {
            continue;
        }
        let prepared = tokio::task::spawn_blocking(move || icons::prepare(&fetched.bytes)).await;
        if let Ok(Ok(icon)) = prepared {
            return Ok(icon);
        }
    }
    Err(icons::html_page_error().with_detail("DataDan found no icon on the page."))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn page() -> reqwest::Url {
        reqwest::Url::parse("https://acme.test/products/index.html").unwrap()
    }

    fn strings(urls: Vec<reqwest::Url>) -> Vec<String> {
        urls.into_iter().map(String::from).collect()
    }

    #[test]
    fn largest_raster_first_then_svg_then_favicon_ico() {
        let html = r#"<!doctype html><html><head>
            <link rel="icon" href="/favicon-16.png" sizes="16x16">
            <LINK REL="mask-icon" HREF="/mask.svg">
            <link rel="icon" type="image/svg+xml" href="/logo.svg">
            <link href='icons/big.png' rel='icon' sizes='96x96 192x192'>
            <link rel="shortcut icon" href="/favicon-32.png" sizes="32x32"/>
            <link rel="stylesheet" href="/app.css">
        </head></html>"#;
        assert_eq!(
            strings(candidates(html, &page())),
            [
                "https://acme.test/products/icons/big.png",
                "https://acme.test/favicon-32.png",
                "https://acme.test/favicon-16.png",
                "https://acme.test/logo.svg",
                "https://acme.test/favicon.ico",
            ]
        );
    }

    #[test]
    fn apple_touch_icon_without_sizes_counts_as_180() {
        let html = r#"<link rel="icon" href="/a.png" sizes="64x64"><link rel="apple-touch-icon" href="/touch.png">"#;
        assert_eq!(strings(candidates(html, &page()))[0], "https://acme.test/touch.png");
    }

    #[test]
    fn base_href_entities_and_odd_schemes() {
        let html = r#"<base href="https://cdn.acme.test/assets/">
            <link rel="icon" href="i.png?v=1&amp;x=2">
            <link rel="icon" href="data:image/png;base64,AAAA">
            <link rel="icon" href="javascript:alert(1)">
            <link rel="icon" href="">"#;
        assert_eq!(
            strings(candidates(html, &page())),
            ["https://cdn.acme.test/assets/i.png?v=1&x=2", "https://acme.test/favicon.ico"]
        );
    }

    #[test]
    fn a_page_without_links_still_tries_favicon_ico() {
        assert_eq!(strings(candidates("<html><head></head></html>", &page())), ["https://acme.test/favicon.ico"]);
    }

    // -- against a local server ---------------------------------------------

    fn png(size: u32) -> Vec<u8> {
        let image = image::DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(size, size, image::Rgba([1, 2, 3, 255])));
        let mut out = Vec::new();
        image.write_to(&mut Cursor::new(&mut out), image::ImageFormat::Png).unwrap();
        out
    }

    fn serve() -> String {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let base = format!("http://{}", server.server_addr().to_ip().unwrap());
        std::thread::spawn(move || {
            for req in server.incoming_requests() {
                let html = |body: &str| {
                    tiny_http::Response::from_data(body.as_bytes().to_vec())
                        .with_header(tiny_http::Header::from_bytes("Content-Type", "text/html").unwrap())
                };
                let response = match req.url() {
                    "/touch" => html(r#"<html><head><link rel="apple-touch-icon" href="/touch.png"></head></html>"#),
                    "/touch.png" => tiny_http::Response::from_data(png(180)),
                    "/sized" => html(
                        r#"<html><head><link rel="icon" href="/i16.png" sizes="16x16"><link rel="icon" href="/i48.png" sizes="48x48"><link rel="icon" href="/i32.png" sizes="32x32"></head></html>"#,
                    ),
                    "/i16.png" => tiny_http::Response::from_data(png(16)),
                    "/i32.png" => tiny_http::Response::from_data(png(32)),
                    "/i48.png" => tiny_http::Response::from_data(png(48)),
                    // The best candidate is broken: the next one is used.
                    "/broken" => html(r#"<link rel="icon" href="/missing.png" sizes="64x64"><link rel="icon" href="/i32.png" sizes="32x32">"#),
                    "/plain/page" => html("<html><head><title>no icons</title></head></html>"),
                    "/favicon.ico" => {
                        let mut ico = Vec::new();
                        image::DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(24, 24, image::Rgba([9, 9, 9, 255])))
                            .write_to(&mut Cursor::new(&mut ico), image::ImageFormat::Ico)
                            .unwrap();
                        tiny_http::Response::from_data(ico)
                    }
                    _ => tiny_http::Response::from_data(b"not found".to_vec()).with_status_code(404),
                };
                let _ = req.respond(response);
            }
        });
        base
    }

    /// A server with pages only: no icon anywhere, `/favicon.ico` included.
    fn serve_without_icons() -> String {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let base = format!("http://{}", server.server_addr().to_ip().unwrap());
        std::thread::spawn(move || {
            for req in server.incoming_requests() {
                let response = if req.url() == "/" {
                    tiny_http::Response::from_data(b"<!doctype html><html><head></head></html>".to_vec())
                        .with_header(tiny_http::Header::from_bytes("Content-Type", "text/html").unwrap())
                } else {
                    tiny_http::Response::from_data(b"<!doctype html><title>404</title>".to_vec()).with_status_code(404)
                };
                let _ = req.respond(response);
            }
        });
        base
    }

    async fn icon(base: &str, path: &str) -> Result<image::DynamicImage, AppError> {
        let limits = FetchLimits { timeout: Duration::from_secs(2), ..FetchLimits::default() };
        let page = icons::fetch(&icons::parse_url(&format!("{base}{path}")).unwrap(), limits).await?;
        assert!(page.is_html());
        let icon = icon_for_page(&page, limits).await?;
        Ok(image::load_from_memory_with_format(&icon.bytes, image::ImageFormat::Png).unwrap())
    }

    #[tokio::test]
    async fn finds_the_page_icon() {
        let base = serve();
        assert_eq!(icon(&base, "/touch").await.unwrap().width(), 128, "apple-touch-icon, fitted to 128");
        assert_eq!(icon(&base, "/sized").await.unwrap().width(), 48, "the largest of several sizes");
        assert_eq!(icon(&base, "/broken").await.unwrap().width(), 32, "a broken candidate is skipped");
        assert_eq!(icon(&base, "/plain/page").await.unwrap().width(), 24, "/favicon.ico at the origin");

        let none = serve_without_icons();
        let err = icon(&none, "/").await.unwrap_err();
        assert_eq!(err.kind, ErrorKind::InvalidInput);
        assert_eq!(err.hint, icons::html_page_error().hint);
    }
}
