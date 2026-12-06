use crate::governance::{Governance, RouteApproval, route_digest};
use crate::registry::{Route, url};
use base64::{Engine, engine::general_purpose::STANDARD};
use bytes::Bytes;
use http_body_util::{BodyExt, Full, Limited};
use hyper::{
    Request, Response, StatusCode, body::Incoming, server::conn::http1, service::service_fn,
};
use hyper_util::rt::TokioIo;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    convert::Infallible,
    error::Error,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Arc,
};
use tokio::{net::TcpListener, sync::Mutex};

pub(crate) type Reply = Response<Full<Bytes>>;
pub(crate) type Failure = Box<dyn Error + Send + Sync>;
const NETWORK: &str = "hedera:testnet";
const MAX_BODY: usize = 64 * 1024;

struct Gateway<T> {
    route: Route,
    resource: String,
    requirements: Requirements,
    facilitator: String,
    state: PathBuf,
    client: T,
    operation: Mutex<()>,
    governance: Option<(Arc<dyn RouteApproval>, String)>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct Requirements {
    scheme: String,
    network: String,
    asset: String,
    amount: String,
    pay_to: String,
    max_timeout_seconds: u32,
    extra: Extra,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct Extra {
    fee_payer: String,
}

#[derive(Deserialize)]
struct Capabilities {
    kinds: Vec<Capability>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Capability {
    network: String,
    scheme: String,
    x402_version: u32,
    extra: Option<Extra>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Payment {
    x402_version: u32,
    accepted: Requirements,
    payload: Transfer,
}

#[derive(Serialize, Deserialize)]
struct Transfer {
    transaction: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Verification {
    is_valid: bool,
    invalid_reason: Option<String>,
    invalid_message: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct Settlement {
    success: bool,
    transaction: String,
    network: String,
    payer: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct Record {
    request: String,
    settlement: Option<Settlement>,
    response: Option<Value>,
}

pub async fn serve(
    route: Route,
    public_origin: &str,
    bind: &str,
    state: &str,
    facilitator: &str,
    client: reqwest::Client,
    governance: Option<Governance>,
) -> Result<(), Failure> {
    route.validate()?;
    let public = url(public_origin)?;
    if public.path() != "/" || public.query().is_some() {
        return Err("public URL must be an origin".into());
    }
    let facilitator = url(facilitator)?
        .to_string()
        .trim_end_matches('/')
        .to_owned();
    let supported: Capabilities = client
        .get(format!("{facilitator}/supported"))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    let extra = supported
        .kinds
        .into_iter()
        .find(|kind| kind.network == NETWORK && kind.scheme == "exact" && kind.x402_version == 2)
        .and_then(|kind| kind.extra)
        .ok_or("facilitator lacks Hedera Testnet exact support or fee payer")?;
    fs::create_dir_all(state)?;
    let governance: Option<(Arc<dyn RouteApproval>, String)> = match governance {
        Some(governance) => Some((Arc::new(governance), route_digest(&route)?)),
        None => None,
    };
    let gateway = Arc::new(Gateway {
        resource: public.join(&format!("/call/{}", route.slug))?.to_string(),
        requirements: Requirements {
            scheme: "exact".into(),
            network: NETWORK.into(),
            asset: route.asset.clone(),
            amount: route.amount.to_string(),
            pay_to: route.recipient.clone(),
            max_timeout_seconds: 300,
            extra,
        },
        route,
        facilitator,
        state: state.into(),
        client,
        operation: Mutex::new(()),
        governance,
    });
    listen(bind, move |request| {
        let gateway = Arc::clone(&gateway);
        async move { gateway.handle(request).await }
    })
    .await
}

pub(crate) async fn listen<F, Fut>(bind: &str, handler: F) -> Result<(), Failure>
where
    F: Fn(Request<Incoming>) -> Fut + Clone + Send + Sync + 'static,
    Fut: std::future::Future<Output = Reply> + Send + 'static,
{
    let listener = TcpListener::bind(bind).await?;
    eprintln!("Looker listening on {}", listener.local_addr()?);
    loop {
        let (stream, _) = listener.accept().await?;
        let handler = handler.clone();
        tokio::spawn(async move {
            let handler =
                service_fn(|request| async { Ok::<_, Infallible>(handler(request).await) });
            if let Err(error) = http1::Builder::new()
                .serve_connection(TokioIo::new(stream), handler)
                .await
            {
                eprintln!("Connection failed: {error}");
            }
        });
    }
}

trait JsonClient: Send + Sync {
    fn post_json(
        &self,
        url: &str,
        input: &Value,
    ) -> impl std::future::Future<Output = Result<Value, Failure>> + Send;
}

impl JsonClient for reqwest::Client {
    async fn post_json(&self, url: &str, input: &Value) -> Result<Value, Failure> {
        let mut response = self
            .post(url)
            .json(input)
            .send()
            .await?
            .error_for_status()?;
        if !response.status().is_success() {
            return Err("upstream did not return a success response".into());
        }
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await? {
            if body.len() + chunk.len() > MAX_BODY {
                return Err("upstream response too large".into());
            }
            body.extend_from_slice(&chunk);
        }
        Ok(serde_json::from_slice(&body)?)
    }
}

impl<T: JsonClient> Gateway<T> {
    async fn handle<B>(&self, request: Request<B>) -> Reply
    where
        B: hyper::body::Body<Data = Bytes>,
        B::Error: Into<Box<dyn Error + Send + Sync>>,
    {
        let discovery = request.method() == "GET" && request.uri().path() == "/routes";
        let call = request.method() == "POST"
            && request.uri().path() == format!("/call/{}", self.route.slug);
        if (discovery || call)
            && let Some((governance, digest)) = &self.governance
        {
            match governance.permits(digest).await {
                Ok(true) => {}
                Ok(false) if discovery => return reply(StatusCode::OK, json!([])),
                Ok(false) => {
                    return issue(StatusCode::FORBIDDEN, "route configuration is not approved");
                }
                Err(error) => {
                    eprintln!("Route approval unavailable: {error}");
                    return issue(
                        StatusCode::SERVICE_UNAVAILABLE,
                        "route approval unavailable",
                    );
                }
            }
        }
        if discovery {
            return reply(
                StatusCode::OK,
                json!([{
                    "slug": self.route.slug, "description": self.route.description, "url": self.resource,
                    "method": "POST", "request": self.route.request, "payment": self.requirements
                }]),
            );
        }
        if !call {
            return issue(StatusCode::NOT_FOUND, "route not found");
        }
        if request.uri().query().is_some() {
            return issue(StatusCode::BAD_REQUEST, "query parameters are unsupported");
        }
        let (parts, body) = request.into_parts();
        let Ok(body) = Limited::new(body, MAX_BODY).collect().await else {
            return issue(
                StatusCode::PAYLOAD_TOO_LARGE,
                "request body exceeded the limit or was unreadable",
            );
        };
        let Ok(input) = serde_json::from_slice::<Value>(&body.to_bytes()) else {
            return issue(StatusCode::BAD_REQUEST, "expected a JSON body");
        };
        if let Err(error) = self.route.request.validate(&input) {
            return issue(StatusCode::BAD_REQUEST, &error);
        }
        let Some(signature) = parts.headers.get("payment-signature") else {
            let challenge = json!({
                "x402Version": 2, "resource": {"url": self.resource, "description": self.route.description, "mimeType": "application/json"},
                "accepts": [&self.requirements]
            });
            let mut response = reply(StatusCode::PAYMENT_REQUIRED, challenge.clone());
            response.headers_mut().insert(
                "payment-required",
                STANDARD.encode(challenge.to_string()).parse().unwrap(),
            );
            return response;
        };
        let payment = STANDARD
            .decode(signature.as_bytes())
            .ok()
            .and_then(|data| serde_json::from_slice::<Payment>(&data).ok());
        let Some(payment) =
            payment.filter(|p| p.x402_version == 2 && p.accepted == self.requirements)
        else {
            return issue(
                StatusCode::BAD_REQUEST,
                "payment must match the advertised Hedera requirements",
            );
        };
        let Ok(transaction) = STANDARD.decode(&payment.payload.transaction) else {
            return issue(
                StatusCode::BAD_REQUEST,
                "invalid signed transaction encoding",
            );
        };
        if transaction.is_empty() {
            return issue(StatusCode::BAD_REQUEST, "empty signed transaction");
        }
        let request_hash = format!(
            "{:x}",
            Sha256::digest(
                json!({
                    "resource": self.resource, "route": self.route, "input": input
                })
                .to_string()
            )
        );
        let path = self
            .state
            .join(format!("{:x}.json", Sha256::digest(transaction)));
        // A single gateway process owns the state directory.
        let _guard = self.operation.lock().await;
        match self.deliver(&path, request_hash, payment, input).await {
            Ok(response) => response,
            Err(error) => {
                eprintln!("Delivery failed: {error}");
                issue(
                    StatusCode::BAD_GATEWAY,
                    "payment or delivery unavailable; retry with the same signed payment",
                )
            }
        }
    }

    async fn deliver(
        &self,
        path: &Path,
        request: String,
        payment: Payment,
        input: Value,
    ) -> Result<Reply, Failure> {
        let mut record = match fs::read(path) {
            Ok(data) => serde_json::from_slice::<Record>(&data)?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let payload = json!({"x402Version": 2, "paymentPayload": payment, "paymentRequirements": self.requirements});
                let verification: Verification = serde_json::from_value(
                    self.client
                        .post_json(&format!("{}/verify", self.facilitator), &payload)
                        .await?,
                )?;
                if !verification.is_valid {
                    return Ok(reply(
                        StatusCode::PAYMENT_REQUIRED,
                        json!({
                            "error": "facilitator rejected payment",
                            "reason": verification.invalid_reason,
                            "message": verification.invalid_message
                        }),
                    ));
                }
                let mut record = Record {
                    request: request.clone(),
                    settlement: None,
                    response: None,
                };
                save(path, &record)?;
                let settlement: Settlement = serde_json::from_value(
                    self.client
                        .post_json(&format!("{}/settle", self.facilitator), &payload)
                        .await?,
                )?;
                if !settlement.success
                    || settlement.network != NETWORK
                    || settlement.transaction.is_empty()
                {
                    return Ok(issue(StatusCode::BAD_GATEWAY, "settlement not confirmed"));
                }
                record.settlement = Some(settlement);
                save(path, &record)?;
                record
            }
            Err(error) => return Err(error.into()),
        };
        if record.request != request {
            return Ok(issue(
                StatusCode::CONFLICT,
                "payment already bound to another request",
            ));
        }
        let Some(settlement) = &record.settlement else {
            return Ok(issue(
                StatusCode::CONFLICT,
                "settlement outcome requires operator reconciliation",
            ));
        };
        if record.response.is_none() {
            record.response = Some(self.client.post_json(&self.route.upstream, &input).await?);
            save(path, &record)?;
        }
        let mut response = reply(StatusCode::OK, record.response.unwrap());
        response.headers_mut().insert(
            "payment-response",
            STANDARD.encode(serde_json::to_vec(settlement)?).parse()?,
        );
        Ok(response)
    }
}

fn save(path: &Path, record: &Record) -> Result<(), Failure> {
    let temporary = path.with_extension("tmp");
    let mut file = fs::File::create(&temporary)?;
    file.write_all(&serde_json::to_vec(record)?)?;
    file.sync_all()?;
    fs::rename(temporary, path)?;
    fs::File::open(path.parent().ok_or("missing state directory")?)?.sync_all()?;
    Ok(())
}

pub(crate) fn issue(status: StatusCode, message: &str) -> Reply {
    reply(status, json!({"error": message}))
}

pub(crate) fn reply(status: StatusCode, body: Value) -> Reply {
    Response::builder()
        .status(status)
        .header("content-type", "application/json")
        .body(Full::new(Bytes::from(body.to_string())))
        .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn imported_route_validates_and_advertises_hedera_payment() {
        let route = crate::registry::import(
            include_bytes!("../examples/openapi.json"),
            "https://example.com",
            "/lookup",
            "lookup",
            100_000,
            "0.0.0",
            "0.0.1234",
        )
        .unwrap();
        let gateway = Gateway {
            route,
            resource: "https://gateway.example/call/lookup".into(),
            requirements: Requirements {
                scheme: "exact".into(),
                network: NETWORK.into(),
                asset: "0.0.0".into(),
                amount: "100000".into(),
                pay_to: "0.0.1234".into(),
                max_timeout_seconds: 300,
                extra: Extra {
                    fee_payer: "0.0.3".into(),
                },
            },
            facilitator: "https://facilitator.example".into(),
            state: PathBuf::new(),
            client: crate::client().unwrap(),
            operation: Mutex::new(()),
            governance: None,
        };
        let request = |body: &'static str| {
            Request::post("/call/lookup")
                .body(Full::new(Bytes::from_static(body.as_bytes())))
                .unwrap()
        };
        assert_eq!(
            gateway.handle(request(r#"{"account":789}"#)).await.status(),
            StatusCode::BAD_REQUEST
        );
        let response = gateway.handle(request(r#"{"account":"0.0.789"}"#)).await;
        assert_eq!(response.status(), StatusCode::PAYMENT_REQUIRED);
        let challenge: Value = serde_json::from_slice(
            &STANDARD
                .decode(response.headers()["payment-required"].as_bytes())
                .unwrap(),
        )
        .unwrap();
        assert_eq!(challenge["accepts"][0]["network"], NETWORK);
        assert_eq!(challenge["accepts"][0]["payTo"], "0.0.1234");
        assert_eq!(challenge["accepts"][0]["extra"]["feePayer"], "0.0.3");
    }
}

#[cfg(test)]
mod hedera_e2e;
