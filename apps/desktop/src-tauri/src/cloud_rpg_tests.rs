fn rpg_request() -> CloudHostedGenerateRequest {
    let id = uuid::Uuid::new_v4().to_string();
    CloudHostedGenerateRequest {
        route_id: HOSTED_ROUTE_RPG.into(),
        body: serde_json::json!({"requestId":id,"source":{"name":" 雪 ","text":" 结成冰盾。 "}}),
        request_id: id,
        ..hosted_json_request()
    }
}

#[test]
fn hosted_rpg_rejects_untrusted_body_before_credentials_or_network() {
    rt().block_on(async {
        let state = CloudState::with_origin("http://127.0.0.1:9");
        let secrets = MemorySecrets::new();
        let registry = crate::ai::RequestRegistry::default();
        for (key, value) in [
            (
                "requestId",
                serde_json::json!(uuid::Uuid::new_v4().to_string()),
            ),
            (
                "source",
                serde_json::json!({"name":"雪","text":"🌱".repeat(3001)}),
            ),
            ("source", serde_json::json!({"name":"雪","text":"\u{feff}"})),
            (
                "source",
                serde_json::json!({"name":"雪","text":"冰盾","save":{}}),
            ),
            ("endpoint", serde_json::json!("https://example.invalid")),
            ("customProvider", serde_json::json!({})),
        ] {
            let mut request = rpg_request();
            request.body[key] = value;
            request.preset_config = Some(CloudHostedPresetConfig {
                provider_id: "deepseek".into(),
                model_id: "custom-model".into(),
                generation_overrides: None,
            });
            let error = hosted_ai_request(&state, &secrets, &registry, request)
                .await
                .unwrap_err();
            assert_eq!(error.code, CloudErrorCode::InvalidRequest);
            assert_eq!(secrets.resolves.load(Ordering::SeqCst), 0);
        }
        let mut request = rpg_request();
        request.request_id = "invalid".into();
        request.body["requestId"] = serde_json::json!("invalid");
        assert!(build_hosted_request_body(&request).is_err());
        assert_eq!(hosted_stream_path(HOSTED_ROUTE_RPG), None);
    });
}

#[test]
fn hosted_rpg_probes_anonymously_and_sends_only_activity_token_to_hono() {
    rt().block_on(async {
        let server = spawn_mock_server();
        let state = CloudState::with_origin(&server.origin);
        let secrets = MemorySecrets::new();
        let registry = crate::ai::RequestRegistry::default();
        let mut session = stored_test_session();
        let token = URL_SAFE_NO_PAD.encode(serde_json::json!({
            "v":1,"userId":session.account.user_id,"signature":"fake-only",
            "issuedAt":"2026-01-01T00:00:00Z","expiresAt":"2099-01-01T00:00:00Z"
        }).to_string());
        session.activity_token = Some(token.clone());
        store_session(&secrets, &session).unwrap();
        let request = rpg_request();
        let expected = serde_json::json!({"requestId":request.request_id,"source":{"name":"雪","text":"结成冰盾。"}});
        let response = hosted_ai_request(&state, &secrets, &registry, request).await.unwrap();
        assert_eq!(response.status, 200);
        let probe = server.last_readiness_head.lock().unwrap().clone().unwrap();
        assert!(!probe.contains(&session.cookie) && !probe.contains(&token));
        let headers = server.last_generate_headers.lock().unwrap().clone().unwrap();
        assert!(headers.contains("POST /api/generate-rpg-blueprint "));
        assert!(!headers.contains(&session.cookie));
        assert!(headers.contains(&format!("x-mahoshojo-activity-token: {token}")));
        assert_eq!(server.last_generate_body.lock().unwrap().as_ref(), Some(&expected));
    });
}
