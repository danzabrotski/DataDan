//! Building a tokio-postgres `Config` and a native-tls connector from
//! [`ConnectParams`], and opening single connections whose notices are
//! forwarded to a channel.

use std::time::Duration;

use futures_util::StreamExt;
use native_tls::{Certificate, TlsConnector};
use postgres_native_tls::MakeTlsConnector;
use tokio::sync::mpsc;
use tokio_postgres::config::SslMode as PgSslMode;
use tokio_postgres::{AsyncMessage, Client, Config};

use super::errors::{Phase, classify_error, notice_from};
use crate::driver::ConnectParams;
use crate::error::{AppError, ErrorKind};
use crate::model::{Notice, SslMode, SslSettings};

/// Notices kept per console run; further ones are dropped.
pub const NOTICE_BUFFER: usize = 1000;

/// Everything needed to open connections to one database.
#[derive(Clone)]
pub struct ConnectTarget {
    pub config: Config,
    pub tls: MakeTlsConnector,
    /// `host:port`, for messages.
    pub endpoint: String,
    pub timeout: Option<Duration>,
    pub ssl_mode: SslMode,
}

fn tls_error(message: impl Into<String>, detail: impl Into<String>) -> AppError {
    AppError::new(ErrorKind::Tls, message)
        .with_detail(detail)
        .with_hint("Check the SSL mode and the CA certificate file.")
}

fn load_ca(path: &str) -> Result<Vec<Certificate>, AppError> {
    let bytes = std::fs::read(path)
        .map_err(|e| tls_error(format!("Couldn't read the CA certificate file {path}."), e.to_string()))?;
    let certs = Certificate::stack_from_pem(&bytes)
        .or_else(|_| Certificate::from_der(&bytes).map(|c| vec![c]))
        .map_err(|e| tls_error(format!("{path} isn't a PEM or DER certificate."), e.to_string()))?;
    if certs.is_empty() {
        return Err(tls_error(format!("{path} contains no certificate."), "no PEM blocks found"));
    }
    Ok(certs)
}

/// libpq semantics on native-tls: `prefer`/`require` don't verify (unless
/// `require` has a CA file, then it verifies the chain like `verify-ca`),
/// `verify-ca` verifies the chain but not the host name, `verify-full` both.
pub fn tls_connector(ssl: &SslSettings) -> Result<MakeTlsConnector, AppError> {
    let ca = match ssl.ca_cert_path.as_deref().map(str::trim) {
        Some(path) if !path.is_empty() && ssl.mode != SslMode::Disable && ssl.mode != SslMode::Prefer => {
            Some(load_ca(path)?)
        }
        _ => None,
    };
    fn trust(builder: &mut native_tls::TlsConnectorBuilder, certs: Vec<Certificate>) {
        for cert in certs {
            builder.add_root_certificate(cert);
        }
        builder.disable_built_in_roots(true);
    }
    let mut builder = TlsConnector::builder();
    match (ssl.mode, ca) {
        (SslMode::Disable, _) => {}
        (SslMode::Prefer, _) | (SslMode::Require, None) => {
            builder.danger_accept_invalid_certs(true);
            builder.danger_accept_invalid_hostnames(true);
        }
        (SslMode::Require | SslMode::VerifyCa, ca) => {
            if let Some(certs) = ca {
                trust(&mut builder, certs);
            }
            builder.danger_accept_invalid_hostnames(true);
        }
        (SslMode::VerifyFull, ca) => {
            if let Some(certs) = ca {
                trust(&mut builder, certs);
            }
        }
    }
    let connector = builder
        .build()
        .map_err(|e| tls_error("Couldn't set up TLS for this connection.", e.to_string()))?;
    Ok(MakeTlsConnector::new(connector))
}

fn endpoint(host: &str, port: u16) -> String {
    if host.contains(':') && !host.starts_with('[') && !host.starts_with('/') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    }
}

pub fn target(params: &ConnectParams) -> Result<ConnectTarget, AppError> {
    let mut config = Config::new();
    config
        .host(params.host.trim())
        .port(params.port)
        .dbname(&params.database)
        .user(&params.user)
        .application_name("DataDan")
        .keepalives(true)
        .keepalives_idle(Duration::from_secs(30))
        .ssl_mode(match params.ssl.mode {
            SslMode::Disable => PgSslMode::Disable,
            SslMode::Prefer => PgSslMode::Prefer,
            _ => PgSslMode::Require,
        });
    if let Some(password) = &params.password {
        config.password(password.expose());
    }
    if let Some(timeout) = params.connect_timeout {
        config.connect_timeout(timeout);
    }
    if params.read_only {
        config.options("-c default_transaction_read_only=on");
    }
    Ok(ConnectTarget {
        config,
        tls: tls_connector(&params.ssl)?,
        endpoint: endpoint(params.host.trim(), params.port),
        timeout: params.connect_timeout,
        ssl_mode: params.ssl.mode,
    })
}

/// Opens one connection; its task forwards notices to `notices` (if any).
pub async fn connect(target: &ConnectTarget, notices: Option<mpsc::Sender<Notice>>) -> Result<Client, AppError> {
    let attempt = target.config.connect(target.tls.clone());
    let result = match target.timeout {
        Some(limit) => tokio::time::timeout(limit, attempt).await.map_err(|_| {
            AppError::new(ErrorKind::Timeout, format!("Timed out connecting to {}.", target.endpoint))
                .with_hint("Check the host and port, the network, or raise the connect timeout.")
        })?,
        None => attempt.await,
    };
    let (client, mut connection) =
        result.map_err(|e| classify_error(&e, Phase::Connect, &target.endpoint))?;
    tokio::spawn(async move {
        let mut messages = futures_util::stream::poll_fn(move |cx| connection.poll_message(cx));
        while let Some(message) = messages.next().await {
            match message {
                Ok(AsyncMessage::Notice(notice)) => {
                    if let Some(tx) = &notices {
                        let _ = tx.try_send(notice_from(&notice));
                    }
                }
                Ok(_) => {}
                Err(err) => {
                    tracing::debug!(closed = err.is_closed(), "console connection ended with an error");
                    break;
                }
            }
        }
    });
    Ok(client)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ssl(mode: SslMode, ca: Option<&str>) -> SslSettings {
        SslSettings { mode, ca_cert_path: ca.map(str::to_owned) }
    }

    #[test]
    fn builds_connectors_for_every_mode() {
        for mode in [SslMode::Disable, SslMode::Prefer, SslMode::Require, SslMode::VerifyCa, SslMode::VerifyFull] {
            assert!(tls_connector(&ssl(mode, None)).is_ok());
        }
    }

    #[test]
    fn missing_ca_file_is_a_tls_error() {
        let err = tls_connector(&ssl(SslMode::VerifyCa, Some("/nonexistent/ca.pem"))).err().unwrap();
        assert_eq!(err.kind, ErrorKind::Tls);
        assert!(err.message.contains("/nonexistent/ca.pem"));
        // prefer ignores the CA file, like libpq.
        assert!(tls_connector(&ssl(SslMode::Prefer, Some("/nonexistent/ca.pem"))).is_ok());
    }

    #[test]
    fn config_never_shows_the_password() {
        let params = ConnectParams {
            host: "db".into(),
            port: 5432,
            database: "d".into(),
            user: "u".into(),
            password: Some(crate::secrets::Secret::new("hunter2")),
            ssl: ssl(SslMode::Require, None),
            connect_timeout: Some(Duration::from_secs(5)),
            read_only: true,
        };
        assert!(!format!("{params:?}").contains("hunter2"));
        let t = target(&params).unwrap();
        assert!(!format!("{:?}", t.config).contains("hunter2"));
        assert_eq!(t.config.get_options(), Some("-c default_transaction_read_only=on"));
        assert_eq!(t.endpoint, "db:5432");
        assert_eq!(endpoint("::1", 5432), "[::1]:5432");
    }
}
