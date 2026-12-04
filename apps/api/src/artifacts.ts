import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Artifact service (PRD §17, SEC-05, SEC-06). Evidence files are private:
 *  - stored under a per-job prefix `jobs/<jobId>/<attemptId>/<name>`, encrypted with AES-256-GCM under a
 *    key derived per job from the master key (HKDF), the storage key bound as associated data;
 *  - reached only through short-lived HMAC-signed URLs issued after an authorization check;
 *  - limited in size, count, name and media type. Archives and executables are refused outright, so no
 *    extraction ever happens. JSON must parse and text must be UTF-8 before a file is VERIFIED.
 * Integrity is checked against the declared SHA-256 and byte length before anything is accepted.
 */
export const MAX_ARTIFACT_BYTES = 1024 * 1024;
export const MAX_ARTIFACTS_PER_ATTEMPT = 16;
/**
 * A subset of the frozen evidence-manifest media types. `application/zip` is refused in P0 (no archive is
 * ever extracted) and `image/png` waits for the browser profile.
 */
export const ALLOWED_MEDIA_TYPES = new Set(["application/json", "text/plain"]);
export const ARTIFACT_NAME = /^[a-z0-9][a-z0-9._-]{0,62}$/;
const REFUSED_EXTENSIONS =
  /\.(zip|tar|gz|tgz|bz2|xz|7z|rar|jar|war|exe|dll|so|dylib|sh|bat|cmd|ps1|js|mjs|html?|svg)$/i;

export function artifactNameIssue(name: string): string | null {
  if (!ARTIFACT_NAME.test(name) || name.includes("..")) return "INVALID_NAME";
  if (REFUSED_EXTENSIONS.test(name)) return "REFUSED_FILE_TYPE";
  return null;
}

/** Content check run before an upload is accepted (the P0 stand-in for a quarantine scan). */
export function contentIssue(mediaType: string, bytes: Uint8Array): string | null {
  if (!ALLOWED_MEDIA_TYPES.has(mediaType)) return "REFUSED_MEDIA_TYPE";
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return "NOT_UTF8";
  }
  if (mediaType === "application/json") {
    try {
      JSON.parse(text);
    } catch {
      return "INVALID_JSON";
    }
  }
  return null;
}

export function storageKey(jobId: string, attemptId: string, name: string): string {
  if (!/^0x[0-9a-f]{64}$/.test(jobId) || !/^attempt_[A-Za-z0-9]{1,64}$/.test(attemptId)) {
    throw new Error("invalid storage key parts");
  }
  if (artifactNameIssue(name)) throw new Error("invalid artifact name");
  return `jobs/${jobId}/${attemptId}/${name}`;
}

export interface BlobStore {
  put(key: string, blob: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<void>;
}

/** Local filesystem blob store. Keys are validated and resolved strictly inside the root. */
export function fsBlobStore(root: string): BlobStore {
  const base = path.resolve(root);
  const resolve = (key: string) => {
    if (!/^jobs\/0x[0-9a-f]{64}\/attempt_[A-Za-z0-9]{1,64}\/[a-z0-9][a-z0-9._-]{0,62}$/.test(key)) {
      throw new Error("invalid storage key");
    }
    const p = path.resolve(base, key);
    if (!p.startsWith(base + path.sep)) throw new Error("storage key escapes the root");
    return p;
  };
  return {
    async put(key, blob) {
      const p = resolve(key);
      await mkdir(path.dirname(p), { recursive: true, mode: 0o700 });
      const tmp = `${p}.${randomBytes(6).toString("hex")}.tmp`;
      await writeFile(tmp, blob, { mode: 0o600 });
      await rename(tmp, p);
    },
    async get(key) {
      try {
        return new Uint8Array(await readFile(resolve(key)));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw e;
      }
    },
    async delete(key) {
      await rm(resolve(key), { force: true });
    },
  };
}

const MAGIC = Buffer.from("FAV1");

export class ArtifactVault {
  readonly #master: Buffer;
  readonly #presignKey: Buffer;
  readonly store: BlobStore;

  constructor(masterKey: Buffer, store: BlobStore) {
    if (masterKey.length !== 32) throw new Error("artifact master key must be 32 bytes");
    this.#master = masterKey;
    this.#presignKey = Buffer.from(
      hkdfSync("sha256", masterKey, Buffer.alloc(0), "fedora-presign-v1", 32),
    );
    this.store = store;
  }

  #jobKey(jobId: string): Buffer {
    return Buffer.from(hkdfSync("sha256", this.#master, jobId, "fedora-artifact-v1", 32));
  }

  async put(jobId: string, key: string, plaintext: Uint8Array): Promise<void> {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#jobKey(jobId), iv);
    cipher.setAAD(Buffer.from(key));
    const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    await this.store.put(key, Buffer.concat([MAGIC, iv, cipher.getAuthTag(), ct]));
  }

  async get(jobId: string, key: string): Promise<Uint8Array | null> {
    const blob = await this.store.get(key);
    if (!blob) return null;
    const b = Buffer.from(blob);
    if (!b.subarray(0, 4).equals(MAGIC)) throw new Error("artifact blob has an unknown format");
    const decipher = createDecipheriv("aes-256-gcm", this.#jobKey(jobId), b.subarray(4, 16));
    decipher.setAAD(Buffer.from(key));
    decipher.setAuthTag(b.subarray(16, 32));
    return new Uint8Array(Buffer.concat([decipher.update(b.subarray(32)), decipher.final()]));
  }

  /** Signs a short-lived capability for one artifact operation. */
  presign(claims: PresignClaims): string {
    const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
    const mac = createHmac("sha256", this.#presignKey).update(body).digest("base64url");
    return `${body}.${mac}`;
  }

  /** Verifies a presigned token for the expected operation; null if forged, altered or expired. */
  verify(token: string, op: PresignClaims["op"], nowSeconds: number): PresignClaims | null {
    const [body, mac] = token.split(".");
    if (!body || !mac || token.split(".").length !== 2) return null;
    const expected = createHmac("sha256", this.#presignKey).update(body).digest();
    const given = Buffer.from(mac, "base64url");
    // Canonical encoding only: the decoder ignores the trailing pad bits, so a non-canonical
    // spelling of the same MAC would otherwise verify and one link would have several valid forms.
    if (given.toString("base64url") !== mac) return null;
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    let claims: PresignClaims;
    try {
      claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as PresignClaims;
    } catch {
      return null;
    }
    if (claims.op !== op || typeof claims.exp !== "number" || claims.exp <= nowSeconds) return null;
    return claims;
  }
}

export interface PresignClaims {
  op: "put" | "get";
  /** artifacts.id */
  artifactId: string;
  jobId: string;
  key: string;
  /** Who the URL was issued to (audited on use). */
  principalId: string;
  exp: number;
}
