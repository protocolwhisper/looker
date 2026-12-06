use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};

#[derive(Default)]
struct Calls {
    verify: AtomicUsize,
    settle: AtomicUsize,
    upstream: AtomicUsize,
}

struct ApprovalFixture(std::sync::Mutex<Option<String>>);

impl RouteApproval for ApprovalFixture {
    fn permits<'a>(
        &'a self,
        digest: &'a str,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<bool, Failure>> + Send + 'a>>
    {
        Box::pin(async move { Ok(self.0.lock().unwrap().as_deref() == Some(digest)) })
    }
}

struct Fixtures {
    database: PathBuf,
    calls: Arc<Calls>,
}

impl JsonClient for Fixtures {
    async fn post_json(&self, url: &str, body: &Value) -> Result<Value, Failure> {
        let path = reqwest::Url::parse(url)?.path().to_owned();
        let response = exchange(
            Request::post(path)
                .header("host", "fixture.local")
                .body(Full::new(Bytes::from(body.to_string())))?,
            |request| async {
                match request.uri().path() {
                    "/verify" | "/settle" => {
                        let verify = request.uri().path() == "/verify";
                        let data = request.into_body().collect().await.unwrap().to_bytes();
                        let payload: Value = serde_json::from_slice(&data).unwrap();
                        assert_eq!(payload["x402Version"], 2);
                        assert_eq!(
                            payload["paymentRequirements"],
                            payload["paymentPayload"]["accepted"]
                        );
                        assert_eq!(payload["paymentRequirements"]["network"], NETWORK);
                        assert_eq!(
                            payload["paymentPayload"]["payload"]["transaction"],
                            "Zml4dHVyZQ=="
                        );
                        if verify {
                            self.calls.verify.fetch_add(1, Ordering::SeqCst);
                            reply(StatusCode::OK, json!({"isValid": true}))
                        } else {
                            assert_eq!(self.calls.verify.load(Ordering::SeqCst), 1);
                            self.calls.settle.fetch_add(1, Ordering::SeqCst);
                            reply(
                                StatusCode::OK,
                                json!({
                                    "success": true, "network": NETWORK,
                                    "transaction": "0.0.3@1700000100.1", "payer": "0.0.222"
                                }),
                            )
                        }
                    }
                    crate::hedera::ROUTE => {
                        assert_eq!(self.calls.settle.load(Ordering::SeqCst), 1);
                        self.calls.upstream.fetch_add(1, Ordering::SeqCst);
                        crate::hedera::handle(request, self.database.clone()).await
                    }
                    _ => issue(StatusCode::NOT_FOUND, "unexpected fixture URL"),
                }
            },
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK);
        Ok(serde_json::from_slice(response.body())?)
    }
}

async fn exchange<F: std::future::Future<Output = Reply>>(
    request: Request<Full<Bytes>>,
    handle: impl Fn(Request<Incoming>) -> F,
) -> Response<Bytes> {
    let (client, server) = tokio::io::duplex(16 * 1024);
    let server = async {
        http1::Builder::new()
            .serve_connection(
                TokioIo::new(server),
                service_fn(|request| async { Ok::<_, Infallible>(handle(request).await) }),
            )
            .await
            .unwrap();
    };
    let client = async {
        let (mut sender, connection) = hyper::client::conn::http1::handshake(TokioIo::new(client))
            .await
            .unwrap();
        let exchange = async move {
            let response = sender.send_request(request).await.unwrap();
            let (parts, body) = response.into_parts();
            Response::from_parts(parts, body.collect().await.unwrap().to_bytes())
        };
        let (result, connection) = tokio::join!(exchange, connection);
        connection.unwrap();
        result
    };
    let (result, ()) = tokio::join!(client, server);
    result
}

#[tokio::test]
async fn paid_imported_hedera_route_runs_sqlite_and_replays_without_resettlement() {
    let dir = std::env::temp_dir().join(format!(
        "looker-hedera-e2e-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir(&dir).unwrap();
    struct Cleanup(PathBuf);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    let _cleanup = Cleanup(dir.clone());
    let database = dir.join("hedera.sqlite");
    let result = std::process::Command::new("sqlite3")
        .arg(&database)
        .arg(concat!(
            include_str!("../../examples/hedera/schema.sql"),
            include_str!("../../examples/hedera/fixture.sql"),
        ))
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );

    let spec = exchange(
        Request::get("/openapi.json")
            .header("host", "upstream.local")
            .body(Full::new(Bytes::new()))
            .unwrap(),
        |request| crate::hedera::handle(request, database.clone()),
    )
    .await;
    assert_eq!(spec.status(), StatusCode::OK);
    let route = crate::registry::import(
        spec.body(),
        "https://upstream.local",
        crate::hedera::ROUTE,
        "transfer-summary",
        100_000,
        "0.0.0",
        "0.0.1234",
    )
    .unwrap();
    let calls = Arc::new(Calls::default());
    let approval = Arc::new(ApprovalFixture(std::sync::Mutex::new(None)));
    let gateway = |route: Route| Gateway {
        route: route.clone(),
        resource: "https://looker.local/call/transfer-summary".into(),
        requirements: Requirements {
            scheme: "exact".into(),
            network: NETWORK.into(),
            asset: route.asset.clone(),
            amount: route.amount.to_string(),
            pay_to: route.recipient.clone(),
            max_timeout_seconds: 300,
            extra: Extra {
                fee_payer: "0.0.3".into(),
            },
        },
        facilitator: "https://facilitator.local".into(),
        state: dir.clone(),
        client: Fixtures {
            database: database.clone(),
            calls: calls.clone(),
        },
        operation: Mutex::new(()),
        governance: Some((approval.clone(), route_digest(&route).unwrap())),
    };
    let first_gateway = gateway(route.clone());
    let input = json!({"account":"0.0.100", "token":"0.0.300", "start_second":1700000000, "end_second":1700000005});
    let request = |body: &Value, payment: Option<&str>| {
        let mut builder = Request::post("/call/transfer-summary").header("host", "looker.local");
        if let Some(payment) = payment {
            builder = builder.header("payment-signature", payment);
        }
        builder
            .body(Full::new(Bytes::from(body.to_string())))
            .unwrap()
    };
    let draft = exchange(request(&input, None), |req| first_gateway.handle(req)).await;
    assert_eq!(draft.status(), StatusCode::FORBIDDEN);
    let list_request = || {
        Request::get("/routes")
            .header("host", "looker.local")
            .body(Full::new(Bytes::new()))
            .unwrap()
    };
    let hidden = exchange(list_request(), |req| first_gateway.handle(req)).await;
    assert_eq!(hidden.body().as_ref(), b"[]");
    *approval.0.lock().unwrap() = Some(route_digest(&route).unwrap());
    let visible = exchange(list_request(), |req| first_gateway.handle(req)).await;
    let visible: Value = serde_json::from_slice(visible.body()).unwrap();
    assert_eq!(visible[0]["payment"]["payTo"], "0.0.1234");
    let mut modified = route.clone();
    modified.recipient = "0.0.4321".into();
    let modified = gateway(modified);
    let unauthorized = exchange(request(&input, None), |req| modified.handle(req)).await;
    assert_eq!(unauthorized.status(), StatusCode::FORBIDDEN);
    let challenge = exchange(request(&input, None), |req| first_gateway.handle(req)).await;
    assert_eq!(challenge.status(), StatusCode::PAYMENT_REQUIRED);
    assert_eq!(calls.upstream.load(Ordering::SeqCst), 0);
    let terms: Value = serde_json::from_slice(
        &STANDARD
            .decode(&challenge.headers()["payment-required"])
            .unwrap(),
    )
    .unwrap();
    assert_eq!(terms["accepts"][0]["amount"], "100000");
    assert_eq!(terms["accepts"][0]["payTo"], "0.0.1234");
    let payment = STANDARD.encode(
        json!({
            "x402Version":2, "accepted":terms["accepts"][0],
            "payload":{"transaction":"Zml4dHVyZQ=="}
        })
        .to_string(),
    );

    let delivered = exchange(request(&input, Some(&payment)), |req| {
        first_gateway.handle(req)
    })
    .await;
    assert_eq!(
        delivered.status(),
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(delivered.body())
    );
    let result: Value = serde_json::from_slice(delivered.body()).unwrap();
    assert_eq!(result["total_atomic"], "1600");
    assert_eq!(result["recipient_count"], 2);
    assert_eq!(result["recipients"][0]["recipient"], "0.0.201");
    assert_eq!(result["recipients"][0]["amount_atomic"], "900");
    assert_eq!(result["recipients"][0]["transaction_count"], 2);
    assert_eq!(
        result["recipients"][0]["top_transactions"][0]["amount_atomic"],
        "600"
    );
    assert_eq!(result["recipients"][1]["recipient"], "0.0.202");
    let settlement: Value = serde_json::from_slice(
        &STANDARD
            .decode(&delivered.headers()["payment-response"])
            .unwrap(),
    )
    .unwrap();
    assert_eq!(settlement["transaction"], "0.0.3@1700000100.1");

    drop(first_gateway);
    let restarted = gateway(route);
    let replay = exchange(request(&input, Some(&payment)), |req| restarted.handle(req)).await;
    assert_eq!(replay.status(), StatusCode::OK);
    assert_eq!(replay.body(), delivered.body());
    let mut changed = input;
    changed["end_second"] = json!(1700000006);
    let changed = exchange(request(&changed, Some(&payment)), |req| {
        restarted.handle(req)
    })
    .await;
    assert_eq!(changed.status(), StatusCode::CONFLICT);
    assert_eq!(calls.verify.load(Ordering::SeqCst), 1);
    assert_eq!(calls.settle.load(Ordering::SeqCst), 1);
    assert_eq!(calls.upstream.load(Ordering::SeqCst), 1);
}
