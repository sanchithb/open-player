import { createHash } from "node:crypto";
import type { Sha256 } from "../src/types.js";

/** Node's SHA-256 as the injected digest (tests only; the core never imports node:crypto). */
export const sha256: Sha256 = (data) => new Uint8Array(createHash("sha256").update(data).digest());
export const sha256Async: Sha256 = async (data) => sha256(data);
