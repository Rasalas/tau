import { compareVersions } from "tau/host-extension";

/** Pinned from agentclientprotocol/registry, antigravity-acp/agent.json, 2026-12-12. */
export const ANTIGRAVITY_RELEASE_VERSION = "1.5.29";
/** First CLI with both an ACP server and a dedicated, non-prompt usage command. */
export const MIN_AGY_VERSION = "1.5.22";

export function supportsAgy(version: string): boolean {
  return typeof version === "string" && /^\d+\.\d+\.\d+$/u.test(version) && compareVersions(version, MIN_AGY_VERSION) >= 0;
}

export interface ReleaseFile {
  name: string;
  bytes: number;
}

export interface ReleaseAsset {
  key: string;
  version: string;
  url: string;
  sha256: string;
  archiveBytes: number;
  executable: ReleaseFile;
}

const BASE = "https://storage.googleapis.com/antigravity-public/antigravity-cli";

function asset(key: string, file: string, sha256: string, archiveBytes: number, bytes = archiveBytes): ReleaseAsset {
  return {
    key,
    version: ANTIGRAVITY_RELEASE_VERSION,
    url: `${BASE}/${ANTIGRAVITY_RELEASE_VERSION}-4984632496750592/${file}`,
    sha256,
    archiveBytes,
    executable: { name: key.startsWith("win32") ? "agy.exe" : "antigravity", bytes },
  };
}

export const RELEASE_ASSETS: readonly ReleaseAsset[] = [
  asset("darwin-arm64", "darwin-arm/cli_mac_arm64.tar.gz", "66fd36a9d337ab7328d1c5fc617724c2bc1e4cd42918c4cb59dcaa8e4c26e664", 97_139_070, 275_538_896),
  asset("darwin-x64", "darwin-x64/cli_mac_x64.tar.gz", "3a7daf4897fca675e52cba96a81a94feb8f62d78812b22c27d80621f3acecf5d", 103_991_761, 288_820_160),
  asset("linux-x64", "linux-x64/cli_linux_x64.tar.gz", "617ab53be8c77ad6c496ca9d3d108f569612b82785d639c69c45b0075b263555", 117_410_993, 338_625_512),
  asset("linux-arm64", "linux-arm/cli_linux_arm64.tar.gz", "b9669b72775e0fe604ae71389b2b4fd34bf4a0dc8ed4edae7806349a677a6a20", 107_400_959, 318_395_368),
  asset("win32-x64", "windows-x64/cli_windows_x64.exe", "1e6bc614f11310a6c6e9c6d643d3309f071d7d9f099e7e24c9007f0fea59e88c", 297_797_400),
  asset("win32-arm64", "windows-arm/cli_windows_arm64.exe", "be5ea15ffb58c82f7f59ee028b0d59bde28e9ef18287671c6325810d4573fb59", 279_774_016),
];

export function releaseAssetFor(platform: string, arch: string): ReleaseAsset | undefined {
  return RELEASE_ASSETS.find((entry) => entry.key === `${platform}-${arch}`);
}
