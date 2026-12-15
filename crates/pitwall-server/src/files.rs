//! Images pinned to the board. They are kept next to the board, in `files/`,
//! named by their content, so the same picture is stored once and a name
//! cannot be guessed. Only raster images are taken: an SVG could carry script
//! and would run with the board's origin.

use sha2::{Digest, Sha256};

/// The largest image the board takes.
pub const MAX_BYTES: usize = 10 * 1024 * 1024;

/// The folder, next to the board file, where images are kept.
pub const DIR: &str = "files";

/// What an image is, by its first bytes, not by what the client says:
/// its file extension and MIME type.
pub fn kind_of(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some(("png", "image/png"))
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some(("jpg", "image/jpeg"))
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some(("gif", "image/gif"))
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some(("webp", "image/webp"))
    } else {
        None
    }
}

/// The name an image is kept under: 16 hex digits of its SHA-256 and its extension.
pub fn name_for(bytes: &[u8], ext: &str) -> String {
    let digest = Sha256::digest(bytes);
    let hex: String = digest.iter().take(8).map(|b| format!("{b:02x}")).collect();
    format!("{hex}.{ext}")
}

/// The MIME type of a stored image's name, or `None` if it is not one this
/// module could have written (so no path ever leaves `files/`).
pub fn mime_of(name: &str) -> Option<&'static str> {
    let (stem, ext) = name.split_once('.')?;
    if stem.len() != 16 || !stem.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return None;
    }
    match ext {
        "png" => Some("image/png"),
        "jpg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR";

    #[test]
    fn images_are_known_by_their_bytes() {
        assert_eq!(kind_of(PNG), Some(("png", "image/png")));
        assert_eq!(kind_of(&[0xFF, 0xD8, 0xFF, 0xE0]), Some(("jpg", "image/jpeg")));
        assert_eq!(kind_of(b"GIF89a...."), Some(("gif", "image/gif")));
        assert_eq!(kind_of(b"RIFF\0\0\0\0WEBPVP8 "), Some(("webp", "image/webp")));
        assert_eq!(kind_of(b"<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>"), None);
        assert_eq!(kind_of(b"hello"), None);
    }

    #[test]
    fn names_come_from_the_content_and_cannot_leave_the_folder() {
        let name = name_for(PNG, "png");
        assert_eq!(name.len(), 20);
        assert_eq!(name, name_for(PNG, "png"), "the same bytes, the same name");
        assert_eq!(mime_of(&name), Some("image/png"));
        for bad in ["../board.canvas", "0123456789abcdef.svg", "0123456789ABCDEF.png", "0123456789abcde.png", "x/0123456789abcdef.png", "0123456789abcdef"] {
            assert_eq!(mime_of(bad), None, "{bad}");
        }
    }
}
