import { createHash, X509Certificate } from "node:crypto";
import { compactVerify, decodeProtectedHeader } from "jose";

// SHA-256 of Apple Root CA - G3, the root of every App Store signature.
export const APPLE_ROOT_CA_G3_SHA256 = "63343ABFB89A6A03EBB57E9B3F5FA7BE7C4F5C756F3017B3A8C488C3653E9179";
// Apple's marker extensions on the App Store receipt-signing leaf and the WWDR intermediate.
const LEAF_OID = "1.2.840.113635.100.6.11.1";
const INTERMEDIATE_OID = "1.2.840.113635.100.6.2.1";

function fingerprint(certificate) {
  return createHash("sha256").update(certificate.raw).digest("hex").toUpperCase();
}

function hasExtension(certificate, oid) {
  // Node exposes no extension list; the OID's DER encoding is found in the raw certificate.
  const parts = oid.split(".").map(Number);
  const bytes = [parts[0] * 40 + parts[1]];
  for (const value of parts.slice(2)) {
    const chunk = [value & 0x7f];
    for (let rest = value >> 7; rest; rest >>= 7) chunk.unshift((rest & 0x7f) | 0x80);
    bytes.push(...chunk);
  }
  return certificate.raw.includes(Buffer.from([0x06, bytes.length, ...bytes]));
}

function validAt(certificate, at) {
  return Date.parse(certificate.validFrom) <= at && at <= Date.parse(certificate.validTo);
}

/**
 * Verifies an App Store signed payload (a transaction, renewal info or server
 * notification): its x5c chain must lead to Apple Root CA - G3 through Apple's
 * intermediate and leaf, and the leaf must have signed it. Returns the payload.
 */
export async function verifyAppleJws(jws, { rootFingerprints = [APPLE_ROOT_CA_G3_SHA256], now = Date.now() } = {}) {
  const header = decodeProtectedHeader(String(jws || ""));
  if (header.alg !== "ES256" || !Array.isArray(header.x5c) || header.x5c.length !== 3) {
    throw new Error("Unexpected App Store signature header");
  }
  const [leaf, intermediate, root] = header.x5c.map((der) => new X509Certificate(Buffer.from(der, "base64")));
  if (!rootFingerprints.includes(fingerprint(root))) throw new Error("App Store signature is not rooted at Apple");
  if (!root.verify(root.publicKey) || !intermediate.verify(root.publicKey) || !leaf.verify(intermediate.publicKey)) {
    throw new Error("App Store certificate chain does not verify");
  }
  if (!intermediate.ca || !hasExtension(intermediate, INTERMEDIATE_OID) || !hasExtension(leaf, LEAF_OID)) {
    throw new Error("App Store certificates are not Apple's signing certificates");
  }
  const { payload: bytes } = await compactVerify(jws, leaf.publicKey);
  const payload = JSON.parse(new TextDecoder().decode(bytes));
  // Checked when Apple signed it: a lifetime purchase restored years later
  // still carries the signature it was issued with.
  const signedAt = Number(payload.signedDate) || now;
  if (signedAt > now + 5 * 60 * 1000 || ![leaf, intermediate, root].every((certificate) => validAt(certificate, signedAt))) {
    throw new Error("App Store certificate is outside its validity period");
  }
  return payload;
}
