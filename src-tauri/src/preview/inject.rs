//! Puts the live-reload and key-forwarding script into served HTML.

/// The script injected into every served HTML document.
pub const CLIENT: &str = include_str!("client.js");

/// `html` with the client script just before the last `</body>`, or at the
/// end when there is none. A document that already has it is left alone.
pub fn inject(html: &str) -> String {
    if html.contains(CLIENT) {
        return html.to_string();
    }
    // ASCII lowercasing keeps every byte offset.
    let at = html
        .to_ascii_lowercase()
        .rfind("</body>")
        .unwrap_or(html.len());
    let mut out = String::with_capacity(html.len() + CLIENT.len() + 17);
    out.push_str(&html[..at]);
    out.push_str("<script>");
    out.push_str(CLIENT);
    out.push_str("</script>");
    out.push_str(&html[at..]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inject_before_last_body_close() {
        let out = inject("<body></body><p>x</p></body>");
        let at = out.find(CLIENT).unwrap();
        assert!(out[at..].ends_with("</script></body>"));
        assert!(out.starts_with("<body></body><p>x</p><script>"));
    }

    #[test]
    fn inject_case_insensitive() {
        let out = inject("<BODY>hi</BODY>");
        assert!(out.ends_with("</script></BODY>"));
        assert!(out.starts_with("<BODY>hi<script>"));
    }

    #[test]
    fn inject_appends_without_body() {
        let out = inject("<p>hi</p>");
        assert!(out.starts_with("<p>hi</p><script>"));
        assert!(out.ends_with("</script>"));
    }

    #[test]
    fn inject_once() {
        let out = inject(&inject("<body></body>"));
        assert_eq!(out.matches(CLIENT).count(), 1);
    }
}
