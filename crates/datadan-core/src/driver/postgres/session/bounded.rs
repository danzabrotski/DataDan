use super::*;
use bytes::BytesMut;
use tokio::time::{Instant, timeout};
use tokio_postgres::types::{Format, IsNull, ToSql, Type, to_sql_checked};

// PostgreSQL infers the type (e.g. $1::date). Bind its text representation,
// including null, without ever substituting caller input in SQL.
struct Param(Option<String>);
impl std::fmt::Debug for Param {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("<parameter>")
    }
}
impl ToSql for Param {
    fn accepts(_: &Type) -> bool {
        true
    }
    fn encode_format(&self, _: &Type) -> Format {
        Format::Text
    }
    fn to_sql(&self, _: &Type, out: &mut BytesMut) -> Result<IsNull, Box<dyn std::error::Error + Sync + Send>> {
        match &self.0 {
            Some(s) => {
                out.extend_from_slice(s.as_bytes());
                Ok(IsNull::No)
            }
            None => Ok(IsNull::Yes),
        }
    }
    to_sql_checked!();
}

impl PgSession {
    pub(super) async fn bounded(
        &self,
        op: Operation,
        control: Arc<RunControl>,
        deadline: Instant,
    ) -> Result<Response, AppError> {
        let run = self.transaction(op, &control, deadline);
        tokio::pin!(run);
        tokio::select! {
            result = &mut run => match result {
                Err(e) if e.kind==ErrorKind::Cancelled && !control.is_cancelled() && e.code.as_deref()==Some("57014") => Err(AppError::timed_out()),
                other => other,
            },
            _ = tokio::time::sleep_until(deadline) => {
                control.mark_timed_out();
                let _ = timeout(Duration::from_secs(2),async { control.cancel().await; run.await }).await;
                Err(AppError::timed_out())
            }
        }
    }

    async fn transaction(
        &self,
        op: Operation,
        control: &RunControl,
        deadline: Instant,
    ) -> Result<Response, AppError> {
        let mut checkout = Checkout(Some(self.pooled().await?));
        let client = checkout.client();
        control.set_canceller(self.canceller(client.cancel_token()));
        let outcome = async {
            let ms = deadline
                .saturating_duration_since(Instant::now())
                .as_millis()
                .clamp(1, i32::MAX as u128);
            client
                .batch_execute(&format!("BEGIN READ ONLY; SET LOCAL statement_timeout = {ms}"))
                .await
                .map_err(|e| self.query_error(&e))?;
            if control.is_cancelled() {
                return Err(AppError::cancelled());
            }
            match op {
                Operation::Query(q) => self.fetch_rows(client, q, control).await.map(Response::Query),
                Operation::Catalog(Catalog::Schemas) => catalog::schemas(client).await.map(Response::Schemas),
                Operation::Catalog(Catalog::Objects(schema)) => {
                    catalog::objects(client, &schema).await.map(Response::Objects)
                }
                Operation::Catalog(Catalog::Details(object)) => catalog::details(client, &object)
                    .await
                    .map(|d| Response::Details(Box::new(d))),
            }
        }
        .await;
        control.clear_canceller();
        // Checkout detaches on any cleanup failure, including a dropped future.
        client
            .batch_execute("ROLLBACK")
            .await
            .map_err(|e| self.query_error(&e))?;
        checkout.release();
        outcome
    }

    async fn fetch_rows(&self, client: &Client, q: ReadOnlyQuery, control: &RunControl) -> Result<Rows, AppError> {
        let db = |e| self.query_error(&e);
        // Both parses use extended protocol, which rejects multiple statements
        // independently of our lexer. Only the cursor is executed.
        let statement = client.prepare(&q.sql).await.map_err(db)?;
        if statement.params().len() != q.params.len() {
            return Err(AppError::invalid_input("Wrong parameter count."));
        }
        let columns = statement.columns().iter().map(result_column).collect();
        let cursor = format!("DECLARE datadan_read NO SCROLL CURSOR FOR {}", q.sql);
        let params = q.params.into_iter().map(Param).collect::<Vec<_>>();
        let refs = params.iter().map(|p| p as &(dyn ToSql + Sync)).collect::<Vec<_>>();
        if control.is_cancelled() {
            return Err(AppError::cancelled());
        }
        client.execute(cursor.as_str(), &refs).await.map_err(db)?;
        let mut result = Rows {
            columns,
            rows: vec![],
            truncated: false,
        };
        let mut remaining = q.max_bytes;
        loop {
            if control.is_cancelled() {
                return Err(AppError::cancelled());
            }
            if Instant::now() >= q.deadline {
                return Err(AppError::timed_out());
            }
            let messages = client
                .simple_query("FETCH FORWARD 1 FROM datadan_read")
                .await
                .map_err(db)?;
            let Some(row) = messages.into_iter().find_map(|m| match m {
                SimpleQueryMessage::Row(r) => Some(r),
                _ => None,
            }) else {
                break;
            };
            if result.rows.len() == q.max_rows {
                result.truncated = true;
                break;
            }
            let size = (0..row.len())
                .map(|i| row.get(i).map_or(4, str::len) + 1)
                .sum::<usize>()
                + 2;
            if size > remaining {
                if result.rows.is_empty() {
                    return Err(AppError::invalid_input("Row exceeds output limit."));
                }
                result.truncated = true;
                break;
            }
            remaining -= size;
            result.rows.push(row_values(&row));
        }
        Ok(result)
    }
}
