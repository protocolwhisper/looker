use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Route {
    pub slug: String,
    pub description: String,
    pub upstream: String,
    pub request: Object,
    pub amount: u64,
    pub asset: String,
    pub recipient: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Object {
    pub properties: std::collections::BTreeMap<String, Scalar>,
    pub required: Vec<String>,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Scalar {
    String,
    Integer,
    Number,
    Boolean,
}

impl Object {
    pub fn validate(&self, value: &Value) -> Result<(), String> {
        let fields = value.as_object().ok_or("expected a JSON object")?;
        for key in &self.required {
            if !fields.contains_key(key) {
                return Err(format!("missing field {key}"));
            }
        }
        for (key, value) in fields {
            let valid = match self.properties.get(key) {
                Some(Scalar::String) => value.is_string(),
                Some(Scalar::Integer) => value.is_i64() || value.is_u64(),
                Some(Scalar::Number) => value.is_number(),
                Some(Scalar::Boolean) => value.is_boolean(),
                None => return Err(format!("unknown field {key}")),
            };
            if !valid {
                return Err(format!("invalid type for {key}"));
            }
        }
        Ok(())
    }
}

impl Route {
    pub fn validate(&self) -> Result<(), String> {
        if self.slug.is_empty()
            || !self
                .slug
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        {
            return Err("invalid route slug".into());
        }
        if self.amount == 0 || !entity(&self.asset) || !entity(&self.recipient) {
            return Err("expected positive atomic amount and numeric Hedera IDs".into());
        }
        url(&self.upstream)?;
        Ok(())
    }
}

fn entity(id: &str) -> bool {
    id.split('.').count() == 3 && id.split('.').all(|part| part.parse::<u64>().is_ok())
}

pub fn url(input: &str) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(input).map_err(|e| e.to_string())?;
    if !(url.scheme() == "https"
        || url.scheme() == "http"
            && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")))
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err(
            "expected HTTPS or local development HTTP without credentials or fragments".into(),
        );
    }
    Ok(url)
}

pub fn import(
    spec: &[u8],
    origin: &str,
    path: &str,
    slug: &str,
    amount: u64,
    asset: &str,
    recipient: &str,
) -> Result<Route, String> {
    let spec: Value = serde_json::from_slice(spec).map_err(|e| e.to_string())?;
    let origin = url(origin)?;
    if origin.path() != "/"
        || origin.query().is_some()
        || !path.starts_with('/')
        || path.starts_with("//")
        || path.contains(['{', '}', '?', '#', '\\', '%'])
    {
        return Err("expected an origin and a concrete OpenAPI path".into());
    }
    let item = &spec["paths"][path];
    let operation = item["post"]
        .as_object()
        .ok_or("expected a POST operation")?;
    if item.get("parameters").is_some() || operation.contains_key("parameters") {
        return Err("path and query parameters are unsupported in this importer".into());
    }
    let schema = operation
        .get("requestBody")
        .and_then(|body| body.pointer("/content/application~1json/schema"))
        .and_then(Value::as_object)
        .ok_or("expected an inline JSON request schema")?;
    if schema.get("type").and_then(Value::as_str) != Some("object")
        || schema.keys().any(|key| {
            !matches!(
                key.as_str(),
                "type"
                    | "properties"
                    | "required"
                    | "additionalProperties"
                    | "description"
                    | "title"
            )
        })
        || schema
            .get("additionalProperties")
            .is_some_and(|value| !value.is_boolean())
    {
        return Err("only flat object schemas are supported".into());
    }
    let properties = schema
        .get("properties")
        .and_then(Value::as_object)
        .ok_or("missing object properties")?;
    let properties = properties
        .iter()
        .map(|(key, value)| {
            let field = value.as_object().ok_or("invalid property")?;
            if field
                .keys()
                .any(|key| !matches!(key.as_str(), "type" | "description" | "title" | "example"))
            {
                return Err("unsupported property constraint");
            }
            let kind =
                serde_json::from_value(field.get("type").cloned().ok_or("missing property type")?)
                    .map_err(|_| "only scalar property types are supported")?;
            Ok((key.clone(), kind))
        })
        .collect::<Result<std::collections::BTreeMap<_, _>, _>>()?;
    let required: Vec<String> = schema
        .get("required")
        .map(|v| serde_json::from_value(v.clone()))
        .transpose()
        .map_err(|_| "invalid required list")?
        .unwrap_or_default();
    if required.iter().any(|key| !properties.contains_key(key)) {
        return Err("unknown required property".into());
    }
    let route = Route {
        slug: slug.into(),
        description: operation
            .get("summary")
            .and_then(Value::as_str)
            .unwrap_or(slug)
            .into(),
        upstream: origin.join(path).map_err(|e| e.to_string())?.to_string(),
        request: Object {
            properties,
            required,
        },
        amount,
        asset: asset.into(),
        recipient: recipient.into(),
    };
    route.validate()?;
    Ok(route)
}
