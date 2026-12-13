mod args;
mod error;
mod output;

use args::{Cli, Command, Connections};
use clap::{CommandFactory, Parser};
use datadan_core::access::{self, Selector, Snapshot};
use datadan_core::driver::RunControl;
use datadan_core::model::CliAccess;
use datadan_core::operations::{self, Catalog, MAX_BYTES, MAX_INPUT, Operation, ReadOnlyQuery};
use datadan_core::secrets::{KEYCHAIN_SERVICE, KeyringSecretStore, SecretStore};
use error::{Failure, IO, USAGE};
use output::View;
use serde_json::json;
use std::io::{self, IsTerminal, Read, Write};
use std::path::PathBuf;
use std::process::{ExitCode, Stdio};
use std::sync::Arc;
use std::time::Duration;
use tokio::time::{Instant, timeout};

// The development bridge uses an isolated folder and in-memory secrets.
// Never combine a custom profile source with the real OS keychain.
fn stores() -> Result<(PathBuf, Arc<dyn SecretStore>), Failure> {
    #[cfg(debug_assertions)]
    if let Some(dir) = std::env::var_os("DATADAN_DEV_DATA_DIR") {
        return Ok((dir.into(), Arc::new(datadan_core::secrets::MemorySecretStore::new())));
    }
    Ok((access::data_dir()?, Arc::new(KeyringSecretStore::new(KEYCHAIN_SERVICE))))
}

fn launch() -> Result<Vec<u8>, Failure> {
    let fail = || {
        Failure(
            1,
            "desktop",
            "Cannot launch Desktop. Repair the command in Settings.",
            None,
        )
    };
    let exe = std::env::current_exe()
        .and_then(std::fs::canonicalize)
        .map_err(|_| fail())?;
    let dir = exe.parent().ok_or_else(fail)?;
    #[cfg(target_os = "macos")]
    let mut command = {
        let bundle = dir
            .ancestors()
            .nth(2)
            .filter(|p| p.extension().is_some_and(|s| s == "app"))
            .ok_or_else(fail)?;
        let mut cmd = std::process::Command::new("/usr/bin/open");
        cmd.arg(bundle);
        cmd
    };
    #[cfg(not(target_os = "macos"))]
    let mut command = std::process::Command::new(dir.join(format!("datadan{}", std::env::consts::EXE_SUFFIX)));
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| fail())?;
    Ok(vec![])
}

fn read_sql(sql: Option<String>, file: Option<PathBuf>) -> Result<String, Failure> {
    let s = if let Some(arg) = sql.filter(|s| s != "-") {
        arg
    } else {
        let input: Box<dyn Read> = if let Some(path) = file.filter(|p| p.as_os_str() != "-") {
            Box::new(std::fs::File::open(path).map_err(|_| IO)?)
        } else {
            if io::stdin().is_terminal() {
                return Err(USAGE);
            }
            Box::new(io::stdin())
        };
        let mut s = String::new();
        input
            .take(MAX_INPUT as u64 + 1)
            .read_to_string(&mut s)
            .map_err(|_| IO)?;
        s
    };
    if s.len() > MAX_INPUT || s.trim().is_empty() || s.contains('\0') {
        return Err(USAGE);
    }
    Ok(s)
}

async fn run(cli: Cli) -> Result<Vec<u8>, Failure> {
    let json = cli.json;
    let (target, op, view, limit) = match cli.command {
        Command::App => return launch(),
        Command::Completions { shell } => {
            let mut buf = Vec::new();
            clap_complete::generate(shell, &mut Cli::command(), "datadan", &mut buf);
            return Ok(buf);
        }
        Command::Projects { .. } => {
            let snapshot = Snapshot::load(&stores()?.0)?;
            return output::list(
                "projects",
                &["id", "name"],
                snapshot
                    .projects()
                    .map(|(id, name)| json!({"id":id,"name":name}))
                    .collect(),
                json,
            );
        }
        Command::Connections {
            action: Connections::List { project },
        } => {
            let snapshot = Snapshot::load(&stores()?.0)?;
            let items=snapshot.connections(project.as_deref())?.into_iter().map(|c|json!({
                "id":c.id,"projectId":c.project_id,"name":c.name,"database":c.database,
                "access":match c.access {CliAccess::ReadOnly=>"readOnly",CliAccess::Catalog=>"catalog",CliAccess::Disabled=>unreachable!()}
            })).collect();
            return output::list(
                "connections",
                &["id", "projectId", "name", "database", "access"],
                items,
                json,
            );
        }
        Command::Schemas(target) => (target, Operation::Catalog(Catalog::Schemas), View::Default, MAX_BYTES),
        Command::Objects { target, schema } => (
            target,
            Operation::Catalog(Catalog::Objects(schema)),
            View::Default,
            MAX_BYTES,
        ),
        cmd @ (Command::Describe(_) | Command::Indexes(_) | Command::Relationships(_)) => {
            let (obj, view) = match cmd {
                Command::Describe(o) => (o, View::Default),
                Command::Indexes(o) => (o, View::Indexes),
                Command::Relationships(o) => (o, View::Relationships),
                _ => unreachable!(),
            };
            let object = obj.reference().ok_or(USAGE)?;
            (
                obj.target,
                Operation::Catalog(Catalog::Details(object)),
                view,
                MAX_BYTES,
            )
        }
        Command::Query {
            target,
            sql,
            file,
            max_rows,
            max_bytes,
        } => {
            let sql = read_sql(sql, file)?;
            let deadline = Instant::now() + Duration::from_millis(target.timeout_ms);
            (
                target,
                Operation::Query(ReadOnlyQuery {
                    sql,
                    params: vec![],
                    max_rows: max_rows as usize,
                    max_bytes: max_bytes as usize,
                    deadline,
                }),
                View::Default,
                max_bytes as usize,
            )
        }
    };
    let (dir, secrets) = stores()?;
    let selector = Selector {
        project: target.project,
        connection: target.connection,
        database: target.database,
    };
    let control = RunControl::new();
    let deadline = Instant::now() + Duration::from_millis(target.timeout_ms);
    let run = operations::execute(&dir, secrets, &selector, op, control.clone(), deadline);
    tokio::pin!(run);
    let error = tokio::select! {
        result=&mut run=>return output::render(result?,view,json,limit),
        _=tokio::signal::ctrl_c()=>datadan_core::error::AppError::cancelled(),
        _=tokio::time::sleep_until(deadline)=>{control.mark_timed_out();datadan_core::error::AppError::timed_out()},
    };
    let _ = timeout(Duration::from_secs(2), async {
        control.cancel().await;
        run.await
    })
    .await;
    Err(error.into())
}

fn main() -> ExitCode {
    let json = std::env::args_os().any(|a| a == "--json");
    let result = match Cli::try_parse() {
        Ok(cli) => {
            let runtime = tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .enable_all()
                .build()
                .expect("runtime");
            let result = runtime.block_on(run(cli));
            // Never wait indefinitely for a blocked OS keychain call.
            runtime.shutdown_timeout(Duration::from_millis(100));
            result
        }
        Err(e) if !e.use_stderr() => Ok(e.to_string().into_bytes()),
        Err(_) => Err(USAGE),
    };
    let result = result.and_then(|out| {
        let mut stdout = io::stdout().lock();
        match stdout.write_all(&out).and_then(|_| stdout.flush()) {
            Err(e) if e.kind() != io::ErrorKind::BrokenPipe => Err(IO),
            _ => Ok(()),
        }
    });
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            let _ = writeln!(io::stderr(), "{}", e.diagnostic(json));
            ExitCode::from(e.0)
        }
    }
}
