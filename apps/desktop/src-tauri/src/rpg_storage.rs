//! A single local RPG document. Game rules and document upgrades belong to the shared domain.
use crate::library::LocalLibrary;
use crate::store::{lock_connection, StoreError};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{value::RawValue, Value};

const MAX_BYTES: usize = 4 * 1024 * 1024;
const MAX_REVISION: i64 = 9_007_199_254_740_991;

// An explicit empty row distinguishes a new library from a damaged or missing save.
pub(crate) const MIGRATION_13: &str = r#"
CREATE TABLE rpg_storage (
    singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
    revision INTEGER NOT NULL CHECK(revision BETWEEN 0 AND 9007199254740991),
    document TEXT,
    CHECK((revision = 0 AND document IS NULL) OR
          (revision > 0 AND document IS NOT NULL AND length(CAST(document AS BLOB)) BETWEEN 2 AND 4194304
           AND json_valid(document) AND json_type(document) = 'object'))
) STRICT;
INSERT INTO rpg_storage (singleton, revision, document) VALUES (1, 0, NULL);
"#;

#[derive(Debug, Serialize, PartialEq, Eq)]
pub(crate) enum Error {
    #[serde(rename = "rpg-invalid")]
    Invalid,
    #[serde(rename = "rpg-conflict")]
    Conflict,
    #[serde(rename = "rpg-maintenance")]
    Maintenance,
    #[serde(rename = "rpg-unavailable")]
    Unavailable,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReadRequest {
    version: u8,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WriteRequest {
    version: u8,
    expected_revision: i64,
    document: String,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub(crate) struct Snapshot {
    version: u8,
    revision: i64,
    document: Option<String>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub(crate) struct WriteAck {
    version: u8,
    revision: i64,
}

fn valid_document(document: &str) -> bool {
    document.len() <= MAX_BYTES
        && serde_json::from_str::<&RawValue>(document).is_ok_and(|raw| raw.get().starts_with('{'))
}

fn snapshot(connection: &Connection) -> Result<Snapshot, Error> {
    let value = connection
        .query_row(
            "SELECT revision, document FROM rpg_storage WHERE singleton=1
             AND (document IS NULL OR length(CAST(document AS BLOB)) <= ?1)
             AND NOT EXISTS (SELECT 1 FROM rpg_storage WHERE singleton<>1)",
            [MAX_BYTES as i64],
            |row| {
                Ok(Snapshot {
                    version: 1,
                    revision: row.get(0)?,
                    document: row.get(1)?,
                })
            },
        )
        .map_err(|_| Error::Unavailable)?;
    match (value.revision, &value.document) {
        (0, None) => Ok(value),
        (1..=MAX_REVISION, Some(document)) if valid_document(document) => Ok(value),
        _ => Err(Error::Unavailable),
    }
}

/// Validate the exact table and its singleton before opening or accepting a backup.
/// A previous, test-only history candidate also used version 13 without this table.
pub(crate) fn verify_schema(connection: &Connection, version: i64) -> Result<(), StoreError> {
    let mut query = connection
        .prepare("SELECT type, sql FROM sqlite_schema WHERE tbl_name='rpg_storage' COLLATE NOCASE")
        .map_err(|_| StoreError::InvalidDocument)?;
    let mut rows = query.query([]).map_err(|_| StoreError::InvalidDocument)?;
    let first = rows.next().map_err(|_| StoreError::InvalidDocument)?;
    if version < 13 {
        return if first.is_none() {
            Ok(())
        } else {
            Err(StoreError::InvalidDocument)
        };
    }
    let row = first.ok_or(StoreError::InvalidDocument)?;
    let kind: String = row.get(0).map_err(|_| StoreError::InvalidDocument)?;
    let sql: String = row.get(1).map_err(|_| StoreError::InvalidDocument)?;
    let (expected, _) = MIGRATION_13
        .split_once(';')
        .ok_or(StoreError::InvalidDocument)?;
    if kind != "table"
        || sql != expected.trim()
        || rows
            .next()
            .map_err(|_| StoreError::InvalidDocument)?
            .is_some()
    {
        return Err(StoreError::InvalidDocument);
    }
    snapshot(connection).map_err(|_| StoreError::InvalidDocument)?;
    Ok(())
}

pub(crate) fn read(library: &LocalLibrary, request: Value) -> Result<Snapshot, Error> {
    let request: ReadRequest = serde_json::from_value(request).map_err(|_| Error::Invalid)?;
    if request.version != 1 {
        return Err(Error::Invalid);
    }
    let connection = lock_connection(library.connection()).map_err(|_| Error::Unavailable)?;
    snapshot(&connection)
}

pub(crate) fn write(library: &LocalLibrary, request: Value) -> Result<WriteAck, Error> {
    let request: WriteRequest = serde_json::from_value(request).map_err(|_| Error::Invalid)?;
    if request.version != 1
        || !(0..MAX_REVISION).contains(&request.expected_revision)
        || !valid_document(&request.document)
    {
        return Err(Error::Invalid);
    }
    let _permit = library.enter_write().map_err(|_| Error::Maintenance)?;
    let connection = lock_connection(library.connection()).map_err(|_| Error::Unavailable)?;
    // One autocommit statement owns the revision check, change and durable acknowledgement.
    match connection.execute(
        "UPDATE rpg_storage SET revision = revision + 1, document = ?1 WHERE singleton = 1 AND revision = ?2",
        rusqlite::params![request.document, request.expected_revision],
    ) {
        Ok(1) => Ok(WriteAck { version: 1, revision: request.expected_revision + 1 }),
        Ok(0) => Err(Error::Conflict),
        _ => Err(Error::Unavailable),
    }
}

#[cfg(test)]
#[path = "rpg_storage_tests.rs"]
mod tests;
