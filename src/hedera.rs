use crate::server::{self, Failure, Reply};
use bytes::Bytes;
use http_body_util::{BodyExt, Limited};
use hyper::{Request, StatusCode};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

pub const ROUTE: &str = "/hedera/transfer-summary";
const SPEC: &str = include_str!("../examples/hedera/openapi.json");
const QUERY: &str = include_str!("../examples/hedera/transfer-summary.sql");

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Query {
    account: String,
    token: String,
    start_second: i64,
    end_second: i64,
}

#[derive(Deserialize)]
struct Summary {
    total_atomic: String,
    recipient_count: u64,
    recipients: String,
}

pub async fn serve(bind: &str, database: PathBuf) -> Result<(), Failure> {
    if !database.is_file() {
        return Err("SQLite database does not exist; initialize it with the example schema".into());
    }
    server::listen(bind, move |request| {
        let database = database.clone();
        async move { handle(request, database).await }
    })
    .await
}

pub async fn handle<B>(request: Request<B>, database: PathBuf) -> Reply
where
    B: hyper::body::Body<Data = Bytes>,
    B::Error: Into<Failure>,
{
    if request.method() == "GET" && request.uri().path() == "/openapi.json" {
        return server::reply(
            StatusCode::OK,
            serde_json::from_str(SPEC).expect("valid embedded OpenAPI"),
        );
    }
    if request.method() != "POST" || request.uri().path() != ROUTE {
        return server::issue(StatusCode::NOT_FOUND, "route not found");
    }
    let Ok(body) = Limited::new(request.into_body(), 4096).collect().await else {
        return server::issue(
            StatusCode::PAYLOAD_TOO_LARGE,
            "invalid or oversized request",
        );
    };
    let Ok(query) = serde_json::from_slice::<Query>(&body.to_bytes()) else {
        return server::issue(
            StatusCode::BAD_REQUEST,
            "expected account, token, start_second and end_second",
        );
    };
    if !entity_id(&query.account)
        || !entity_id(&query.token)
        || query.start_second < 0
        || query.end_second <= query.start_second
        || query.end_second - query.start_second > 31 * 86400
    {
        return server::issue(
            StatusCode::BAD_REQUEST,
            "expected Hedera IDs and a positive time range of up to 31 days",
        );
    }
    match tokio::task::spawn_blocking(move || summarize(&database, &query)).await {
        Ok(Ok(summary)) => server::reply(StatusCode::OK, summary),
        failure => {
            eprintln!("SQLite summary failed: {failure:?}");
            server::issue(
                StatusCode::INTERNAL_SERVER_ERROR,
                "transfer summary unavailable",
            )
        }
    }
}

fn entity_id(value: &str) -> bool {
    value.split('.').count() == 3
        && value.split('.').all(|part| {
            !part.is_empty()
                && part.bytes().all(|byte| byte.is_ascii_digit())
                && part.parse::<u64>().is_ok()
        })
}

fn summarize(database: &Path, query: &Query) -> Result<Value, Failure> {
    let mut sqlite = Command::new("sqlite3")
        .args(["-batch", "-bail", "-readonly", "-json", "--"])
        .arg(database)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    // IDs contain only digits and dots after validation. Quote them as SQL text in the CLI binding table.
    let mut input = sqlite.stdin.take().ok_or("SQLite stdin unavailable")?;
    writeln!(input, ".parameter init")?;
    writeln!(input, ".parameter set :account \"'{}'\"", query.account)?;
    writeln!(input, ".parameter set :token \"'{}'\"", query.token)?;
    writeln!(input, ".parameter set :start_second {}", query.start_second)?;
    writeln!(input, ".parameter set :end_second {}", query.end_second)?;
    input.write_all(QUERY.as_bytes())?;
    drop(input);
    let output = sqlite.wait_with_output()?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr)
            .trim()
            .to_owned()
            .into());
    }
    let [summary]: [Summary; 1] = serde_json::from_slice(&output.stdout)?;
    let recipients: Value = serde_json::from_str(&summary.recipients)?;
    Ok(json!({
        "account": query.account, "token": query.token,
        "start_second": query.start_second, "end_second_exclusive": query.end_second,
        "total_atomic": summary.total_atomic, "recipient_count": summary.recipient_count,
        "recipients": recipients,
        "coverage": "locally indexed SQLite records in the requested time range",
        "recipient_limit": 25, "evidence_limit_per_recipient": 3
    }))
}
