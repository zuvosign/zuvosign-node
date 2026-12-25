#!/usr/bin/env node
/**
 * Writes the Homebrew formula, the winget manifests and the Chocolatey package source of the `zuvosign` command for one
 * release, from the release's checksums. The release workflow (binaries.yml) runs it after the binaries are built, so
 * every checksum comes from the files people will download.
 *
 *   node scripts/packages.mjs --version 0.2.0 --sums SHA256SUMS --date 2026-12-23 --out packages
 *
 * --repo owner/name (default zuvosign/zuvosign-node) is where the release files are downloaded from.
 * Writes  packages/Formula/zuvosign.rb
 *         packages/winget/manifests/z/ZuvoSign/CLI/<version>/ZuvoSign.CLI{,.installer,.locale.en-US}.yaml
 *         packages/chocolatey/zuvosign/zuvosign.nuspec and tools/chocolateyInstall.ps1 (23 Dec 2026)
 * The same input always gives the same bytes.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const WINGET_SCHEMA = "1.28.0";
export const PACKAGE_ID = "ZuvoSign.CLI";
const DESC_SHORT = "Send documents for signature from the command line";

/** Reads "sha256  file" lines (sha256sum's format). */
export function readSums(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})\s+\*?(\S+)$/i.exec(line.trim());
    if (m) out[m[2]] = m[1].toLowerCase();
  }
  return out;
}

function need(sums, file) {
  const s = sums[file];
  if (!s) throw new Error(`No checksum for ${file} in the sums file.`);
  return s;
}

export function formula({ version, sums, repo = "zuvosign/zuvosign-node" }) {
  const url = (t) => `https://github.com/${repo}/releases/download/v${version}/zuvosign-${version}-${t}.tar.gz`;
  const pair = (t) => `      url "${url(t)}"\n      sha256 "${need(sums, `zuvosign-${version}-${t}.tar.gz`)}"`;
  return `class Zuvosign < Formula
  desc "Send documents for signature from the command-line"
  homepage "https://zuvosign.com"
  license "MIT"

  livecheck do
    url :stable
    strategy :github_latest
  end

  on_macos do
    on_arm do
${pair("darwin-arm64")}
    end
    on_intel do
${pair("darwin-x64")}
    end
  end

  on_linux do
    on_arm do
${pair("linux-arm64")}
    end
    on_intel do
${pair("linux-x64")}
    end
  end

  def install
    bin.install "zuvosign"
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/zuvosign --version")
    assert_match "ZUVOSIGN_API_KEY", shell_output("#{bin}/zuvosign whoami 2>&1", 2)
  end
end
`;
}

const q = (s) => JSON.stringify(s);
const head = (kind) => `# Created by scripts/packages.mjs of the zuvosign SDK. Do not edit by hand.\n# yaml-language-server: $schema=https://aka.ms/winget-manifest.${kind}.${WINGET_SCHEMA}.schema.json\n\n`;

export function winget({ version, sums, date, repo = "zuvosign/zuvosign-node" }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? "")) throw new Error("--date must be the release date as YYYY-MM-DD.");
  const exe = `zuvosign-${version}-win-x64.exe`;
  const dir = `manifests/z/ZuvoSign/CLI/${version}`;
  return {
    [`${dir}/${PACKAGE_ID}.yaml`]: `${head("version")}PackageIdentifier: ${PACKAGE_ID}\nPackageVersion: ${version}\nDefaultLocale: en-US\nManifestType: version\nManifestVersion: ${WINGET_SCHEMA}\n`,
    [`${dir}/${PACKAGE_ID}.installer.yaml`]: `${head("installer")}PackageIdentifier: ${PACKAGE_ID}
PackageVersion: ${version}
InstallerType: portable
Commands:
- zuvosign
ReleaseDate: ${date}
Installers:
- Architecture: x64
  InstallerUrl: https://github.com/${repo}/releases/download/v${version}/${exe}
  InstallerSha256: ${need(sums, exe).toUpperCase()}
ManifestType: installer
ManifestVersion: ${WINGET_SCHEMA}
`,
    [`${dir}/${PACKAGE_ID}.locale.en-US.yaml`]: `${head("defaultLocale")}PackageIdentifier: ${PACKAGE_ID}
PackageVersion: ${version}
PackageLocale: en-US
Publisher: ZuvoSign
PublisherUrl: https://zuvosign.com
PublisherSupportUrl: https://zuvosign.com/contact
PrivacyUrl: https://zuvosign.com/legal/privacy
Author: ZuvoSign
PackageName: ZuvoSign CLI
PackageUrl: https://zuvosign.com/developers/docs
License: MIT
LicenseUrl: https://github.com/${repo}/blob/v${version}/LICENSE
Copyright: Copyright (c) 2026 ZuvoSign
ShortDescription: ${q(DESC_SHORT + ".")}
Description: ${q("The zuvosign command sends PDF files for signature, shows where a request stands, lists your requests, downloads signed files and verifies signed PDFs, through the ZuvoSign API. It reads your API key from the ZUVOSIGN_API_KEY environment variable, never from a flag.")}
Moniker: zuvosign
Tags:
- cli
- e-signature
- electronic-signature
- esignature
- pdf
- signature
ReleaseNotesUrl: https://github.com/${repo}/releases/tag/v${version}
Documentations:
- DocumentLabel: Command line guide
  DocumentUrl: https://zuvosign.com/developers/docs
ManifestType: defaultLocale
ManifestVersion: ${WINGET_SCHEMA}
`,
  };
}

const xml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * The Chocolatey community package (23 Dec 2026): the same win-x64 program winget installs, downloaded from the
 * release and checked against its SHA-256 by the install script (Chocolatey's moderation rule CPMR0073). The program is
 * not put inside the package, so the package needs no VERIFICATION.txt. Chocolatey makes the `zuvosign` command
 * (a shim) for the program in the package folder, and removes both on uninstall.
 */
export function chocolatey({ version, sums, repo = "zuvosign/zuvosign-node" }) {
  const exe = `zuvosign-${version}-win-x64.exe`;
  const url = `https://github.com/${repo}/releases/download/v${version}/${exe}`;
  const sha = need(sums, exe);
  const nuspec = `<?xml version="1.0" encoding="utf-8"?>
<!-- Created by scripts/packages.mjs of the zuvosign SDK. Do not edit by hand. -->
<package xmlns="http://schemas.microsoft.com/packaging/2015/06/nuspec.xsd">
  <metadata>
    <id>zuvosign</id>
    <version>${xml(version)}</version>
    <title>ZuvoSign CLI</title>
    <authors>ZuvoSign</authors>
    <owners>zuvosign</owners>
    <projectUrl>https://zuvosign.com/developers</projectUrl>
    <iconUrl>https://zuvosign.com/brand/zuvosign-icon-512.png</iconUrl>
    <licenseUrl>https://github.com/${xml(repo)}/blob/v${xml(version)}/LICENSE</licenseUrl>
    <requireLicenseAcceptance>false</requireLicenseAcceptance>
    <projectSourceUrl>https://github.com/${xml(repo)}</projectSourceUrl>
    <packageSourceUrl>https://github.com/${xml(repo)}/blob/v${xml(version)}/scripts/packages.mjs</packageSourceUrl>
    <docsUrl>https://zuvosign.com/developers/docs</docsUrl>
    <bugTrackerUrl>https://github.com/${xml(repo)}/issues</bugTrackerUrl>
    <tags>zuvosign cli e-signature esignature electronic-signature pdf signature</tags>
    <summary>${xml(DESC_SHORT)}.</summary>
    <description>${xml(`The zuvosign command sends PDF files for signature, shows where a request stands, lists your requests, downloads signed files and verifies signed PDFs, through the ZuvoSign API.

It reads your API key from the ZUVOSIGN_API_KEY environment variable, never from a flag. ZuvoSign is an online service: you need a ZuvoSign account and an API key (a test key is free with any account and never emails anyone). The program itself is free and MIT licensed.

Run \`zuvosign --help\` after installing.`)}</description>
    <releaseNotes>https://github.com/${xml(repo)}/releases/tag/v${xml(version)}</releaseNotes>
    <copyright>Copyright (c) 2026 ZuvoSign</copyright>
  </metadata>
  <files>
    <file src="tools\\**" target="tools" />
  </files>
</package>
`;
  const install = `# Created by scripts/packages.mjs of the zuvosign SDK. Do not edit by hand.
$ErrorActionPreference = 'Stop'
$toolsDir = Split-Path -Parent $MyInvocation.MyCommand.Definition

$packageArgs = @{
  PackageName    = $env:ChocolateyPackageName
  FileFullPath   = Join-Path $toolsDir 'zuvosign.exe'
  Url64bit       = '${url}'
  Checksum64     = '${sha}'
  ChecksumType64 = 'sha256'
}

Get-ChocolateyWebFile @packageArgs
`;
  return { "zuvosign/zuvosign.nuspec": nuspec, "zuvosign/tools/chocolateyInstall.ps1": install };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2);
  const get = (k) => {
    const i = a.indexOf(`--${k}`);
    return i >= 0 ? a[i + 1] : undefined;
  };
  const version = get("version");
  if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) throw new Error("--version must look like 1.2.3.");
  const sums = readSums(fs.readFileSync(get("sums") ?? "SHA256SUMS", "utf8"));
  const out = path.resolve(get("out") ?? "packages");
  const repo = get("repo") ?? "zuvosign/zuvosign-node";
  const files = {
    "Formula/zuvosign.rb": formula({ version, sums, repo }),
    ...Object.fromEntries(Object.entries(winget({ version, sums, date: get("date"), repo })).map(([k, v]) => [`winget/${k}`, v])),
    ...Object.fromEntries(Object.entries(chocolatey({ version, sums, repo })).map(([k, v]) => [`chocolatey/${k}`, v])),
  };
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(out, rel)), { recursive: true });
    fs.writeFileSync(path.join(out, rel), text);
    console.log(`wrote ${rel}`);
  }
}
