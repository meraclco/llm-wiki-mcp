// Wiring for the local server: FsStorage per KB, ScanIndex, local features.
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseConfig, type Config } from "../core/config.js";
import { createMcpServer } from "../core/mcp.js";
import { KbService } from "../core/service.js";
import { Skills } from "../core/skills.js";
import type { Storage } from "../core/storage.js";
import { ScanIndex } from "../index/scan.js";
import { FsStorage } from "../storage/fs.js";
import { expandHome, localFeatures } from "./features.js";

export function loadConfig(file: string): Config {
  const cfg = parseConfig(readFileSync(file, "utf8"));
  const base = path.dirname(path.resolve(file));
  for (const k of cfg.kbs) {
    if (!k.path) throw new Error(`KB ${k.id} needs "path" (the local clone) in the local config.`);
    k.path = path.resolve(base, expandHome(k.path));
  }
  for (const v of cfg.vaults) v.path = path.resolve(base, expandHome(v.path));
  return cfg;
}

export function buildLocal(config: Config, client = "local") {
  const storages = new Map<string, Storage>(config.kbs.map((k) => [k.id, new FsStorage(k.path!)]));
  const skills = new Skills(storages);
  const service = new KbService({ config, storages, index: new ScanIndex(storages), skills, client, local: localFeatures(config.vaults) });
  return { service, skills, server: createMcpServer(service, skills) };
}
