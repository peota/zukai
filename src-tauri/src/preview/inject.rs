//! Puts the live-reload and key-forwarding script into served HTML.

/// The script every served HTML document loads, from `CLIENT_PATH`.
pub const CLIENT: &str = include_str!("client.js");

/// Where the site serves `CLIENT`.
pub const CLIENT_PATH: &str = "/__zukai/client.js";

/// The tag that loads `CLIENT`. An external script, not inline code, so a
/// page's own CSP allowing `'self'` scripts doesn't block it.
pub const CLIENT_TAG: &str = "<script src=\"/__zukai/client.js\"></script>";

/// `html` with the client tag just before the last `</body>`, or at the end
/// when there is none. A document that already has it is left alone.
pub fn inject(html: &str) -> String {
    if html.contains(CLIENT_TAG) {
        return html.to_string();
    }
    // ASCII lowercasing keeps every byte offset.
    let at = html
        .to_ascii_lowercase()
        .rfind("</body>")
        .unwrap_or(html.len());
    let mut out = String::with_capacity(html.len() + CLIENT_TAG.len());
    out.push_str(&html[..at]);
    out.push_str(CLIENT_TAG);
    out.push_str(&html[at..]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inject_before_last_body_close() {
        let out = inject("<body></body><p>x</p></body>");
        assert_eq!(
            out,
            "<body></body><p>x</p><script src=\"/__zukai/client.js\"></script></body>"
        );
        assert!(!out.contains(CLIENT));
    }

    #[test]
    fn inject_case_insensitive() {
        let out = inject("<BODY>hi</BODY>");
        assert_eq!(
            out,
            "<BODY>hi<script src=\"/__zukai/client.js\"></script></BODY>"
        );
    }

    #[test]
    fn inject_appends_without_body() {
        let out = inject("<p>hi</p>");
        assert_eq!(out, "<p>hi</p><script src=\"/__zukai/client.js\"></script>");
    }

    #[test]
    fn inject_once() {
        let out = inject(&inject("<body></body>"));
        assert_eq!(out.matches(CLIENT_TAG).count(), 1);
    }

    #[test]
    fn client_tag_loads_client_path() {
        assert!(CLIENT_TAG.contains(&format!("src=\"{CLIENT_PATH}\"")));
    }
}
