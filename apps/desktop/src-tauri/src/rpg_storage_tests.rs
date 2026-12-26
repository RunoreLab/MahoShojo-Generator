use super::*;
use crate::{backup, restore, store};
use serde_json::json;

fn fixture() -> Value {
    serde_json::from_str(include_str!(
        "../../../../packages/contracts/fixtures/desktop-rpg.json"
    ))
    .unwrap()
}

fn next(expected: i64, document: &str) -> Value {
    json!({ "version": 1, "expectedRevision": expected, "document": document })
}

#[test]
fn shared_fixture_persists_exact_text_and_only_one_writer_can_advance() {
    let root = tempfile::tempdir().unwrap();
    let library = LocalLibrary::open(root.path()).unwrap();
    let f = fixture();
    assert_eq!(
        serde_json::to_value(read(&library, f["read"].clone()).unwrap()).unwrap(),
        f["empty"]
    );
    assert_eq!(
        serde_json::to_value(write(&library, f["write"].clone()).unwrap()).unwrap(),
        f["ack"]
    );
    assert_eq!(
        serde_json::to_value(write(&library, f["write"].clone()).unwrap_err()).unwrap(),
        f["conflict"]
    );
    drop(library);
    let library = LocalLibrary::open(root.path()).unwrap();
    assert_eq!(
        serde_json::to_value(read(&library, f["read"].clone()).unwrap()).unwrap(),
        f["snapshot"]
    );
    std::thread::scope(|scope| {
        let left = scope.spawn(|| write(&library, next(1, r#"{"left":1}"#)));
        let right = scope.spawn(|| write(&library, next(1, r#"{"right":1}"#)));
        let outcomes = [left.join().unwrap(), right.join().unwrap()];
        assert!(outcomes.contains(&Ok(WriteAck {
            version: 1,
            revision: 2
        })));
        assert!(outcomes.contains(&Err(Error::Conflict)));
    });
    let saved = read(&library, f["read"].clone()).unwrap();
    assert_eq!(saved.revision, 2);
    assert!(matches!(
        saved.document.as_deref(),
        Some(r#"{"left":1}"# | r#"{"right":1}"#)
    ));
}

#[test]
fn closed_wire_rejects_invalid_json_versions_extra_fields_and_utf8_overflow() {
    let root = tempfile::tempdir().unwrap();
    let lib = LocalLibrary::open(root.path()).unwrap();
    for input in [json!({"version":2}), json!({"version":1,"sql":"SELECT 1"})] {
        assert_eq!(read(&lib, input), Err(Error::Invalid));
    }
    for input in [
        json!({"version":2,"expectedRevision":0,"document":"{}"}),
        json!({"version":1,"expectedRevision":0,"document":"{}","path":"save"}),
        json!({"version":1,"expectedRevision":1.5,"document":"{}"}),
        next(-1, "{}"),
        next(MAX_REVISION, "{}"),
        next(0, "null"),
        next(0, "[]"),
        next(0, "1"),
        next(0, "{"),
        next(0, "{}{}"),
    ] {
        assert_eq!(write(&lib, input), Err(Error::Invalid));
    }
    let mut exact = String::from(r#"{"card":"鸢"}"#);
    exact.push_str(&" ".repeat(MAX_BYTES - exact.len()));
    assert_eq!(
        write(&lib, next(0, &(exact.clone() + " "))),
        Err(Error::Invalid)
    );
    assert_eq!(write(&lib, next(0, &exact)).unwrap().revision, 1);
    assert_eq!(
        read(&lib, json!({"version":1})).unwrap().document,
        Some(exact)
    );
}

#[test]
fn maintenance_and_sqlite_failures_never_acknowledge_or_overwrite_the_previous_save() {
    let root = tempfile::tempdir().unwrap();
    let lib = LocalLibrary::open(root.path()).unwrap();
    let f = fixture();
    write(&lib, f["write"].clone()).unwrap();
    let permit = lib.enter_maintenance("test-rpg").unwrap();
    assert_eq!(write(&lib, next(1, "{}")), Err(Error::Maintenance));
    assert_eq!(read(&lib, f["read"].clone()).unwrap().revision, 1);
    drop(permit);
    lock_connection(lib.connection())
        .unwrap()
        .execute_batch("PRAGMA query_only=ON")
        .unwrap();
    assert_eq!(write(&lib, next(1, "{}")), Err(Error::Unavailable));
    drop(lib);
    let reopened = LocalLibrary::open(root.path()).unwrap();
    assert_eq!(
        serde_json::to_value(read(&reopened, f["read"].clone()).unwrap()).unwrap(),
        f["snapshot"]
    );
}

#[test]
fn old_schema_migrates_and_tampered_shapes_or_missing_rows_fail_closed() {
    let c = Connection::open_in_memory().unwrap();
    store::migrate_to_version_for_test(&c, 12);
    assert_eq!(backup::verify_sqlite(&c), Ok(12));
    store::migrate(&c).unwrap();
    assert_eq!(backup::verify_sqlite(&c), Ok(store::SCHEMA_VERSION));
    assert_eq!(snapshot(&c).unwrap().revision, 0);
    assert!(!crate::arena_story::branch::history::enabled(&c).unwrap());
    for tamper in [
        "DELETE FROM rpg_storage",
        "PRAGMA ignore_check_constraints=ON; INSERT INTO rpg_storage VALUES(2, 0, NULL); PRAGMA ignore_check_constraints=OFF",
        "DROP TABLE rpg_storage",
        "PRAGMA user_version=12;DELETE FROM schema_migration WHERE version=13",
        "CREATE TRIGGER weakened AFTER UPDATE ON rpg_storage BEGIN SELECT 1; END",
        "PRAGMA ignore_check_constraints=ON; UPDATE rpg_storage SET revision=1, document='[]'; PRAGMA ignore_check_constraints=OFF",
    ] {
        c.execute_batch("SAVEPOINT original").unwrap();
        c.execute_batch(tamper).unwrap();
        assert!(backup::verify_sqlite(&c).is_err(), "{tamper}");
        assert!(store::migrate(&c).is_err(), "{tamper}");
        c.execute_batch("ROLLBACK TO original; RELEASE original").unwrap();
    }
}

#[test]
fn verified_full_backup_restores_the_original_revision_and_in_progress_document() {
    let root = tempfile::tempdir().unwrap();
    let lib = LocalLibrary::open(root.path()).unwrap();
    let document = r#"{"saves":[{"battle":{"round":3},"coins":21}],"blueprints":[{"name":"鸢"}]}"#;
    write(&lib, next(0, document)).unwrap();
    let backup = backup::create_backup(&lib).unwrap();
    backup::verify_backup(root.path(), &backup.backup_id).unwrap();
    write(&lib, next(1, "{}")).unwrap();
    let prepared = restore::prepare_restore(&lib, &backup.backup_id).unwrap();
    assert_eq!(write(&lib, next(2, "{}")), Err(Error::Maintenance));
    drop(prepared);
    drop(lib);
    restore::recover_pending(root.path()).unwrap();
    let restored = LocalLibrary::open(root.path()).unwrap();
    let saved = read(&restored, json!({"version":1})).unwrap();
    assert_eq!(saved.revision, 1);
    assert_eq!(saved.document.as_deref(), Some(document));
    assert_eq!(write(&restored, next(1, "{}")).unwrap().revision, 2);
}

#[test]
fn production_commands_require_main_ui_and_round_trip_the_shared_fixture() {
    use tauri::ipc::{CallbackFn, InvokeBody};
    use tauri::test::{get_ipc_response, mock_builder, MockRuntime, INVOKE_KEY};

    let root = tempfile::tempdir().unwrap();
    let app = mock_builder()
        .manage(LocalLibrary::open(root.path()).unwrap())
        .invoke_handler(tauri::generate_handler![
            crate::read_rpg_storage,
            crate::write_rpg_storage
        ])
        .build(tauri::generate_context!())
        .unwrap();
    let window = |label: &str| {
        tauri::WebviewWindowBuilder::new(&app, label, Default::default())
            .build()
            .unwrap()
    };
    let main = window("main-ui");
    let untrusted = window("untrusted");
    let call = |view: &tauri::WebviewWindow<MockRuntime>, command: &str, request: &Value| {
        get_ipc_response(
            view,
            tauri::webview::InvokeRequest {
                cmd: command.into(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: if cfg!(windows) {
                    "http://tauri.localhost"
                } else {
                    "tauri://localhost"
                }
                .parse()
                .unwrap(),
                body: InvokeBody::Json(json!({"request": request})),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.to_string(),
            },
        )
        .map(|body| body.deserialize::<Value>().unwrap())
    };
    let f = fixture();
    assert!(call(&untrusted, "read_rpg_storage", &f["read"]).is_err());
    assert!(call(&untrusted, "write_rpg_storage", &f["write"]).is_err());
    assert_eq!(
        call(&main, "read_rpg_storage", &f["read"]).unwrap(),
        f["empty"]
    );
    assert_eq!(
        call(&main, "write_rpg_storage", &f["write"]).unwrap(),
        f["ack"]
    );
    assert_eq!(
        call(&main, "write_rpg_storage", &f["write"]).unwrap_err(),
        f["conflict"]
    );
    assert_eq!(
        call(&main, "read_rpg_storage", &f["read"]).unwrap(),
        f["snapshot"]
    );
}
