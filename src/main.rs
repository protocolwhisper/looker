mod config;
mod governance;
mod hedera;
mod registry;
mod server;

use config::Config;
use std::{env, error::Error, fs, time::Duration};

type Failure = Box<dyn Error + Send + Sync>;

fn client() -> Result<reqwest::Client, reqwest::Error> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(20))
        .build()
}

async fn import(args: &[String], config: &Config) -> Result<(), Failure> {
    let (source, origin, path, slug, amount, asset, recipient) = match args {
        [source, origin, path, slug] => (
            source, origin, path, slug,
            config.required("LOOKER_AMOUNT")?,
            config.required("LOOKER_ASSET")?,
            config.required("LOOKER_RECIPIENT")?,
        ),
        [source, origin, path, slug, amount, asset, recipient] => (
            source, origin, path, slug, amount.clone(), asset.clone(), recipient.clone(),
        ),
        _ => return Err("Usage: looker import <openapi.json-or-https-url> <upstream-origin> <path> <slug> [<atomic-amount> <asset-id> <recipient-id>]".into()),
    };
    let spec = if source.starts_with("https://") {
        client()?
            .get(source)
            .send()
            .await?
            .error_for_status()?
            .bytes()
            .await?
            .to_vec()
    } else {
        fs::read(source)?
    };
    let route = registry::import(
        &spec,
        origin,
        path,
        slug,
        amount.parse()?,
        &asset,
        &recipient,
    )?;
    println!("{}", serde_json::to_string_pretty(&route)?);
    Ok(())
}

#[tokio::main]
async fn main() -> Result<(), Failure> {
    let config = Config::load()?;
    let args: Vec<_> = env::args().skip(1).collect();
    match args.as_slice() {
        [cmd, rest @ ..] if cmd == "import" => import(rest, &config).await?,
        [cmd, bind, database] if cmd == "hedera-example" => {
            hedera::serve(bind, database.into()).await?;
        }
        [cmd, route_file] if cmd == "route-digest" => {
            let route: registry::Route = serde_json::from_slice(&fs::read(route_file)?)?;
            route.validate()?;
            println!("{}", governance::route_digest(&route)?);
        }
        [cmd, route_file, public_origin, bind, state] if matches!(cmd.as_str(), "serve" | "serve-governed") => {
            let route = serde_json::from_slice(&fs::read(route_file)?)?;
            let facilitator = config.get("LOOKER_FACILITATOR").unwrap_or_else(|| "https://api.testnet.blocky402.com".into());
            let client = client()?;
            let governance = if cmd == "serve-governed" {
                Some(governance::Governance::new(
                    &config.required("LOOKER_SEPOLIA_RPC")?,
                    config.required("LOOKER_APPROVAL_REGISTRY")?,
                    client.clone(),
                ).await?)
            } else {
                None
            };
            server::serve(route, public_origin, bind, state, &facilitator, client, governance).await?;
        }
        _ => return Err(concat!(
            "Usage:\n",
            "  looker import <openapi.json-or-https-url> <upstream-origin> <path> <slug> [<atomic-amount> <asset-id> <recipient-id>]\n",
            "  looker route-digest <route.json>\n",
            "  looker serve|serve-governed <route.json> <public-origin> <bind-address> <state-directory>\n",
            "  looker hedera-example <bind-address> <sqlite-database>"
        ).into()),
    }
    Ok(())
}
