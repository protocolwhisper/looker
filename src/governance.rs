use crate::{Failure, registry::Route};
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};

pub trait RouteApproval: Send + Sync {
    fn permits<'a>(
        &'a self,
        digest: &'a str,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<bool, Failure>> + Send + 'a>>;
}

#[derive(Clone)]
pub struct Governance {
    rpc: reqwest::Url,
    registry: String,
    client: reqwest::Client,
}

#[derive(Deserialize)]
struct RpcResult {
    result: String,
}

pub fn route_digest(route: &Route) -> Result<String, Failure> {
    let encoded = serde_json::to_vec(route)?;
    let mut sha = Sha256::new();
    sha.update(b"looker:hedera:testnet:route:v1\0");
    sha.update(encoded);
    Ok(format!("0x{:x}", sha.finalize()))
}

impl Governance {
    pub async fn new(
        rpc: &str,
        registry: String,
        client: reqwest::Client,
    ) -> Result<Self, Failure> {
        if !is_hex(&registry, 40) {
            return Err("LOOKER_APPROVAL_REGISTRY must be an EVM address".into());
        }
        let governance = Self {
            rpc: crate::registry::url(rpc)?,
            registry,
            client,
        };
        if governance.rpc("eth_chainId", json!([])).await? != "0xaa36a7" {
            return Err("Looker governance RPC must be Ethereum Sepolia".into());
        }
        let code = governance
            .rpc("eth_getCode", json!([governance.registry, "latest"]))
            .await?;
        if code == "0x" {
            return Err("approval registry has no deployed code".into());
        }
        Ok(governance)
    }

    async fn lookup(&self, digest: &str) -> Result<bool, Failure> {
        let approved = self
            .rpc("eth_getStorageAt", json!([self.registry, "0x0", "latest"]))
            .await?;
        if !is_hex(&approved, 64) {
            return Err("approval registry returned an invalid digest".into());
        }
        Ok(approved.eq_ignore_ascii_case(digest))
    }

    async fn rpc(&self, method: &str, params: serde_json::Value) -> Result<String, Failure> {
        let result: RpcResult = self
            .client
            .post(self.rpc.clone())
            .json(&json!({"jsonrpc":"2.0", "id":1, "method":method, "params":params}))
            .send()
            .await
            .map_err(|error| error.without_url())?
            .error_for_status()
            .map_err(|error| error.without_url())?
            .json()
            .await
            .map_err(|error| error.without_url())?;
        Ok(result.result)
    }
}

impl RouteApproval for Governance {
    fn permits<'a>(
        &'a self,
        digest: &'a str,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<bool, Failure>> + Send + 'a>>
    {
        Box::pin(self.lookup(digest))
    }
}

fn is_hex(value: &str, size: usize) -> bool {
    value
        .strip_prefix("0x")
        .is_some_and(|hex| hex.len() == size && hex.bytes().all(|byte| byte.is_ascii_hexdigit()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn approval_commits_to_price_and_recipient() {
        let mut route = crate::registry::import(
            include_bytes!("../examples/openapi.json"),
            "https://example.com",
            "/lookup",
            "lookup",
            100,
            "0.0.0",
            "0.0.1234",
        )
        .unwrap();
        let original = route_digest(&route).unwrap();
        let round_trip =
            serde_json::from_slice(&serde_json::to_vec_pretty(&route).unwrap()).unwrap();
        assert_eq!(original, route_digest(&round_trip).unwrap());
        route.recipient = "0.0.1235".into();
        let changed_recipient = route_digest(&route).unwrap();
        assert_ne!(original, changed_recipient);
        route.amount += 1;
        assert_ne!(changed_recipient, route_digest(&route).unwrap());
    }
}
