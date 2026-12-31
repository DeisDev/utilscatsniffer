//! Reads the values of spreadsheets and writes them as Excel, CSV, JSON, HTML and Markdown.

use std::fmt::Write;
use std::io::Cursor;

use calamine::{Data, ExcelDateTime, Reader, SheetVisible, open_workbook_auto_from_rs};
use rust_xlsxwriter::{Format, Workbook as Excel};
use serde_json::{Map, Value, json};
use wasm_bindgen::prelude::*;

enum Cell {
    Empty,
    Text(String),
    Number(f64),
    Bool(bool),
    /// Excel's day number and the date as text.
    Date(f64, String),
}

struct Sheet {
    name: String,
    rows: Vec<Vec<Cell>>,
}

#[wasm_bindgen]
pub struct Workbook {
    sheets: Vec<Sheet>,
}

/// Messages here are codes that the page translates.
fn code(name: &str) -> JsError {
    JsError::new(name)
}

fn number(value: f64) -> String {
    // Hides digits such as 0.30000000000000004, like spreadsheets do.
    let short: f64 = format!("{value:.14e}").parse().unwrap_or(value);
    format!("{short}")
}

impl Cell {
    fn text(&self) -> String {
        match self {
            Cell::Empty => String::new(),
            Cell::Text(text) | Cell::Date(_, text) => text.clone(),
            Cell::Number(value) => number(*value),
            Cell::Bool(value) => if *value { "TRUE" } else { "FALSE" }.into(),
        }
    }

    fn json(&self) -> Value {
        match self {
            Cell::Empty => Value::Null,
            Cell::Text(text) | Cell::Date(_, text) => json!(text),
            Cell::Number(value) if value.fract() == 0.0 && value.abs() < 9e15 => json!(*value as i64),
            Cell::Number(value) => number(*value).parse::<f64>().map_or(Value::Null, |short| json!(short)),
            Cell::Bool(value) => json!(value),
        }
    }

    fn from_json(value: &Value) -> Cell {
        match value {
            Value::Null => Cell::Empty,
            Value::Bool(value) => Cell::Bool(*value),
            Value::Number(value) => value.as_f64().map_or(Cell::Empty, Cell::Number),
            Value::String(text) => Cell::Text(text.clone()),
            other => Cell::Text(other.to_string()),
        }
    }

    /// Turns text into a number when it is written exactly like one. `007` and long IDs stay text.
    fn from_text(text: &str) -> Cell {
        if text.is_empty() {
            return Cell::Empty;
        }
        let digits = text.strip_prefix('-').unwrap_or(text);
        let plain = digits.bytes().all(|b| b.is_ascii_digit() || b == b'.');
        let padded = digits.len() > 1 && digits.starts_with('0') && !digits.starts_with("0.");
        if plain && !padded && digits.len() <= 15 && digits.starts_with(|c: char| c.is_ascii_digit()) && !digits.ends_with('.') {
            if let Ok(value) = text.parse() {
                return Cell::Number(value);
            }
        }
        Cell::Text(text.into())
    }
}

fn date(value: &ExcelDateTime) -> Cell {
    let serial = value.as_f64();
    if value.is_duration() {
        let seconds = (serial * 86400.0).round() as i64;
        return Cell::Text(format!("{}:{:02}:{:02}", seconds / 3600, seconds / 60 % 60, seconds % 60));
    }
    let (y, m, d, h, min, s, _) = value.to_ymd_hms_milli();
    let day = format!("{y:04}-{m:02}-{d:02}");
    let time = format!("{h:02}:{min:02}:{s:02}");
    Cell::Date(
        serial,
        if serial < 1.0 {
            time
        } else if serial.fract() == 0.0 {
            day
        } else {
            format!("{day} {time}")
        },
    )
}

fn from_data(data: &Data) -> Cell {
    match data {
        Data::Empty => Cell::Empty,
        Data::Int(value) => Cell::Number(*value as f64),
        Data::Float(value) => Cell::Number(*value),
        Data::String(text) if text.is_empty() => Cell::Empty,
        Data::String(text) => Cell::Text(text.clone()),
        Data::Bool(value) => Cell::Bool(*value),
        Data::DateTime(value) => date(value),
        Data::DateTimeIso(text) | Data::DurationIso(text) => Cell::Text(text.replace('T', " ")),
        Data::Error(error) => Cell::Text(error.to_string()),
    }
}

fn decode(bytes: &[u8]) -> String {
    let (text, _, broken) = encoding_rs::UTF_8.decode(bytes);
    // Files from Excel are often in the old Windows encoding.
    if broken { encoding_rs::WINDOWS_1252.decode(bytes).0.into_owned() } else { text.into_owned() }
}

/// The separator that splits the first lines most evenly.
fn separator(text: &str) -> u8 {
    let lines: Vec<&str> = text.lines().filter(|line| !line.trim().is_empty()).take(20).collect();
    let score = |separator: u8| {
        let counts: Vec<usize> = lines
            .iter()
            .map(|line| {
                let mut quoted = false;
                line.bytes().filter(|&b| { if b == b'"' { quoted = !quoted }; b == separator && !quoted }).count()
            })
            .collect();
        let first = counts.first().copied().unwrap_or(0);
        (counts.iter().filter(|&&count| count == first && first > 0).count(), first)
    };
    [b',', b';', b'\t', b'|'].into_iter().rev().max_by_key(|&s| score(s)).unwrap_or(b',')
}

fn read_text(bytes: &[u8], name: &str) -> Result<Vec<Sheet>, JsError> {
    let text = decode(bytes);
    let mut reader = csv::ReaderBuilder::new().has_headers(false).flexible(true).delimiter(separator(&text)).from_reader(text.as_bytes());
    let mut rows = Vec::new();
    for record in reader.records() {
        rows.push(record.map_err(|_| code("decode"))?.iter().map(Cell::from_text).collect());
    }
    Ok(vec![Sheet { name: name.into(), rows }])
}

fn table(items: &[Value]) -> Vec<Vec<Cell>> {
    let mut columns: Vec<&String> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for key in items.iter().filter_map(Value::as_object).flat_map(Map::keys) {
        if seen.insert(key) {
            columns.push(key);
        }
    }
    let mut rows = Vec::new();
    if !columns.is_empty() {
        rows.push(columns.iter().map(|name| Cell::Text((*name).clone())).collect());
    }
    for item in items {
        rows.push(match item {
            Value::Array(values) => values.iter().map(Cell::from_json).collect(),
            Value::Object(fields) => columns.iter().map(|&name| fields.get(name).map_or(Cell::Empty, Cell::from_json)).collect(),
            other => vec![Cell::from_json(other)],
        });
    }
    rows
}

fn read_json(bytes: &[u8], name: &str) -> Result<Vec<Sheet>, JsError> {
    let value: Value = serde_json::from_str(decode(bytes).trim_start_matches('\u{feff}')).map_err(|_| code("decode"))?;
    match &value {
        Value::Array(items) => Ok(vec![Sheet { name: name.into(), rows: table(items) }]),
        // An object of lists is a workbook with several sheets.
        Value::Object(sheets) if !sheets.is_empty() && sheets.values().all(Value::is_array) => {
            Ok(sheets.iter().map(|(name, items)| Sheet { name: name.clone(), rows: table(items.as_array().unwrap()) }).collect())
        }
        Value::Object(_) => Ok(vec![Sheet { name: name.into(), rows: table(std::slice::from_ref(&value)) }]),
        _ => Err(code("decode")),
    }
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// Sheet names in Excel are short and miss a few characters.
fn excel_name(name: &str, used: &mut Vec<String>) -> String {
    let clean: String = name.chars().map(|c| if "[]:*?/\\".contains(c) { '_' } else { c }).collect();
    let clean = clean.trim_matches('\'');
    let clean = if clean.is_empty() { "Sheet" } else { clean };
    let mut candidate: String = clean.chars().take(31).collect();
    let mut n = 2;
    while used.contains(&candidate.to_lowercase()) {
        let end = format!(" ({n})");
        candidate = clean.chars().take(31 - end.len()).collect::<String>() + &end;
        n += 1;
    }
    used.push(candidate.to_lowercase());
    candidate
}

#[wasm_bindgen]
impl Workbook {
    /// `name` is used for the only sheet of files that do not name theirs.
    #[wasm_bindgen(constructor)]
    pub fn new(bytes: Vec<u8>, extension: &str, name: &str) -> Result<Workbook, JsError> {
        let sheets = match extension {
            "csv" | "tsv" | "tab" | "txt" => read_text(&bytes, name)?,
            "json" => read_json(&bytes, name)?,
            _ => {
                // Encrypted workbooks are wrapped into the container of old Office files.
                let wide: Vec<u8> = "EncryptedPackage".bytes().flat_map(|b| [b, 0]).collect();
                let locked = bytes.starts_with(&[0xd0, 0xcf, 0x11, 0xe0]) && bytes.windows(wide.len()).any(|part| part == wide);
                let mut book = open_workbook_auto_from_rs(Cursor::new(bytes)).map_err(|_| code(if locked { "password" } else { "decode" }))?;
                let hidden: Vec<String> = book.sheets_metadata().iter().filter(|s| s.visible != SheetVisible::Visible).map(|s| s.name.clone()).collect();
                let mut sheets = Vec::new();
                for name in book.sheet_names() {
                    if hidden.contains(&name) {
                        continue;
                    }
                    let Ok(range) = book.worksheet_range(&name) else { continue };
                    let (top, left) = range.start().unwrap_or((0, 0));
                    // The range starts at the first used cell, but the empty ones before it count.
                    let mut rows: Vec<Vec<Cell>> = (0..top).map(|_| Vec::new()).collect();
                    rows.extend(range.rows().map(|row| (0..left).map(|_| Cell::Empty).chain(row.iter().map(from_data)).collect()));
                    sheets.push(Sheet { name, rows });
                }
                sheets
            }
        };
        if sheets.is_empty() { Err(code("decode")) } else { Ok(Workbook { sheets }) }
    }

    pub fn names(&self) -> Vec<String> {
        self.sheets.iter().map(|sheet| sheet.name.clone()).collect()
    }

    pub fn row_count(&self, sheet: usize) -> usize {
        self.sheets[sheet].rows.len()
    }

    /// The first rows as a JSON list of lists of texts, for showing them.
    pub fn preview(&self, sheet: usize, rows: usize, columns: usize) -> String {
        let rows: Vec<Vec<String>> = self.sheets[sheet].rows.iter().take(rows).map(|row| row.iter().take(columns).map(Cell::text).collect()).collect();
        json!(rows).to_string()
    }

    pub fn excel(&self) -> Result<Vec<u8>, JsError> {
        let mut book = Excel::new();
        let (day, time, moment) = (Format::new().set_num_format("yyyy-mm-dd"), Format::new().set_num_format("hh:mm:ss"), Format::new().set_num_format("yyyy-mm-dd hh:mm:ss"));
        let mut used = Vec::new();
        for sheet in &self.sheets {
            let page = book.add_worksheet();
            page.set_name(excel_name(&sheet.name, &mut used)).map_err(|_| code("encode"))?;
            for (y, row) in sheet.rows.iter().enumerate() {
                for (x, cell) in row.iter().enumerate() {
                    let (y, x) = (y as u32, u16::try_from(x).map_err(|_| code("sheetTooBig"))?);
                    match cell {
                        Cell::Empty => continue,
                        // A cell holds this many characters at most.
                        Cell::Text(text) if text.len() > 32767 => page.write_string(y, x, text.chars().take(32767).collect::<String>()),
                        Cell::Text(text) => page.write_string(y, x, text),
                        Cell::Number(value) => page.write_number(y, x, *value),
                        Cell::Bool(value) => page.write_boolean(y, x, *value),
                        Cell::Date(serial, _) => page.write_number_with_format(y, x, *serial, if *serial < 1.0 { &time } else if serial.fract() == 0.0 { &day } else { &moment }),
                    }
                    .map_err(|_| code("sheetTooBig"))?;
                }
            }
            page.autofit();
        }
        book.save_to_buffer().map_err(|_| code("encode"))
    }

    pub fn csv(&self, sheet: usize, separator: char) -> Result<Vec<u8>, JsError> {
        // Without this mark, Excel misreads letters outside of English.
        let mut out = "\u{feff}".as_bytes().to_vec();
        let mut writer = csv::WriterBuilder::new().flexible(true).delimiter(separator as u8).terminator(csv::Terminator::CRLF).from_writer(&mut out);
        for row in &self.sheets[sheet].rows {
            if row.is_empty() {
                writer.write_record([""]).map_err(|_| code("encode"))?;
            } else {
                writer.write_record(row.iter().map(Cell::text)).map_err(|_| code("encode"))?;
            }
        }
        writer.flush().map_err(|_| code("encode"))?;
        drop(writer);
        Ok(out)
    }

    /// Rows become objects named after the first row. Several sheets become an object of lists.
    pub fn json(&self) -> Result<Vec<u8>, JsError> {
        let list = |sheet: &Sheet| {
            let mut rows = sheet.rows.iter().skip_while(|row| row.iter().all(|cell| matches!(cell, Cell::Empty)));
            let mut names: Vec<String> = Vec::new();
            for (i, cell) in rows.next().into_iter().flatten().enumerate() {
                let text = cell.text();
                let base = if text.is_empty() { format!("column{}", i + 1) } else { text };
                let mut name = base.clone();
                let mut n = 2;
                while names.contains(&name) {
                    name = format!("{base}_{n}");
                    n += 1;
                }
                names.push(name);
            }
            let objects = rows.map(|row| {
                let mut object = Map::new();
                for (i, cell) in row.iter().enumerate() {
                    object.insert(names.get(i).cloned().unwrap_or_else(|| format!("column{}", i + 1)), cell.json());
                }
                Value::Object(object)
            });
            Value::Array(objects.collect())
        };
        let value = match &self.sheets[..] {
            [only] => list(only),
            all => Value::Object(all.iter().map(|sheet| (sheet.name.clone(), list(sheet))).collect()),
        };
        serde_json::to_vec_pretty(&value).map_err(|_| code("encode"))
    }

    pub fn html(&self, title: &str) -> String {
        let mut out = format!(
            "<!DOCTYPE html>\n<html>\n<head>\n<meta charset=\"utf-8\">\n<title>{}</title>\n<style>body{{font-family:sans-serif}}table{{border-collapse:collapse;margin-bottom:2em}}td{{border:1px solid #999;padding:.2em .5em;vertical-align:top}}.n{{text-align:right}}</style>\n</head>\n<body>\n",
            escape(title)
        );
        for sheet in &self.sheets {
            if self.sheets.len() > 1 {
                let _ = writeln!(out, "<h2>{}</h2>", escape(&sheet.name));
            }
            out.push_str("<table>\n");
            for row in &sheet.rows {
                out.push_str("<tr>");
                for cell in row {
                    let class = if matches!(cell, Cell::Number(_)) { " class=\"n\"" } else { "" };
                    let _ = write!(out, "<td{class}>{}</td>", escape(&cell.text()).replace('\n', "<br>"));
                }
                out.push_str("</tr>\n");
            }
            out.push_str("</table>\n");
        }
        out + "</body>\n</html>\n"
    }

    pub fn markdown(&self) -> String {
        let mut out = String::new();
        for sheet in &self.sheets {
            if self.sheets.len() > 1 {
                let _ = writeln!(out, "## {}\n", sheet.name);
            }
            let width = sheet.rows.iter().map(Vec::len).max().unwrap_or(0);
            for (y, row) in sheet.rows.iter().enumerate() {
                for x in 0..width {
                    let text = row.get(x).map_or(String::new(), Cell::text);
                    let _ = write!(out, "| {} ", text.replace('|', "\\|").replace('\n', "<br>"));
                }
                out.push_str("|\n");
                if y == 0 {
                    out.push_str(&"| --- ".repeat(width));
                    out.push_str("|\n");
                }
            }
            out.push('\n');
        }
        out
    }
}

/// Removes the password from a Word, Excel or PowerPoint file.
#[wasm_bindgen]
pub fn unlock(bytes: Vec<u8>, password: &str) -> Result<Vec<u8>, JsError> {
    let plain = office_crypto::decrypt_from_bytes(bytes, password).map_err(|_| code("wrongPassword"))?;
    // Some files do not say whether a password is right, but the result has to be a ZIP.
    if plain.starts_with(b"PK") { Ok(plain) } else { Err(code("wrongPassword")) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn book(text: &str, extension: &str) -> Workbook {
        Workbook::new(text.as_bytes().to_vec(), extension, "Data").ok().unwrap()
    }

    #[test]
    fn keeps_values_through_excel() {
        let first = book("name;amount;code\n\"a;b\";1.5;007\nü;-3;12345678901234567890\n", "csv");
        let second = Workbook::new(first.excel().ok().unwrap(), "xlsx", "").ok().unwrap();
        assert_eq!(second.names(), ["Data"]);
        let expected = r#"[["name","amount","code"],["a;b","1.5","007"],["ü","-3","12345678901234567890"]]"#;
        assert_eq!(second.preview(0, 10, 10), expected);
    }

    #[test]
    fn reads_json_with_missing_fields() {
        let made = book(r#"[{"a":1},{"b":"x","a":null}]"#, "json");
        assert_eq!(made.preview(0, 10, 10), r#"[["a","b"],["1",""],["","x"]]"#);
        assert_eq!(made.markdown(), "| a | b |\n| --- | --- |\n| 1 |  |\n|  | x |\n\n");
    }
}
