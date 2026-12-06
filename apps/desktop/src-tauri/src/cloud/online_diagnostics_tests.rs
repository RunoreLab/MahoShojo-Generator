#[test]
fn anonymous_probe_succeeds_independently_of_local_credentials() {
    rt().block_on(async {
        let server = spawn_mock_server();
        let state = CloudState::with_origin(&server.origin);
        let secrets = MemorySecrets::new();
        for (credential_state, fail_reads) in [
            ("absent", false),
            ("present", false),
            ("invalid", false),
            ("unavailable", true),
        ] {
            if credential_state == "present" {
                store_session(&secrets, &stored_test_session()).unwrap();
            }
            if credential_state == "invalid" {
                secrets.set(ACCOUNT_SESSION_REF, "{broken").unwrap();
            }
            secrets.fail_reads.store(fail_reads, Ordering::SeqCst);
            let result = serde_json::to_value(cloud_online_status(&state, &secrets).await).unwrap();
            assert_eq!(
                result,
                serde_json::json!({
                    "reachable": true,
                    "contractVersion": "g25e1-v1",
                    "compatible": true,
                    "diagnostics": {
                        "credentials": credential_state,
                        "network": "ok",
                        "httpStatus": 200,
                    },
                }),
            );
            let head = server.last_readiness_head.lock().unwrap().clone().unwrap();
            assert!(head.starts_with("GET /api/hosted/dr-readiness HTTP/"));
            assert!(!head.to_ascii_lowercase().contains("\r\ncookie:"));
            assert_eq!(secrets.deletions.load(Ordering::SeqCst), 0);
        }
        server.shutdown.cancel();
    });
}

#[test]
fn probe_distinguishes_http_and_invalid_json_and_only_returns_valid_ray_ids() {
    rt().block_on(async {
        let server = spawn_mock_server();
        let state = CloudState::with_origin(&server.origin);
        let secrets = MemorySecrets::new();
        for (status, ray, network, ray_id) in [
            (
                503,
                "0123456789abcdef-TST",
                "http",
                Some("0123456789abcdef-TST"),
            ),
            (200, "arbitrary-upstream-header", "invalid-response", None),
        ] {
            *server.readiness_override.lock().unwrap() =
                Some((status, "<html>failure</html>".into()));
            *server.readiness_extra_headers.lock().unwrap() = vec![("cf-ray".into(), ray.into())];
            let result = serde_json::to_value(cloud_online_status(&state, &secrets).await).unwrap();
            assert_eq!(result["reachable"], false);
            assert!(result["compatible"].is_null());
            assert_eq!(result["diagnostics"]["network"], network);
            assert_eq!(result["diagnostics"]["httpStatus"], status);
            assert_eq!(
                result["diagnostics"].get("cfRay").and_then(|v| v.as_str()),
                ray_id
            );
            assert!(!result.to_string().contains("<html>"));
        }
        server.shutdown.cancel();
    });
}

#[test]
fn probe_distinguishes_dns_failure_and_connection_timeout() {
    struct TestResolver {
        stall: bool,
    }

    impl reqwest::dns::Resolve for TestResolver {
        fn resolve(&self, _: reqwest::dns::Name) -> reqwest::dns::Resolving {
            if self.stall {
                Box::pin(std::future::pending())
            } else {
                Box::pin(async { Err(std::io::Error::other("synthetic DNS failure").into()) })
            }
        }
    }

    rt().block_on(async {
        let secrets = MemorySecrets::new();
        for (stall, network) in [(false, "dns"), (true, "timeout")] {
            let mut state = CloudState::with_origin("https://diagnostics.invalid");
            state.http = cloud_client_builder()
                .dns_resolver(Arc::new(TestResolver { stall }))
                .connect_timeout(Duration::from_millis(500))
                .build()
                .unwrap();
            let result = serde_json::to_value(cloud_online_status(&state, &secrets).await).unwrap();
            assert_eq!(result["diagnostics"]["network"], network);
            assert!(result["diagnostics"].get("httpStatus").is_none());
            assert!(result["diagnostics"].get("cfRay").is_none());
            assert!(!result.to_string().contains("synthetic DNS failure"));
        }
    });
}

#[test]
fn probe_distinguishes_tls_handshake_failure() {
    rt().block_on(async {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let state = CloudState::with_origin(&format!("https://{}", listener.local_addr().unwrap()));
        let peer = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            assert!(socket.read(&mut [0; 4096]).await.unwrap() > 0);
            // TLS alert record: fatal, handshake_failure.
            socket
                .write_all(&[0x15, 0x03, 0x03, 0x00, 0x02, 0x02, 0x28])
                .await
                .unwrap();
            socket.shutdown().await.unwrap();
            let _ =
                tokio::time::timeout(Duration::from_secs(2), socket.read_to_end(&mut Vec::new()))
                    .await;
        });
        let result =
            serde_json::to_value(cloud_online_status(&state, &MemorySecrets::new()).await).unwrap();
        assert_eq!(result["diagnostics"]["network"], "tls");
        assert!(result["diagnostics"].get("httpStatus").is_none());
        peer.await.unwrap();
    });
}
