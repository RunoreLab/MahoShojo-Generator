//! 保持桌面归档、协议和标识符所用的小写 SHA-256 文本格式。
use sha2::{digest::Output, Sha256};
use std::fmt::Write;

pub(crate) fn hex(digest: Output<Sha256>) -> String {
    encode("", digest)
}

pub(crate) fn tagged(digest: Output<Sha256>) -> String {
    encode("sha256:", digest)
}

fn encode(prefix: &str, digest: Output<Sha256>) -> String {
    let mut text = String::with_capacity(prefix.len() + digest.len() * 2);
    text.push_str(prefix);
    for byte in digest {
        write!(text, "{byte:02x}").expect("写入 String 不会失败");
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::Digest;

    #[test]
    fn stable_lowercase_hex_preserves_zeroes_and_wire_prefix() {
        let digest = Sha256::digest(b"abc");
        let expected = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        assert_eq!(hex(digest), expected);
        assert_eq!(tagged(digest), format!("sha256:{expected}"));
    }
}
