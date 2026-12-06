use std::{collections::BTreeMap, env, fs, io};

#[derive(Default)]
pub struct Config(BTreeMap<String, String>);

impl Config {
    pub fn load() -> io::Result<Self> {
        match fs::read_to_string(".env") {
            Ok(contents) => Self::parse(&contents),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Self::default()),
            Err(error) => Err(error),
        }
    }

    fn parse(contents: &str) -> io::Result<Self> {
        let mut values = BTreeMap::new();
        for (index, line) in contents.lines().enumerate() {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            let invalid = || {
                io::Error::new(
                    io::ErrorKind::InvalidData,
                    format!("invalid .env entry on line {}", index + 1),
                )
            };
            let (key, value) = line.split_once('=').ok_or_else(invalid)?;
            let key = key.trim();
            if key.is_empty()
                || !key
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
            {
                return Err(invalid());
            }
            let value = value.trim();
            let value = match value.as_bytes().first() {
                Some(b'\'' | b'"') => {
                    let quote = value.as_bytes()[0] as char;
                    value[1..].strip_suffix(quote).ok_or_else(invalid)?
                }
                _ => value
                    .split_once('#')
                    .map_or(value, |(value, _)| value.trim_end()),
            };
            values.insert(key.to_owned(), value.to_owned());
        }
        Ok(Self(values))
    }

    pub fn get(&self, key: &str) -> Option<String> {
        env::var(key).ok().or_else(|| self.0.get(key).cloned())
    }

    pub fn required(&self, key: &str) -> io::Result<String> {
        self.get(key)
            .filter(|value| !value.is_empty())
            .ok_or_else(|| {
                io::Error::new(
                    io::ErrorKind::InvalidInput,
                    format!("set {key} in .env or the process environment"),
                )
            })
    }
}
