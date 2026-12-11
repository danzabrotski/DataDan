//! Project icons: images read once from a file or a URL, checked, and kept as
//! a copy in `<app_data_dir>/project-icons/`.
//!
//! - Accepted: PNG, JPEG, GIF, WebP, ICO and SVG, at most [`MAX_BYTES`] in.
//!   The type is sniffed from the bytes, never taken from a name or a header.
//! - Raster images are decoded (which also proves they are images), fitted
//!   into [`ICON_SIZE`]² keeping the aspect ratio, and stored as PNG.
//! - SVG is stored as it came once it parses as XML with an `<svg>` root. The
//!   UI only ever shows it through `<img>`, where its scripts don't run.
//! - URLs: http and https only, no credentials, [`FetchLimits`] (10 s, 5
//!   redirects, the size cap enforced while reading). DataDan never hotlinks:
//!   the UI receives the stored copy as a `data:` URL.

use std::fs;
use std::io::{Cursor, ErrorKind as IoErrorKind};
use std::path::{Path, PathBuf};
use std::time::Duration;

use base64::Engine as _;
use image::{DynamicImage, ImageFormat, ImageReader, Limits};
use serde::{Deserialize, Serialize};

use crate::error::{AppError, ErrorKind};
use crate::fsutil::{atomic_write, io_error, safe_file_stem};
use crate::model::ProjectIconSource;

/// The most bytes read from a file or a URL.
pub const MAX_BYTES: usize = 2 * 1024 * 1024;
/// Raster icons are fitted into a square of this many pixels.
pub const ICON_SIZE: u32 = 128;
/// Decoding refuses images wider or taller than this (decompression bombs).
const MAX_DIMENSION: u32 = 8192;
const MAX_DECODE_ALLOC: u64 = 128 * 1024 * 1024;

/// What the bytes are, judged from their first bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sniffed {
    Raster(ImageFormat),
    Svg,
    Html,
    Unknown,
}

/// An icon ready to be stored.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PreparedIcon {
    pub bytes: Vec<u8>,
    pub svg: bool,
}

impl PreparedIcon {
    /// The icon as a `data:` URL, as the UI shows it.
    pub fn data_url(&self) -> String {
        format!("data:{};base64,{}", Self::mime(self.svg), base64::engine::general_purpose::STANDARD.encode(&self.bytes))
    }

    fn extension(&self) -> &'static str {
        if self.svg { "svg" } else { "png" }
    }

    fn mime(svg: bool) -> &'static str {
        if svg { "image/svg+xml" } else { "image/png" }
    }
}

/// An icon as recorded in `projects.json`: the stored file's name (in
/// `project-icons/`) and where it came from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredIcon {
    pub file: String,
    pub source: ProjectIconSource,
}

fn not_an_image() -> AppError {
    AppError::invalid_input("That isn't an image DataDan can use.")
        .with_hint("Use a PNG, JPEG, GIF, WebP, ICO or SVG image.")
}

fn too_large() -> AppError {
    AppError::invalid_input("The image is too large; icons can be at most 2 MB.")
        .with_hint("Use a smaller image.")
}

/// The error for an address that answers with a web page.
pub fn html_page_error() -> AppError {
    AppError::invalid_input("That address is a web page, not an image.")
        .with_hint("Use the address of the image itself: right-click the image and copy its address.")
}

/// Skips a UTF-8 byte order mark and leading whitespace.
fn text_start(bytes: &[u8]) -> &[u8] {
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    let start = bytes.iter().position(|b| !b.is_ascii_whitespace()).unwrap_or(bytes.len());
    &bytes[start..]
}

/// Whether the bytes look like an HTML page.
pub fn looks_like_html(bytes: &[u8]) -> bool {
    let head = &text_start(bytes)[..text_start(bytes).len().min(1024)];
    let lower = String::from_utf8_lossy(head).to_ascii_lowercase();
    lower.starts_with("<!doctype html") || lower.starts_with("<html") || lower.contains("<html") || lower.contains("<head")
}

pub fn sniff(bytes: &[u8]) -> Sniffed {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Sniffed::Raster(ImageFormat::Png);
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Sniffed::Raster(ImageFormat::Jpeg);
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Sniffed::Raster(ImageFormat::Gif);
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Sniffed::Raster(ImageFormat::WebP);
    }
    if bytes.starts_with(&[0, 0, 1, 0]) {
        return Sniffed::Raster(ImageFormat::Ico);
    }
    let text = text_start(bytes);
    if text.starts_with(b"<") {
        if looks_like_html(text) {
            return Sniffed::Html;
        }
        let head = String::from_utf8_lossy(&text[..text.len().min(4096)]).to_ascii_lowercase();
        if head.contains("<svg") {
            return Sniffed::Svg;
        }
    }
    Sniffed::Unknown
}

fn decode(bytes: &[u8], format: ImageFormat) -> Result<DynamicImage, AppError> {
    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_DIMENSION);
    limits.max_image_height = Some(MAX_DIMENSION);
    limits.max_alloc = Some(MAX_DECODE_ALLOC);
    reader.limits(limits);
    reader.decode().map_err(|e| {
        AppError::invalid_input("The image is damaged or incomplete and couldn't be read.")
            .with_detail(e.to_string())
            .with_hint("Try another copy of the image, or another format.")
    })
}

fn check_svg(bytes: &[u8]) -> Result<(), AppError> {
    // A BOM or blank lines before `<?xml` are not XML, but browsers show such files.
    let text = std::str::from_utf8(text_start(bytes)).map_err(|_| not_an_image())?;
    let options = roxmltree::ParsingOptions { allow_dtd: true, ..roxmltree::ParsingOptions::default() };
    let doc = roxmltree::Document::parse_with_options(text, options).map_err(|e| {
        AppError::invalid_input("The SVG file isn't valid XML and couldn't be read.")
            .with_detail(e.to_string())
            .with_hint("Export the SVG again, or use a PNG.")
    })?;
    if doc.root_element().tag_name().name() != "svg" {
        return Err(not_an_image());
    }
    Ok(())
}

/// Checks the bytes and turns them into what is stored: raster images fitted
/// into [`ICON_SIZE`]² as PNG, SVG unchanged.
pub fn prepare(bytes: &[u8]) -> Result<PreparedIcon, AppError> {
    if bytes.len() > MAX_BYTES {
        return Err(too_large());
    }
    match sniff(bytes) {
        Sniffed::Raster(format) => {
            let image = decode(bytes, format)?;
            let image = if image.width() > ICON_SIZE || image.height() > ICON_SIZE {
                image.resize(ICON_SIZE, ICON_SIZE, image::imageops::FilterType::Lanczos3)
            } else {
                image
            };
            let image = DynamicImage::ImageRgba8(image.to_rgba8());
            let mut out = Vec::new();
            image
                .write_to(&mut Cursor::new(&mut out), ImageFormat::Png)
                .map_err(|e| AppError::internal(format!("Couldn't encode the icon: {e}")))?;
            Ok(PreparedIcon { bytes: out, svg: false })
        }
        Sniffed::Svg => {
            check_svg(bytes)?;
            Ok(PreparedIcon { bytes: bytes.to_vec(), svg: true })
        }
        Sniffed::Html => Err(html_page_error()),
        Sniffed::Unknown => Err(not_an_image()),
    }
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/// The bytes of an icon the UI previewed: a base64 `data:` URL of a PNG or an
/// SVG, as [`PreparedIcon::data_url`] makes them. The caller checks the bytes
/// again with [`prepare`]; nothing here trusts them.
pub fn decode_data_url(data_url: &str) -> Result<Vec<u8>, AppError> {
    let invalid = || AppError::invalid_input("That icon couldn't be read.").with_hint("Choose the icon again.");
    let payload = ["data:image/png;base64,", "data:image/svg+xml;base64,"]
        .iter()
        .find_map(|prefix| data_url.strip_prefix(prefix))
        .ok_or_else(invalid)?;
    // Base64 is 4/3 the size of what it encodes.
    if payload.len() > MAX_BYTES / 3 * 4 + 4 {
        return Err(too_large());
    }
    base64::engine::general_purpose::STANDARD.decode(payload.trim()).map_err(|_| invalid())
}

/// Reads an image file chosen by the person, refusing more than [`MAX_BYTES`].
pub fn read_file(path: &Path) -> Result<Vec<u8>, AppError> {
    if path.as_os_str().is_empty() || !path.is_absolute() {
        return Err(AppError::invalid_input("Choose an image file."));
    }
    let not_found = || {
        AppError::invalid_input(format!("The file {} wasn't found.", path.display()))
            .with_hint("It may have been moved or deleted. Choose the file again.")
    };
    let metadata = fs::metadata(path).map_err(|e| match e.kind() {
        IoErrorKind::NotFound => not_found(),
        _ => io_error("read", path, &e),
    })?;
    if !metadata.is_file() {
        return Err(AppError::invalid_input("Choose an image file, not a folder."));
    }
    if metadata.len() > MAX_BYTES as u64 {
        return Err(too_large());
    }
    let bytes = fs::read(path).map_err(|e| match e.kind() {
        IoErrorKind::NotFound => not_found(),
        _ => io_error("read", path, &e),
    })?;
    if bytes.len() > MAX_BYTES {
        return Err(too_large());
    }
    Ok(bytes)
}

/// The limits of every icon download.
#[derive(Debug, Clone, Copy)]
pub struct FetchLimits {
    pub timeout: Duration,
    pub max_redirects: usize,
    pub max_bytes: usize,
}

impl Default for FetchLimits {
    fn default() -> Self {
        FetchLimits { timeout: Duration::from_secs(10), max_redirects: 5, max_bytes: MAX_BYTES }
    }
}

/// A downloaded body.
#[derive(Debug)]
pub struct Fetched {
    /// Where the last redirect led.
    pub url: reqwest::Url,
    pub content_type: Option<String>,
    pub bytes: Vec<u8>,
}

impl Fetched {
    /// Whether the server called it an HTML page, or the bytes look like one.
    pub fn is_html(&self) -> bool {
        self.content_type.as_deref().is_some_and(|t| {
            let t = t.to_ascii_lowercase();
            t.starts_with("text/html") || t.starts_with("application/xhtml")
        }) || looks_like_html(&self.bytes)
    }
}

/// Checks an icon address: http or https, a host, no credentials.
pub fn parse_url(url: &str) -> Result<reqwest::Url, AppError> {
    let invalid = || {
        AppError::invalid_input("That isn't a web address DataDan can use.")
            .with_hint("Enter a full address that starts with https://.")
    };
    let parsed = reqwest::Url::parse(url.trim()).map_err(|_| invalid())?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none_or(str::is_empty) {
        return Err(invalid());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(AppError::invalid_input("Icon addresses can't contain a user name or password.")
            .with_hint("Use a public address for the image."));
    }
    Ok(parsed)
}

fn redirect_policy(max: usize) -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(move |attempt| {
        let url = attempt.url();
        if attempt.previous().len() > max {
            attempt.error(TooManyRedirects)
        } else if !matches!(url.scheme(), "http" | "https") || !url.username().is_empty() || url.password().is_some() {
            attempt.stop()
        } else {
            attempt.follow()
        }
    })
}

#[derive(Debug)]
struct TooManyRedirects;

impl std::fmt::Display for TooManyRedirects {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("too many redirects")
    }
}

impl std::error::Error for TooManyRedirects {}

fn fetch_error(err: &reqwest::Error) -> AppError {
    if err.is_timeout() {
        AppError::new(ErrorKind::Timeout, "The image took too long to download.")
            .with_hint("Check the address and your connection, then try again.")
    } else if err.is_redirect() {
        AppError::invalid_input("The address redirects too many times.")
            .with_hint("Open it in a browser and use the address it ends up at.")
    } else if err.is_connect() || err.is_request() {
        AppError::new(ErrorKind::Unreachable, "The address couldn't be reached.")
            .with_detail(error_chain(err))
            .with_hint("Check the address and your internet connection.")
    } else {
        AppError::new(ErrorKind::Unreachable, "The download failed.")
            .with_detail(error_chain(err))
            .with_hint("Try again.")
    }
}

/// The error and its causes. URLs here never hold credentials ([`parse_url`]
/// and the redirect policy refuse them), and only the error kind is logged.
fn error_chain(err: &reqwest::Error) -> String {
    let mut parts = vec![err.to_string()];
    let mut source = std::error::Error::source(err);
    while let Some(cause) = source {
        parts.push(cause.to_string());
        source = cause.source();
    }
    parts.join(": ")
}

/// Downloads an address within the limits: the size cap is checked against
/// `Content-Length` and again while the body is read, so an oversized body is
/// cut off rather than read whole.
pub async fn fetch(url: &reqwest::Url, limits: FetchLimits) -> Result<Fetched, AppError> {
    let client = reqwest::Client::builder()
        .timeout(limits.timeout)
        .redirect(redirect_policy(limits.max_redirects))
        .user_agent(concat!("DataDan/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| AppError::internal(format!("Couldn't start the download: {e}")))?;
    let mut response = client.get(url.clone()).send().await.map_err(|e| fetch_error(&e))?;
    let status = response.status();
    if status.is_redirection() {
        return Err(AppError::invalid_input("The address redirects somewhere DataDan won't follow.")
            .with_hint("Open it in a browser and use the address it ends up at."));
    }
    if !status.is_success() {
        let reason = status.canonical_reason().map(|r| format!(" {r}")).unwrap_or_default();
        return Err(AppError::invalid_input(format!("The server answered {}{reason}.", status.as_u16()))
            .with_hint("Check the address; it should open the image in a browser."));
    }
    if response.content_length().is_some_and(|len| len > limits.max_bytes as u64) {
        return Err(too_large());
    }
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let final_url = response.url().clone();
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| fetch_error(&e))? {
        if bytes.len() + chunk.len() > limits.max_bytes {
            return Err(too_large());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(Fetched { url: final_url, content_type, bytes })
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

/// The icon files in `<app_data_dir>/project-icons/`.
pub struct IconStore {
    dir: PathBuf,
}

impl IconStore {
    pub fn new(data_dir: &Path) -> Self {
        IconStore { dir: data_dir.join("project-icons") }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// Writes a project's icon and returns its file name (`<projectId>.png` or `.svg`).
    pub fn write(&self, project_id: &str, icon: &PreparedIcon) -> Result<String, AppError> {
        let file = format!("{}.{}", safe_file_stem(project_id), icon.extension());
        atomic_write(&self.dir.join(&file), &icon.bytes)?;
        Ok(file)
    }

    /// Removes a stored icon; a missing file is not an error.
    pub fn remove(&self, file: &str) -> Result<(), AppError> {
        let path = self.path(file)?;
        match fs::remove_file(&path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == IoErrorKind::NotFound => Ok(()),
            Err(e) => Err(io_error("remove", &path, &e)),
        }
    }

    /// The stored file as a `data:` URL, or `None` when it is missing.
    pub fn data_url(&self, file: &str) -> Option<String> {
        let path = self.path(file).ok()?;
        match fs::read(&path) {
            Ok(bytes) => {
                let mime = PreparedIcon::mime(file.ends_with(".svg"));
                Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
            }
            Err(e) => {
                tracing::warn!(error = %e.kind(), "a project icon file is missing or unreadable");
                None
            }
        }
    }

    /// Only plain file names inside the folder.
    fn path(&self, file: &str) -> Result<PathBuf, AppError> {
        let plain = !file.is_empty()
            && file.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~'))
            && !file.starts_with('.');
        if !plain {
            return Err(AppError::storage("A project icon has an invalid file name."));
        }
        Ok(self.dir.join(file))
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use image::{Rgba, RgbaImage};

    /// A `w`×`h` image with a transparent left half.
    pub(crate) fn rgba(w: u32, h: u32) -> DynamicImage {
        DynamicImage::ImageRgba8(RgbaImage::from_fn(w, h, |x, _| {
            if x < w / 2 { Rgba([0, 0, 0, 0]) } else { Rgba([200, 40, 40, 255]) }
        }))
    }

    pub(crate) fn encode(image: &DynamicImage, format: ImageFormat) -> Vec<u8> {
        let image = match format {
            ImageFormat::Jpeg => DynamicImage::ImageRgb8(image.to_rgb8()),
            _ => image.clone(),
        };
        let mut out = Vec::new();
        image.write_to(&mut Cursor::new(&mut out), format).unwrap();
        out
    }

    pub(crate) fn png(w: u32, h: u32) -> Vec<u8> {
        encode(&rgba(w, h), ImageFormat::Png)
    }

    pub(crate) const SVG: &str =
        r#"<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>"#;

    fn decoded(icon: &PreparedIcon) -> DynamicImage {
        assert!(!icon.svg);
        assert_eq!(sniff(&icon.bytes), Sniffed::Raster(ImageFormat::Png));
        image::load_from_memory_with_format(&icon.bytes, ImageFormat::Png).unwrap()
    }

    #[test]
    fn raster_formats_are_stored_as_png_within_128() {
        for format in [ImageFormat::Png, ImageFormat::Jpeg, ImageFormat::Gif, ImageFormat::WebP] {
            let bytes = encode(&rgba(400, 200), format);
            assert_eq!(sniff(&bytes), Sniffed::Raster(format), "{format:?}");
            let image = decoded(&prepare(&bytes).unwrap());
            assert_eq!((image.width(), image.height()), (128, 64), "{format:?} keeps its aspect ratio");
        }
        // ICO holds at most 256×256.
        let ico = encode(&rgba(64, 64), ImageFormat::Ico);
        assert_eq!(sniff(&ico), Sniffed::Raster(ImageFormat::Ico));
        let image = decoded(&prepare(&ico).unwrap());
        assert_eq!((image.width(), image.height()), (64, 64), "small icons are not scaled up");
    }

    #[test]
    fn transparency_survives() {
        let image = decoded(&prepare(&png(256, 256)).unwrap());
        assert_eq!(image.to_rgba8().get_pixel(2, 64)[3], 0);
        assert_eq!(image.to_rgba8().get_pixel(120, 64)[3], 255);
    }

    #[test]
    fn svg_is_kept_as_is() {
        let icon = prepare(SVG.as_bytes()).unwrap();
        assert!(icon.svg);
        assert_eq!(icon.bytes, SVG.as_bytes());
        let with_bom = format!("\u{feff}\n  {SVG}");
        assert!(prepare(with_bom.as_bytes()).unwrap().svg);
    }

    #[test]
    fn rejects_what_isnt_a_usable_image() {
        let mut big = png(8, 8);
        big.resize(3 * 1024 * 1024, 0);
        let err = prepare(&big).unwrap_err();
        assert_eq!(err.kind, ErrorKind::InvalidInput);
        assert!(err.message.contains("too large"), "{}", err.message);

        let html = b"<!DOCTYPE html><html><head><title>x</title></head></html>";
        assert_eq!(sniff(html), Sniffed::Html);
        let err = prepare(html).unwrap_err();
        assert!(err.message.contains("web page"), "{}", err.message);

        let full = png(64, 64);
        let err = prepare(&full[..full.len() / 2]).unwrap_err();
        assert_eq!(err.kind, ErrorKind::InvalidInput);
        assert!(err.message.contains("damaged"), "{}", err.message);

        let err = prepare(b"<svg xmlns='http://www.w3.org/2000/svg'><g></svg>").unwrap_err();
        assert_eq!(err.kind, ErrorKind::InvalidInput);
        assert!(err.message.contains("XML"), "{}", err.message);

        let err = prepare(b"<?xml version='1.0'?><note><svg/></note>").unwrap_err();
        assert!(err.message.contains("isn't an image"), "{}", err.message);

        for junk in [&b"plain text"[..], b"", b"%PDF-1.7"] {
            assert_eq!(prepare(junk).unwrap_err().kind, ErrorKind::InvalidInput);
        }
    }

    #[test]
    fn huge_dimensions_are_refused_before_decoding() {
        // A valid PNG header claiming 100000×100000 pixels.
        let mut bytes = png(1, 1);
        bytes[16..20].copy_from_slice(&100_000u32.to_be_bytes());
        bytes[20..24].copy_from_slice(&100_000u32.to_be_bytes());
        assert_eq!(prepare(&bytes).unwrap_err().kind, ErrorKind::InvalidInput);
    }

    #[test]
    fn urls_must_be_plain_http() {
        assert!(parse_url("https://example.com/logo.png").is_ok());
        assert!(parse_url(" http://example.com ").is_ok());
        for bad in ["ftp://example.com/a.png", "file:///etc/passwd", "example.com/a.png", "https://", "javascript:alert(1)"] {
            assert_eq!(parse_url(bad).unwrap_err().kind, ErrorKind::InvalidInput, "{bad}");
        }
        let err = parse_url("https://user:pw@example.com/a.png").unwrap_err();
        assert!(err.message.contains("password"));
    }

    #[test]
    fn data_urls_round_trip_and_refuse_anything_else() {
        let icon = prepare(&png(300, 300)).unwrap();
        assert_eq!(decode_data_url(&icon.data_url()).unwrap(), icon.bytes);
        let svg = prepare(SVG.as_bytes()).unwrap();
        assert!(svg.data_url().starts_with("data:image/svg+xml;base64,"));
        assert_eq!(decode_data_url(&svg.data_url()).unwrap(), SVG.as_bytes());
        for bad in ["data:text/html;base64,PGh0bWw+", "data:image/png;base64,!!!", "https://example.com/a.png", ""] {
            assert_eq!(decode_data_url(bad).unwrap_err().kind, ErrorKind::InvalidInput, "{bad}");
        }
        let huge = format!("data:image/png;base64,{}", "A".repeat(3 * 1024 * 1024));
        assert!(decode_data_url(&huge).unwrap_err().message.contains("too large"));
    }

    #[test]
    fn read_file_errors() {
        let dir = tempfile::tempdir().unwrap();
        let err = read_file(&dir.path().join("missing.png")).unwrap_err();
        assert_eq!(err.kind, ErrorKind::InvalidInput);
        assert!(err.message.contains("wasn't found"));
        assert_eq!(read_file(Path::new("relative.png")).unwrap_err().kind, ErrorKind::InvalidInput);
        assert_eq!(read_file(dir.path()).unwrap_err().kind, ErrorKind::InvalidInput);
        let big = dir.path().join("big.png");
        fs::write(&big, vec![0u8; MAX_BYTES + 1]).unwrap();
        assert!(read_file(&big).unwrap_err().message.contains("too large"));
        let ok = dir.path().join("ok.png");
        fs::write(&ok, png(4, 4)).unwrap();
        assert_eq!(read_file(&ok).unwrap(), png(4, 4));
    }

    #[test]
    fn store_writes_reads_and_removes() {
        let dir = tempfile::tempdir().unwrap();
        let store = IconStore::new(dir.path());
        let file = store.write("p/../1", &PreparedIcon { bytes: SVG.into(), svg: true }).unwrap();
        assert_eq!(file, "p~2f~2e~2e~2f1.svg");
        assert!(store.dir().join(&file).exists());
        let url = store.data_url(&file).unwrap();
        assert!(url.starts_with("data:image/svg+xml;base64,"));
        store.remove(&file).unwrap();
        store.remove(&file).unwrap();
        assert_eq!(store.data_url(&file), None);
        assert!(store.remove("../projects.json").is_err());
    }

    // -- downloads against a local server ------------------------------------

    struct Server {
        base: String,
    }

    /// Serves fixed routes on 127.0.0.1; each request runs on its own thread.
    fn serve() -> Server {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let base = format!("http://{}", server.server_addr().to_ip().unwrap());
        std::thread::spawn(move || {
            for req in server.incoming_requests() {
                std::thread::spawn(move || respond(req));
            }
        });
        Server { base }
    }

    fn header(name: &str, value: &str) -> tiny_http::Header {
        tiny_http::Header::from_bytes(name, value).unwrap()
    }

    fn respond(req: tiny_http::Request) {
        let url = req.url().to_owned();
        let ua = req.headers().iter().find(|h| h.field.equiv("User-Agent")).map(|h| h.value.to_string());
        let ok = |bytes: Vec<u8>, ty: &str| tiny_http::Response::from_data(bytes).with_header(header("Content-Type", ty));
        let _ = match url.as_str() {
            "/image.png" => req.respond(ok(png(300, 300), "image/png")),
            "/mislabelled" => req.respond(ok(png(16, 16), "text/plain")),
            "/page" => req.respond(ok(b"<!doctype html><html><head></head><body>hi</body></html>".to_vec(), "text/html; charset=utf-8")),
            "/ua" => req.respond(ok(ua.unwrap_or_default().into_bytes(), "text/plain")),
            "/slow" => {
                std::thread::sleep(Duration::from_secs(3));
                req.respond(ok(png(4, 4), "image/png"))
            }
            "/huge" => {
                // No Content-Length: the cap must cut the body off while reading.
                let body = std::io::repeat(0x42).take(3 * 1024 * 1024);
                req.respond(tiny_http::Response::new(200.into(), vec![header("Content-Type", "image/png")], body, None, None))
            }
            path if path.starts_with("/hop/") => {
                let n: u32 = path["/hop/".len()..].parse().unwrap();
                let next = if n == 0 { "/image.png".to_owned() } else { format!("/hop/{}", n - 1) };
                req.respond(tiny_http::Response::empty(302).with_header(header("Location", &next)))
            }
            _ => req.respond(tiny_http::Response::from_string("missing").with_status_code(404)),
        };
    }

    use std::io::Read as _;

    fn limits() -> FetchLimits {
        FetchLimits { timeout: Duration::from_secs(1), ..FetchLimits::default() }
    }

    async fn get(server: &Server, path: &str) -> Result<Fetched, AppError> {
        fetch(&parse_url(&format!("{}{path}", server.base)).unwrap(), limits()).await
    }

    #[tokio::test]
    async fn downloads() {
        let server = serve();

        let image = get(&server, "/image.png").await.unwrap();
        assert!(!image.is_html());
        let icon = prepare(&image.bytes).unwrap();
        assert_eq!(decoded(&icon).width(), 128);

        // The type comes from the bytes, not the header.
        assert!(prepare(&get(&server, "/mislabelled").await.unwrap().bytes).is_ok());

        let page = get(&server, "/page").await.unwrap();
        assert!(page.is_html());

        let ua = get(&server, "/ua").await.unwrap();
        assert_eq!(String::from_utf8(ua.bytes).unwrap(), concat!("DataDan/", env!("CARGO_PKG_VERSION")));

        let err = get(&server, "/missing").await.unwrap_err();
        assert_eq!(err.kind, ErrorKind::InvalidInput);
        assert!(err.message.contains("404"), "{}", err.message);

        let err = get(&server, "/slow").await.unwrap_err();
        assert_eq!(err.kind, ErrorKind::Timeout);

        let err = get(&server, "/huge").await.unwrap_err();
        assert!(err.message.contains("too large"), "{}", err.message);

        let five = get(&server, "/hop/4").await.unwrap();
        assert!(five.url.path().ends_with("/image.png"), "five redirects are followed");
        let err = get(&server, "/hop/5").await.unwrap_err();
        assert_eq!(err.kind, ErrorKind::InvalidInput);
        assert!(err.message.contains("redirects"), "{}", err.message);

        // Nothing listens on port 9 of localhost.
        let err = fetch(&parse_url("http://127.0.0.1:9/a.png").unwrap(), limits()).await.unwrap_err();
        assert_eq!(err.kind, ErrorKind::Unreachable);
    }
}
