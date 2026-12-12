use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use rand::RngCore;
use reqwest::blocking::Client;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::net::TcpListener;
use std::process::Command;
use std::time::{Duration, Instant};
use url::Url;

#[derive(Deserialize)]
struct GoogleTokenResponse {
    id_token: Option<String>,
    error: Option<String>,
    error_description: Option<String>,
}

pub struct OAuthCodeResult {
    pub code: String,
    pub code_verifier: String,
    pub redirect_uri: String,
}

fn random_url_safe(len: usize) -> String {
    let mut bytes = vec![0u8; len];
    rand::thread_rng().fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

fn pkce_challenge(verifier: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(verifier.as_bytes());
    let digest = hasher.finalize();
    URL_SAFE_NO_PAD.encode(digest)
}

fn open_browser(auth_url: &str) -> Result<(), String> {
    use std::process::Stdio;
    #[cfg(target_os = "linux")]
    let status = Command::new("xdg-open")
        .arg(auth_url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    #[cfg(target_os = "windows")]
    let status = {
        let escaped = auth_url.replace('&', "^&");
        Command::new("cmd").args(["/C", "start", "", &escaped]).spawn()
    };
    #[cfg(target_os = "macos")]
    let status = Command::new("open").arg(auth_url).spawn();

    status
        .map(|_| ())
        .map_err(|e| format!("Não foi possível abrir o browser: {e}"))
}

fn parse_callback_query(request_str: &str) -> Result<(String, String), String> {
    let first_line = request_str.lines().next().unwrap_or("");
    let path = first_line
        .split_whitespace()
        .nth(1)
        .ok_or("Pedido HTTP de callback inválido.")?;

    let parsed = Url::parse(&format!("http://127.0.0.1{path}"))
        .map_err(|e| format!("URL de callback inválido: {e}"))?;

    let mut code = None;
    let mut state = None;
    let mut err = None;

    for (k, v) in parsed.query_pairs() {
        match k.as_ref() {
            "code" => code = Some(v.into_owned()),
            "state" => state = Some(v.into_owned()),
            "error" => err = Some(v.into_owned()),
            _ => {}
        }
    }

    if let Some(e) = err {
        return Err(format!("Login Google cancelado ou recusado: {e}"));
    }
    Ok((
        code.ok_or("Código OAuth em falta no callback.")?,
        state.ok_or("State OAuth em falta no callback.")?,
    ))
}

pub fn run_google_loopback_pkce_code(client_id: &str) -> Result<OAuthCodeResult, String> {
    let client_id = client_id.trim();
    if client_id.is_empty() {
        return Err("Google Client ID é obrigatório.".into());
    }

    let listener = TcpListener::bind("127.0.0.1:53682")
        .or_else(|_| TcpListener::bind("127.0.0.1:0"))
        .map_err(|e| format!("Erro ao abrir porta local: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Erro ao ler porta local: {e}"))?
        .port();
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("Erro ao configurar listener: {e}"))?;

    let redirect_uri = format!("http://127.0.0.1:{port}/callback");
    let code_verifier = random_url_safe(32);
    let code_challenge = pkce_challenge(&code_verifier);
    let expected_state = random_url_safe(24);

    let mut auth_url = Url::parse("https://accounts.google.com/o/oauth2/v2/auth")
        .map_err(|e| e.to_string())?;
    auth_url
        .query_pairs_mut()
        .append_pair("client_id", client_id)
        .append_pair("redirect_uri", &redirect_uri)
        .append_pair("response_type", "code")
        .append_pair("scope", "openid email profile")
        .append_pair("code_challenge", &code_challenge)
        .append_pair("code_challenge_method", "S256")
        .append_pair("state", &expected_state)
        .append_pair("prompt", "select_account");

    open_browser(auth_url.as_str())?;

    let deadline = Instant::now() + Duration::from_secs(120);
    let mut attempts = 0usize;
    let (code, state) = loop {
        if attempts >= 16 {
            return Err("Callback OAuth não recebido.".into());
        }
        let mut stream = loop {
            match listener.accept() {
                Ok((s, _)) => break s,
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    if Instant::now() > deadline {
                        return Err("Tempo limite de 2 minutos excedido para login Google.".into());
                    }
                    std::thread::sleep(Duration::from_millis(100));
                }
                Err(e) => return Err(format!("Erro no servidor loopback OAuth: {e}")),
            }
        };

        let _ = stream.set_nonblocking(false);
        let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
        let mut buf = [0u8; 8192];
        let n = stream.read(&mut buf).unwrap_or(0);
        if n == 0 {
            attempts += 1;
            continue;
        }
        let req_str = String::from_utf8_lossy(&buf[..n]);
        let first_line = req_str.lines().next().unwrap_or("");
        let path = first_line.split_whitespace().nth(1).unwrap_or("");

        if !path.starts_with("/callback") {
            let not_found =
                "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
            let _ = stream.write_all(not_found.as_bytes());
            let _ = stream.flush();
            let _ = stream.shutdown(std::net::Shutdown::Write);
            attempts += 1;
            continue;
        }

        let result = parse_callback_query(&req_str);
        let html = match &result {
            Ok((_, state)) if state == &expected_state => {
                "<html><body style='font-family:sans-serif;text-align:center;padding:40px;background:#0f172a;color:#f8fafc'><h2>Login concluído com sucesso!</h2><p>Podes fechar este separador e voltar ao MyStreaks Desktop.</p></body></html>"
            }
            _ => {
                "<html><body style='font-family:sans-serif;text-align:center;padding:40px;background:#0f172a;color:#fca5a5'><h2>Erro na autenticação</h2><p>Podes fechar este separador e tentar novamente.</p></body></html>"
            }
        };
        let response = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            html.len(),
            html
        );
        let _ = stream.write_all(response.as_bytes());
        let _ = stream.flush();
        let _ = stream.shutdown(std::net::Shutdown::Write);

        break result?;
    };
    if state != expected_state {
        return Err("Falha de segurança: OAuth state inválido.".into());
    }

    Ok(OAuthCodeResult {
        code,
        code_verifier,
        redirect_uri,
    })
}

pub fn run_google_loopback_oauth(
    client_id: &str,
    client_secret: Option<&str>,
) -> Result<String, String> {
    let client_id = client_id.trim();
    let pkce = run_google_loopback_pkce_code(client_id)?;

    let mut form = vec![
        ("code", pkce.code.as_str()),
        ("client_id", client_id),
        ("redirect_uri", pkce.redirect_uri.as_str()),
        ("code_verifier", pkce.code_verifier.as_str()),
        ("grant_type", "authorization_code"),
    ];
    if let Some(secret) = client_secret.map(str::trim).filter(|s| !s.is_empty()) {
        form.push(("client_secret", secret));
    }

    let client = Client::new();
    let token_resp = client
        .post("https://oauth2.googleapis.com/token")
        .form(&form)
        .send()
        .map_err(|e| format!("Erro ao trocar código OAuth na Google: {e}"))?;

    let parsed: GoogleTokenResponse = token_resp.json().map_err(|e| e.to_string())?;
    if let Some(err) = parsed.error {
        let desc = parsed.error_description.unwrap_or_default();
        return Err(format!("Erro Google OAuth ({err}): {desc}"));
    }

    parsed
        .id_token
        .ok_or_else(|| "Google não devolveu id_token.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_and_callback_parser_work() {
        let challenge = pkce_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk");
        assert_eq!(challenge, "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");

        let req = "GET /callback?code=abc123&state=xyz789 HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n";
        let (code, state) = parse_callback_query(req).unwrap();
        assert_eq!(code, "abc123");
        assert_eq!(state, "xyz789");
    }
}
