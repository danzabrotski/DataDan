//! Projects through `AppCore`: the startup migration, the project commands
//! and the project rules of the connection commands. No database needed.

use std::sync::Arc;

use datadan_lib::app::AppCore;
use datadan_lib::error::ErrorKind;
use datadan_lib::model::*;
use datadan_lib::secrets::{MemorySecretStore, Secret};

struct Ctx {
    core: AppCore,
    secrets: Arc<MemorySecretStore>,
    dir: tempfile::TempDir,
}

fn ctx() -> Ctx {
    let dir = tempfile::tempdir().unwrap();
    let secrets = Arc::new(MemorySecretStore::new());
    let core = AppCore::new(dir.path().to_path_buf(), secrets.clone());
    Ctx { core, secrets, dir }
}

fn profile(id: &str, project_id: &str) -> ConnectionProfileInput {
    ConnectionProfileInput {
        id: id.into(),
        project_id: project_id.into(),
        engine: Engine::Postgres,
        name: format!("Connection {id}"),
        color: ColorTag::Green,
        host: "127.0.0.1".into(),
        port: 5432,
        database: "app".into(),
        user: "app".into(),
        ssl: SslSettings { mode: SslMode::Disable, ca_cert_path: None },
        connect_timeout_sec: 10,
        environment: None,
        read_only: false,
        transport: Transport::Direct,
    }
}

impl Ctx {
    async fn save(&self, profile: ConnectionProfileInput) -> Result<ConnectionProfile, datadan_lib::error::AppError> {
        self.core
            .connections_save(SaveConnectionRequest {
                cli_access: None,
                profile,
                password: PasswordChange::Set { value: Secret::new("pw") },
            })
            .await
    }

    async fn project(&self, id: &str, name: &str) -> Project {
        self.core
            .projects_save(SaveProjectRequest { project: ProjectInput { id: id.into(), name: name.into() } })
            .await
            .unwrap()
    }
}

#[tokio::test]
async fn a_fresh_core_has_the_default_project() {
    let c = ctx();
    let list = c.core.projects_list().await.unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].id, DEFAULT_PROJECT_ID);
    assert_eq!(list[0].name, "Default project");
    assert_eq!(list[0].icon, None);
    // A connection can be added straight away.
    let saved = c.save(profile("a", DEFAULT_PROJECT_ID)).await.unwrap();
    assert_eq!(saved.profile.project_id, DEFAULT_PROJECT_ID);
}

#[tokio::test]
async fn a_0_1_data_folder_opens_with_everything_in_the_default_project() {
    let dir = tempfile::tempdir().unwrap();
    let v1 = serde_json::json!({
        "version": 1,
        "profiles": [{
            "id": "old", "engine": "postgres", "name": "Old", "color": "blue",
            "host": "localhost", "port": 5432, "database": "postgres", "user": "postgres",
            "ssl": { "mode": "prefer", "caCertPath": null }, "connectTimeoutSec": 10,
            "readOnly": false, "transport": { "_tag": "Direct" },
            "createdAt": "2026-01-01T00:00:00.000Z", "updatedAt": "2026-01-01T00:00:00.000Z"
        }]
    });
    std::fs::write(dir.path().join("connections.json"), serde_json::to_vec(&v1).unwrap()).unwrap();
    let secrets = Arc::new(MemorySecretStore::new());
    datadan_lib::secrets::SecretStore::set(&*secrets, "old", &Secret::new("pw")).unwrap();
    let core = AppCore::new(dir.path().to_path_buf(), secrets.clone());
    let list = core.connections_list().await.unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].profile.project_id, DEFAULT_PROJECT_ID);
    assert!(list[0].has_password, "the keychain entry is keyed by connection id and still found");
    assert!(dir.path().join("connections.v1.json.bak").exists());
}

#[tokio::test]
async fn saving_into_an_unknown_project_is_invalid_input() {
    let c = ctx();
    let err = c.save(profile("a", "no-such-project")).await.unwrap_err();
    assert_eq!(err.kind, ErrorKind::InvalidInput);
    assert!(err.hint.is_some());
    assert!(c.core.connections_list().await.unwrap().is_empty());
    assert!(!c.secrets.contains("a"), "nothing is written when the project check fails");
    let err = c
        .core
        .connections_test(TestConnectionRequest { profile: profile("a", "nope"), password: PasswordChange::Keep })
        .await
        .unwrap_err();
    assert_eq!(err.kind, ErrorKind::InvalidInput);
}

#[tokio::test]
async fn a_missing_project_id_is_refused() {
    let c = ctx();
    let err = c.save(profile("a", "")).await.unwrap_err();
    assert_eq!(err.kind, ErrorKind::InvalidInput);
    assert!(err.message.contains("Choose a project"), "{}", err.message);
    // On the wire, a request without the field is the same as an empty one.
    let mut value = serde_json::to_value(profile("a", DEFAULT_PROJECT_ID)).unwrap();
    value.as_object_mut().unwrap().remove("projectId");
    let request: SaveConnectionRequest = serde_json::from_value(serde_json::json!({
        "profile": value, "password": { "_tag": "Keep" }
    }))
    .unwrap();
    assert_eq!(c.core.connections_save(request).await.unwrap_err().kind, ErrorKind::InvalidInput);
    let err = c
        .core
        .connections_test(TestConnectionRequest { profile: profile("a", ""), password: PasswordChange::Keep })
        .await
        .unwrap_err();
    assert_eq!(err.kind, ErrorKind::InvalidInput);
}

#[tokio::test]
async fn moving_a_connection_and_duplicating_it() {
    let c = ctx();
    c.project("p1", "Shop").await;
    c.save(profile("a", DEFAULT_PROJECT_ID)).await.unwrap();
    let moved = c.save(profile("a", "p1")).await.unwrap();
    assert_eq!(moved.profile.project_id, "p1");
    let copy = c
        .core
        .connections_duplicate(DuplicateConnectionRequest { id: "a".into(), new_id: "b".into(), name: "Copy".into() })
        .await
        .unwrap();
    assert_eq!(copy.profile.project_id, "p1", "a copy keeps the source's project");
}

#[tokio::test]
async fn project_save_rules() {
    let c = ctx();
    let shop = c.project("p1", "  Shop  ").await;
    assert_eq!(shop.name, "Shop");
    let save = |id: &str, name: &str| {
        c.core.projects_save(SaveProjectRequest { project: ProjectInput { id: id.into(), name: name.into() } })
    };
    assert_eq!(save("p2", "SHOP").await.unwrap_err().kind, ErrorKind::InvalidInput);
    assert_eq!(save("p2", "default project").await.unwrap_err().kind, ErrorKind::InvalidInput);
    assert_eq!(save("p2", "").await.unwrap_err().kind, ErrorKind::InvalidInput);
    assert_eq!(save("p2", &"a".repeat(65)).await.unwrap_err().kind, ErrorKind::InvalidInput);
    let renamed = save("p1", "Store").await.unwrap();
    assert_eq!((renamed.id.as_str(), renamed.created_at.as_str()), ("p1", shop.created_at.as_str()));
    assert_eq!(c.core.projects_list().await.unwrap().len(), 2);
}

#[tokio::test]
async fn deleting_a_project_deletes_its_connections_and_secrets() {
    let c = ctx();
    c.project("p1", "Shop").await;
    c.save(profile("a", "p1")).await.unwrap();
    c.save(profile("b", "p1")).await.unwrap();
    c.save(profile("keep", DEFAULT_PROJECT_ID)).await.unwrap();
    std::fs::create_dir_all(c.dir.path().join("history")).unwrap();

    c.core.projects_delete(DeleteProjectRequest { id: "p1".into() }).await.unwrap();

    let projects = c.core.projects_list().await.unwrap();
    assert_eq!(projects.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), [DEFAULT_PROJECT_ID]);
    let left = c.core.connections_list().await.unwrap();
    assert_eq!(left.iter().map(|p| p.profile.id.as_str()).collect::<Vec<_>>(), ["keep"]);
    assert!(!c.secrets.contains("a"));
    assert!(!c.secrets.contains("b"));
    assert!(c.secrets.contains("keep"));
    // Deleting a project that is gone is not an error.
    c.core.projects_delete(DeleteProjectRequest { id: "p1".into() }).await.unwrap();
}

#[tokio::test]
async fn the_last_project_cant_be_deleted() {
    let c = ctx();
    c.save(profile("a", DEFAULT_PROJECT_ID)).await.unwrap();
    let err = c.core.projects_delete(DeleteProjectRequest { id: DEFAULT_PROJECT_ID.into() }).await.unwrap_err();
    assert_eq!(err.kind, ErrorKind::InvalidInput);
    assert!(err.hint.is_some());
    assert_eq!(c.core.connections_list().await.unwrap().len(), 1, "its connections are untouched");
    assert!(c.secrets.contains("a"));
}

#[tokio::test]
async fn concurrent_deletes_keep_one_project() {
    let c = Arc::new(ctx());
    c.project("p1", "One").await;
    let (a, b) = tokio::join!(
        c.core.projects_delete(DeleteProjectRequest { id: "p1".into() }),
        c.core.projects_delete(DeleteProjectRequest { id: DEFAULT_PROJECT_ID.into() }),
    );
    assert!(a.is_ok() != b.is_ok(), "exactly one delete succeeds");
    assert_eq!(c.core.projects_list().await.unwrap().len(), 1);
}

// -- icons ------------------------------------------------------------------

fn png_bytes(w: u32, h: u32) -> Vec<u8> {
    let image = image::DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(w, h, image::Rgba([10, 120, 200, 255])));
    let mut out = Vec::new();
    image.write_to(&mut std::io::Cursor::new(&mut out), image::ImageFormat::Png).unwrap();
    out
}

const SVG: &str = r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><rect width="4" height="4"/></svg>"#;

fn icon_files(c: &Ctx) -> Vec<String> {
    let mut files: Vec<String> = std::fs::read_dir(c.dir.path().join("project-icons"))
        .map(|dir| dir.map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect())
        .unwrap_or_default();
    files.sort();
    files
}

impl Ctx {
    fn file(&self, name: &str, bytes: &[u8]) -> String {
        let path = self.dir.path().join(name);
        std::fs::write(&path, bytes).unwrap();
        path.to_string_lossy().into_owned()
    }

    async fn icon_from_file(&self, project_id: &str, path: &str) -> Result<Project, datadan_lib::error::AppError> {
        self.core
            .project_icon_set_file(SetProjectIconFileRequest { project_id: project_id.into(), path: path.into() })
            .await
    }
}

#[tokio::test]
async fn icons_from_files_are_listed_as_data_urls_and_cleared() {
    let c = ctx();
    let path = c.file("logo.png", &png_bytes(300, 150));
    let project = c.icon_from_file(DEFAULT_PROJECT_ID, &path).await.unwrap();
    let icon = project.icon.expect("an icon");
    assert!(icon.data_url.starts_with("data:image/png;base64,"));
    assert_eq!(icon.source, ProjectIconSource::File { file_name: "logo.png".into() });
    assert_eq!(icon_files(&c), ["default.png"]);

    let listed = c.core.projects_list().await.unwrap();
    assert_eq!(listed[0].icon.as_ref().unwrap().data_url, icon.data_url);
    // Renaming keeps the icon.
    let renamed = c
        .core
        .projects_save(SaveProjectRequest { project: ProjectInput { id: DEFAULT_PROJECT_ID.into(), name: "Work".into() } })
        .await
        .unwrap();
    assert!(renamed.icon.is_some());

    // An SVG replaces the PNG, and the PNG file goes.
    let svg = c.file("logo.svg", SVG.as_bytes());
    let project = c.icon_from_file(DEFAULT_PROJECT_ID, &svg).await.unwrap();
    assert!(project.icon.unwrap().data_url.starts_with("data:image/svg+xml;base64,"));
    assert_eq!(icon_files(&c), ["default.svg"]);

    let cleared = c.core.project_icon_clear(ProjectIconRequest { project_id: DEFAULT_PROJECT_ID.into() }).await.unwrap();
    assert_eq!(cleared.icon, None);
    assert!(icon_files(&c).is_empty());
}

#[tokio::test]
async fn a_failed_set_leaves_the_previous_icon() {
    let c = ctx();
    let good = c.file("good.png", &png_bytes(32, 32));
    let before = c.icon_from_file(DEFAULT_PROJECT_ID, &good).await.unwrap().icon.unwrap();
    let truncated = png_bytes(64, 64);
    for (name, bytes) in [
        ("cut.png", &truncated[..truncated.len() / 2]),
        ("page.png", &b"<!doctype html><html></html>"[..]),
        ("bad.svg", &b"<svg><g></svg>"[..]),
    ] {
        let path = c.file(name, bytes);
        let err = c.icon_from_file(DEFAULT_PROJECT_ID, &path).await.unwrap_err();
        assert_eq!(err.kind, ErrorKind::InvalidInput, "{name}");
    }
    let missing = c.dir.path().join("missing.png").to_string_lossy().into_owned();
    assert_eq!(c.icon_from_file(DEFAULT_PROJECT_ID, &missing).await.unwrap_err().kind, ErrorKind::InvalidInput);
    let big = c.file("big.png", &vec![0u8; 3 * 1024 * 1024]);
    assert!(c.icon_from_file(DEFAULT_PROJECT_ID, &big).await.unwrap_err().message.contains("too large"));
    // No project, no icon.
    assert_eq!(c.icon_from_file("nope", &good).await.unwrap_err().kind, ErrorKind::InvalidInput);

    let after = c.core.projects_list().await.unwrap()[0].icon.clone().unwrap();
    assert_eq!(after, before);
    assert_eq!(icon_files(&c), ["default.png"]);
}

#[tokio::test]
async fn an_icon_previewed_before_the_project_exists_is_stored_as_shown() {
    let c = ctx();
    let path = c.file("logo.png", &png_bytes(300, 150));
    let preview = c
        .core
        .project_icon_preview(PreviewProjectIconRequest { input: IconInput::File { path } })
        .await
        .unwrap();
    assert!(preview.data_url.starts_with("data:image/png;base64,"));
    assert_eq!(preview.source, ProjectIconSource::File { file_name: "logo.png".into() });
    assert!(icon_files(&c).is_empty(), "a preview stores nothing");

    c.project("p1", "Shop").await;
    let project = c
        .core
        .project_icon_set_data(SetProjectIconDataRequest { project_id: "p1".into(), icon: preview.clone() })
        .await
        .unwrap();
    assert_eq!(project.icon, Some(preview), "what was shown is what is stored");
    assert_eq!(icon_files(&c), ["p1.png"]);

    // A preview that fails says why, and set_data re-checks what the UI sends.
    let bad = c.file("bad.png", b"not an image");
    let err = c.core.project_icon_preview(PreviewProjectIconRequest { input: IconInput::File { path: bad } }).await.unwrap_err();
    assert_eq!(err.kind, ErrorKind::InvalidInput);
    let forged = ProjectIcon {
        data_url: "data:image/png;base64,PGh0bWw+PC9odG1sPg==".into(),
        source: ProjectIconSource::File { file_name: "x.png".into() },
    };
    let err = c
        .core
        .project_icon_set_data(SetProjectIconDataRequest { project_id: "p1".into(), icon: forged })
        .await
        .unwrap_err();
    assert_eq!(err.kind, ErrorKind::InvalidInput);
    assert_eq!(icon_files(&c), ["p1.png"], "a refused icon leaves the stored one");
}

#[tokio::test]
async fn deleting_a_project_removes_its_icon() {
    let c = ctx();
    c.project("p1", "Shop").await;
    let path = c.file("logo.png", &png_bytes(16, 16));
    c.icon_from_file("p1", &path).await.unwrap();
    c.icon_from_file(DEFAULT_PROJECT_ID, &path).await.unwrap();
    assert_eq!(icon_files(&c), ["default.png", "p1.png"]);
    c.core.projects_delete(DeleteProjectRequest { id: "p1".into() }).await.unwrap();
    assert_eq!(icon_files(&c), ["default.png"]);
}

/// Serves `/logo.png` and `/` (a page without an icon) on 127.0.0.1.
fn icon_server() -> String {
    let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
    let base = format!("http://{}", server.server_addr().to_ip().unwrap());
    std::thread::spawn(move || {
        for req in server.incoming_requests() {
            let response = match req.url() {
                "/logo.png" => tiny_http::Response::from_data(png_bytes(200, 200)),
                "/site" => tiny_http::Response::from_data(
                    br#"<html><head><link rel="icon" href="/logo.png" sizes="200x200"></head></html>"#.to_vec(),
                )
                .with_header(tiny_http::Header::from_bytes("Content-Type", "text/html").unwrap()),
                "/" => tiny_http::Response::from_data(b"<!doctype html><html><head></head></html>".to_vec()).with_header(
                    tiny_http::Header::from_bytes("Content-Type", "text/html").unwrap(),
                ),
                _ => tiny_http::Response::from_data(b"no".to_vec()).with_status_code(404),
            };
            let _ = req.respond(response);
        }
    });
    base
}

#[tokio::test]
async fn icons_from_urls() {
    let c = ctx();
    let base = icon_server();
    let url = format!("{base}/logo.png");
    let project = c
        .core
        .project_icon_set_url(SetProjectIconUrlRequest { project_id: DEFAULT_PROJECT_ID.into(), url: url.clone() })
        .await
        .unwrap();
    let icon = project.icon.unwrap();
    assert_eq!(icon.source, ProjectIconSource::Url { url });
    assert!(icon.data_url.starts_with("data:image/png;base64,"));

    for (path, kind) in [("/missing.png", ErrorKind::InvalidInput), ("/", ErrorKind::InvalidInput)] {
        let err = c
            .core
            .project_icon_set_url(SetProjectIconUrlRequest { project_id: DEFAULT_PROJECT_ID.into(), url: format!("{base}{path}") })
            .await
            .unwrap_err();
        assert_eq!(err.kind, kind, "{path}");
        if path == "/" {
            // A page without an icon (and no /favicon.ico): the page error and its hint.
            assert!(err.hint.as_deref().unwrap_or("").contains("address of the image"), "{err:?}");
        }
    }
    let err = c
        .core
        .project_icon_set_url(SetProjectIconUrlRequest { project_id: DEFAULT_PROJECT_ID.into(), url: "ftp://x/y.png".into() })
        .await
        .unwrap_err();
    assert_eq!(err.kind, ErrorKind::InvalidInput);
    assert_eq!(c.core.projects_list().await.unwrap()[0].icon.as_ref().unwrap(), &icon, "failures keep the icon");

    // A site's address uses the site's icon; the source is what was entered.
    let site = format!("{base}/site");
    let project = c
        .core
        .project_icon_set_url(SetProjectIconUrlRequest { project_id: DEFAULT_PROJECT_ID.into(), url: site.clone() })
        .await
        .unwrap();
    assert_eq!(project.icon.unwrap().source, ProjectIconSource::Url { url: site });
}

#[tokio::test]
async fn desktop_grants_are_opt_in_and_local_to_one_target() {
    let c = ctx();
    let mut p = profile("cli", DEFAULT_PROJECT_ID);
    assert_eq!(c.save(p.clone()).await.unwrap().cli_access, CliAccess::Disabled);
    let save = |profile, cli_access| c.core.connections_save(SaveConnectionRequest {
        profile, cli_access, password: PasswordChange::Keep,
    });
    let approved = save(p.clone(), Some(CliAccess::Catalog)).await.unwrap();
    assert_eq!(approved.cli_access, CliAccess::Catalog);
    p.name = "New name".into();
    assert_eq!(save(p.clone(), None).await.unwrap().cli_access, CliAccess::Catalog);
    let copy = c.core.connections_duplicate(DuplicateConnectionRequest {
        id: p.id.clone(), new_id: "copy".into(), name: "Copy".into(),
    }).await.unwrap();
    assert_eq!(copy.cli_access, CliAccess::Disabled);
    p.port += 1;
    let changed = save(p.clone(), Some(CliAccess::Catalog)).await.unwrap();
    assert_eq!(changed.cli_access, CliAccess::Disabled);
    save(p.clone(), Some(CliAccess::ReadOnly)).await.unwrap();
    assert_eq!(c.save(p).await.unwrap().cli_access, CliAccess::Disabled);
}
