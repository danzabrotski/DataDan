//! Engine-agnostic pieces of `export_query`: turning text-format rows into a
//! streamed JSON array, and counting rows of a streamed CSV document.
//! Drivers feed these while they stream; nothing holds the whole result.

use tokio::io::{AsyncWrite, AsyncWriteExt};

use crate::error::AppError;
use crate::model::{Cell, ResultColumn, TypeCategory};

/// Writes `[{"col": value, ...}, ...]` row by row.
pub struct JsonArrayWriter {
    keys: Vec<String>,
    categories: Vec<TypeCategory>,
    rows: u64,
    buf: String,
}

impl JsonArrayWriter {
    pub fn new(columns: &[ResultColumn]) -> Self {
        JsonArrayWriter {
            keys: columns
                .iter()
                .map(|c| serde_json::to_string(&c.name).unwrap_or_else(|_| "\"?\"".into()))
                .collect(),
            categories: columns.iter().map(|c| c.category).collect(),
            rows: 0,
            buf: String::new(),
        }
    }

    pub fn rows(&self) -> u64 {
        self.rows
    }

    pub async fn begin<W: AsyncWrite + Unpin + ?Sized>(&mut self, out: &mut W) -> Result<(), AppError> {
        out.write_all(b"[").await.map_err(write_error)
    }

    pub async fn write_row<W: AsyncWrite + Unpin + ?Sized>(
        &mut self,
        out: &mut W,
        row: &[Cell],
    ) -> Result<(), AppError> {
        self.buf.clear();
        self.buf.push_str(if self.rows == 0 { "\n  {" } else { ",\n  {" });
        for (i, value) in row.iter().enumerate() {
            if i > 0 {
                self.buf.push_str(", ");
            }
            let key = self.keys.get(i).map(String::as_str).unwrap_or("\"?\"");
            self.buf.push_str(key);
            self.buf.push_str(": ");
            let category = self.categories.get(i).copied().unwrap_or(TypeCategory::Other);
            push_json_value(&mut self.buf, category, value.as_deref());
        }
        self.buf.push('}');
        self.rows += 1;
        out.write_all(self.buf.as_bytes()).await.map_err(write_error)
    }

    pub async fn finish<W: AsyncWrite + Unpin + ?Sized>(&mut self, out: &mut W) -> Result<(), AppError> {
        let tail: &[u8] = if self.rows == 0 { b"]\n" } else { b"\n]\n" };
        out.write_all(tail).await.map_err(write_error)
    }
}

/// Appends one value: booleans as `true/false`, numbers as JSON numbers
/// (NaN/Infinity as strings), json embedded, NULL as `null`, else a string.
pub fn push_json_value(buf: &mut String, category: TypeCategory, value: Option<&str>) {
    let Some(text) = value else {
        buf.push_str("null");
        return;
    };
    match category {
        TypeCategory::Boolean => match text {
            "t" | "true" => buf.push_str("true"),
            "f" | "false" => buf.push_str("false"),
            other => push_string(buf, other),
        },
        TypeCategory::Integer | TypeCategory::Float | TypeCategory::Numeric
            if is_json_number(text) =>
        {
            buf.push_str(text)
        }
        TypeCategory::Json if serde_json::from_str::<serde::de::IgnoredAny>(text).is_ok() => {
            buf.push_str(text)
        }
        _ => push_string(buf, text),
    }
}

fn push_string(buf: &mut String, text: &str) {
    buf.push_str(&serde_json::to_string(text).unwrap_or_else(|_| "\"\"".into()));
}

/// Whether `text` is a number in JSON grammar (`-?int(.frac)?(e[+-]?exp)?`).
pub fn is_json_number(text: &str) -> bool {
    let b = text.as_bytes();
    let mut i = 0;
    if b.get(i) == Some(&b'-') {
        i += 1;
    }
    match b.get(i) {
        Some(b'0') => i += 1,
        Some(c) if c.is_ascii_digit() => {
            while b.get(i).is_some_and(u8::is_ascii_digit) {
                i += 1;
            }
        }
        _ => return false,
    }
    if b.get(i) == Some(&b'.') {
        i += 1;
        let start = i;
        while b.get(i).is_some_and(u8::is_ascii_digit) {
            i += 1;
        }
        if i == start {
            return false;
        }
    }
    if matches!(b.get(i), Some(b'e' | b'E')) {
        i += 1;
        if matches!(b.get(i), Some(b'+' | b'-')) {
            i += 1;
        }
        let start = i;
        while b.get(i).is_some_and(u8::is_ascii_digit) {
            i += 1;
        }
        if i == start {
            return false;
        }
    }
    i == b.len()
}

/// Counts records of a streamed RFC 4180 CSV document (newlines inside
/// quoted fields don't end a record).
#[derive(Default)]
pub struct CsvRecordCounter {
    in_quotes: bool,
    records: u64,
    pending: bool,
}

impl CsvRecordCounter {
    pub fn feed(&mut self, chunk: &[u8]) {
        for &b in chunk {
            match b {
                b'"' => {
                    self.in_quotes = !self.in_quotes;
                    self.pending = true;
                }
                b'\n' if !self.in_quotes => {
                    self.records += 1;
                    self.pending = false;
                }
                _ => self.pending = true,
            }
        }
    }

    /// Records seen, including a last one without a trailing newline.
    pub fn records(&self) -> u64 {
        self.records + u64::from(self.pending)
    }
}

pub(crate) fn write_error(err: std::io::Error) -> AppError {
    AppError::storage("Couldn't write the export file.").with_detail(err.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn col(name: &str, category: TypeCategory) -> ResultColumn {
        ResultColumn { category, ..ResultColumn::untyped(name) }
    }

    #[test]
    fn json_values_by_category() {
        let mut b = String::new();
        push_json_value(&mut b, TypeCategory::Boolean, Some("t"));
        b.push(' ');
        push_json_value(&mut b, TypeCategory::Numeric, Some("12.50"));
        b.push(' ');
        push_json_value(&mut b, TypeCategory::Numeric, Some("NaN"));
        b.push(' ');
        push_json_value(&mut b, TypeCategory::Float, Some("-Infinity"));
        b.push(' ');
        push_json_value(&mut b, TypeCategory::Float, Some("1e+100"));
        b.push(' ');
        push_json_value(&mut b, TypeCategory::Json, Some(r#"{"a": [1, 2]}"#));
        b.push(' ');
        push_json_value(&mut b, TypeCategory::Text, None);
        b.push(' ');
        push_json_value(&mut b, TypeCategory::Text, Some("say \"hi\""));
        b.push(' ');
        push_json_value(&mut b, TypeCategory::Money, Some("$1.00"));
        assert_eq!(
            b,
            r#"true 12.50 "NaN" "-Infinity" 1e+100 {"a": [1, 2]} null "say \"hi\"" "$1.00""#
        );
    }

    #[test]
    fn json_number_grammar() {
        for ok in ["0", "-1", "12.5", "1e10", "1E-3", "-0.0"] {
            assert!(is_json_number(ok), "{ok}");
        }
        for bad in ["", "-", "01", "1.", ".5", "NaN", "Infinity", "1e", "+1", " 1"] {
            assert!(!is_json_number(bad), "{bad}");
        }
    }

    #[tokio::test]
    async fn writes_a_valid_array() {
        let mut out: Vec<u8> = Vec::new();
        let mut w = JsonArrayWriter::new(&[col("id", TypeCategory::Integer), col("ok", TypeCategory::Boolean)]);
        w.begin(&mut out).await.unwrap();
        w.write_row(&mut out, &[Some("1".into()), Some("f".into())]).await.unwrap();
        w.write_row(&mut out, &[Some("2".into()), None]).await.unwrap();
        w.finish(&mut out).await.unwrap();
        let parsed: serde_json::Value = serde_json::from_slice(&out).unwrap();
        assert_eq!(parsed, serde_json::json!([{"id": 1, "ok": false}, {"id": 2, "ok": null}]));
        assert_eq!(w.rows(), 2);

        let mut empty: Vec<u8> = Vec::new();
        let mut w = JsonArrayWriter::new(&[]);
        w.begin(&mut empty).await.unwrap();
        w.finish(&mut empty).await.unwrap();
        assert_eq!(serde_json::from_slice::<serde_json::Value>(&empty).unwrap(), serde_json::json!([]));
    }

    #[test]
    fn csv_counter_ignores_quoted_newlines() {
        let mut c = CsvRecordCounter::default();
        c.feed(b"id,text\n1,\"a\nb\"\n2,");
        c.feed(b"\"c\"\"d\"\n");
        assert_eq!(c.records(), 3);
        let mut c = CsvRecordCounter::default();
        c.feed(b"id\n1");
        assert_eq!(c.records(), 2);
    }
}
