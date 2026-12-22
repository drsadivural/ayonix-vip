import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";

// The Windows setup program (packaging/windows/setup.nsi) holds the whole
// package, and NSIS holds at most 2 GB: the saved images' layers are
// recompressed with zstd (packaging/repack-images.py). These check that the
// images stay the same images, and that the setup program, the PowerShell
// installer and the package agree with one another.

const has = (cmd: string) => spawnSync("sh", ["-c", `command -v ${cmd}`]).status === 0;
const HAS_ZSTD = has("zstd") && has("python3");
const HAS_NSIS = has("makensis");

const sha = (b: Buffer) => "sha256:" + createHash("sha256").update(b).digest("hex");
const dirs: string[] = [];
const tmp = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

type Desc = { mediaType: string; digest: string; size: number; platform?: object; annotations?: Record<string, string> };

/** A docker save layout as the containerd image store writes it, made up. */
function makeLayout(root: string, opts: { badDiffId?: boolean } = {}) {
  mkdirSync(join(root, "blobs", "sha256"), { recursive: true });
  const put = (data: Buffer) => {
    const digest = sha(data);
    writeFileSync(join(root, "blobs", "sha256", digest.slice(7)), data);
    return { digest, size: data.length };
  };
  const putJson = (value: unknown) => put(Buffer.from(JSON.stringify(value)));
  const contents: Record<string, Buffer> = {};

  // An OCI image (ours), in a multi-platform index with an attestation and a
  // platform whose blobs docker save left out.
  const layersA = [randomBytes(300_000), Buffer.from("x".repeat(500_000)), randomBytes(1000)];
  const gzA = layersA.map((raw, i) =>
    // The second one as two gzip members, as pigz can write it.
    i === 1 ? Buffer.concat([gzipSync(raw.subarray(0, 200_000)), gzipSync(raw.subarray(200_000))]) : gzipSync(raw),
  );
  const configA = putJson({
    architecture: "amd64",
    os: "linux",
    rootfs: { type: "layers", diff_ids: layersA.map((raw, i) => (opts.badDiffId && i === 2 ? sha(Buffer.from("other")) : sha(raw))) },
  });
  const layerDescsA = gzA.map((gz) => {
    const blob = put(gz);
    return { mediaType: "application/vnd.oci.image.layer.v1.tar+gzip", ...blob };
  });
  layersA.forEach((raw, i) => (contents[layerDescsA[i].digest] = raw));
  const manifestA = putJson({
    schemaVersion: 2,
    mediaType: "application/vnd.oci.image.manifest.v1+json",
    config: { mediaType: "application/vnd.oci.image.config.v1+json", ...configA },
    layers: layerDescsA,
  });
  const attestation = putJson({
    schemaVersion: 2,
    mediaType: "application/vnd.oci.image.manifest.v1+json",
    config: { mediaType: "application/vnd.oci.image.config.v1+json", ...putJson({}) },
    layers: [{ mediaType: "application/vnd.in-toto+json", ...put(Buffer.from('{"provenance":1}')) }],
  });
  const indexA = putJson({
    schemaVersion: 2,
    mediaType: "application/vnd.oci.image.index.v1+json",
    manifests: [
      { mediaType: "application/vnd.oci.image.manifest.v1+json", ...manifestA, platform: { architecture: "amd64", os: "linux" } },
      { mediaType: "application/vnd.oci.image.manifest.v1+json", digest: sha(Buffer.from("arm64, not saved")), size: 100, platform: { architecture: "arm64", os: "linux" } },
      {
        mediaType: "application/vnd.oci.image.manifest.v1+json",
        ...attestation,
        platform: { architecture: "unknown", os: "unknown" },
        annotations: { "vnd.docker.reference.type": "attestation-manifest", "vnd.docker.reference.digest": manifestA.digest },
      },
    ],
  });

  // A Docker schema 2 image (as registries serve many), straight in index.json.
  const layersB = [randomBytes(50_000)];
  const configB = putJson({ architecture: "amd64", os: "linux", rootfs: { type: "layers", diff_ids: layersB.map(sha) } });
  const layerDescsB = layersB.map((raw) => ({ mediaType: "application/vnd.docker.image.rootfs.diff.tar.gzip", ...put(gzipSync(raw)) }));
  layersB.forEach((raw, i) => (contents[layerDescsB[i].digest] = raw));
  const manifestB = putJson({
    schemaVersion: 2,
    mediaType: "application/vnd.docker.distribution.manifest.v2+json",
    config: { mediaType: "application/vnd.docker.container.image.v1+json", ...configB },
    layers: layerDescsB,
  });

  writeFileSync(join(root, "oci-layout"), '{"imageLayoutVersion":"1.0.0"}');
  writeFileSync(
    join(root, "index.json"),
    JSON.stringify({
      schemaVersion: 2,
      mediaType: "application/vnd.oci.image.index.v1+json",
      manifests: [
        { mediaType: "application/vnd.oci.image.index.v1+json", ...indexA, annotations: { "io.containerd.image.name": "docker.io/ayonix-frs/server:pkg-1" } },
        { mediaType: "application/vnd.docker.distribution.manifest.v2+json", ...manifestB, annotations: { "io.containerd.image.name": "ghcr.io/supabase/x:1" } },
      ],
    }),
  );
  writeFileSync(
    join(root, "manifest.json"),
    JSON.stringify([
      { Config: `blobs/sha256/${configA.digest.slice(7)}`, RepoTags: ["ayonix-frs/server:pkg-1"], Layers: layerDescsA.map((l) => `blobs/sha256/${l.digest.slice(7)}`) },
      { Config: `blobs/sha256/${configB.digest.slice(7)}`, RepoTags: ["ghcr.io/supabase/x:1"], Layers: layerDescsB.map((l) => `blobs/sha256/${l.digest.slice(7)}`) },
    ]),
  );
  return { contents, configs: [configA.digest, configB.digest], oldLayers: [...layerDescsA, ...layerDescsB].map((l) => l.digest) };
}

const repack = (dir: string) => spawnSync("python3", ["-I", resolve("packaging/repack-images.py"), dir, "--level", "3"], { encoding: "utf8" });
const blob = (root: string, digest: string) => readFileSync(join(root, "blobs", "sha256", digest.slice(7)));
const unzstd = (data: Buffer) => {
  const out = spawnSync("zstd", ["-d", "-c", "-q"], { input: data, maxBuffer: 1 << 28 });
  expect(out.status).toBe(0);
  return out.stdout as Buffer;
};

/** Every blob the layout names exists and matches its digest; returns the manifests. */
function walk(root: string) {
  const manifests: { manifest: { config: Desc; layers: Desc[]; mediaType: string }; desc: Desc }[] = [];
  const check = (desc: Desc) => {
    const data = blob(root, desc.digest);
    expect(sha(data)).toBe(desc.digest);
    expect(data.length).toBe(desc.size);
    return JSON.parse(data.toString());
  };
  const visit = (desc: Desc) => {
    const body = check(desc);
    if (desc.mediaType.includes("index")) {
      expect(body.mediaType).toBe("application/vnd.oci.image.index.v1+json");
      for (const child of body.manifests) visit(child);
    } else {
      expect(body.mediaType).toBe("application/vnd.oci.image.manifest.v1+json");
      check(body.config);
      for (const layer of body.layers) expect(sha(blob(root, layer.digest))).toBe(layer.digest);
      manifests.push({ manifest: body, desc });
    }
  };
  const top = JSON.parse(readFileSync(join(root, "index.json"), "utf8"));
  for (const desc of top.manifests) visit(desc);
  return { top, manifests };
}

describe.skipIf(!HAS_ZSTD)("repack-images.py", () => {
  it("recompresses every layer with zstd and keeps the images the same", () => {
    const root = tmp("ayonix-images-");
    const { contents, configs, oldLayers } = makeLayout(root);
    const out = repack(root);
    expect(out.stderr).toBe("");
    expect(out.status).toBe(0);

    const { top, manifests } = walk(root);
    // The same two images, by name, and the same configs: the same image IDs.
    expect(top.manifests.map((d: Desc) => d.annotations?.["io.containerd.image.name"])).toEqual([
      "docker.io/ayonix-frs/server:pkg-1",
      "ghcr.io/supabase/x:1",
    ]);
    expect(manifests.map((m) => m.manifest.config.digest)).toEqual(configs);
    // Each layer: zstd, holding exactly what its config says (its diff ID).
    const layers = manifests.flatMap((m) => m.manifest.layers);
    expect(layers).toHaveLength(4);
    for (const [m, i] of manifests.flatMap((m) => m.manifest.layers.map((_, i) => [m, i] as const))) {
      const layer = m.manifest.layers[i];
      expect(layer.mediaType).toBe("application/vnd.oci.image.layer.v1.tar+zstd");
      const config = JSON.parse(blob(root, m.manifest.config.digest).toString());
      expect(sha(unzstd(blob(root, layer.digest)))).toBe(config.rootfs.diff_ids[i]);
    }
    expect(Object.values(contents).map(sha).sort()).toEqual(layers.map((l) => sha(unzstd(blob(root, l.digest)))).sort());
    // The index keeps only the platform that is there: no attestation, no arm64.
    const index = JSON.parse(blob(root, top.manifests[0].digest).toString());
    expect(index.manifests).toHaveLength(1);
    expect(index.manifests[0].platform).toEqual({ architecture: "amd64", os: "linux" });
    // manifest.json (the classic image store's) names the same new layers.
    const legacy = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
    expect(legacy.map((e: { Config: string }) => "sha256:" + e.Config.split("/").pop())).toEqual(configs);
    expect(legacy.flatMap((e: { Layers: string[] }) => e.Layers.map((p) => "sha256:" + p.split("/").pop()))).toEqual(layers.map((l) => l.digest));
    // The gzip layers and the attestation's blobs are gone.
    const left = new Set(readdirSync(join(root, "blobs", "sha256")).map((n) => "sha256:" + n));
    for (const old of oldLayers) expect(left.has(old)).toBe(false);
    expect(left.size).toBe(2 /* configs */ + 4 /* layers */ + 2 /* manifests */ + 1 /* index */);
  });

  it("can run again on its own output", () => {
    const root = tmp("ayonix-images-");
    makeLayout(root);
    expect(repack(root).status).toBe(0);
    const first = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
    const again = repack(root);
    expect(again.stderr).toBe("");
    expect(again.status).toBe(0);
    walk(root);
    expect(JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"))[0].Config).toBe(first[0].Config);
  });

  it("stops, changing nothing it names, when a layer is not what its image's config says", () => {
    const root = tmp("ayonix-images-");
    makeLayout(root, { badDiffId: true });
    const before = readFileSync(join(root, "index.json"), "utf8");
    const out = repack(root);
    expect(out.status).toBe(1);
    expect(out.stderr).toMatch(/error: .*its config says/);
    expect(readFileSync(join(root, "index.json"), "utf8")).toBe(before);
  });
});

describe("the setup program and the PowerShell installer", () => {
  const NSI = readFileSync("packaging/windows/setup.nsi", "utf8");
  const INSTALL = readFileSync("packaging/windows/Install-AyonixFRS.ps1", "utf8");
  const UNINSTALL = readFileSync("packaging/windows/Uninstall-AyonixFRS.ps1", "utf8");
  const BUILD = readFileSync("packaging/build-package.sh", "utf8");
  const params = (ps: string) => {
    const block = ps.slice(ps.indexOf("param("), ps.indexOf("\n)\n", ps.indexOf("param(")));
    return new Set([...block.matchAll(/\[(?:string|int|switch)\]\$(\w+)/g)].map((m) => m[1]));
  };
  // The options setup.nsi passes to a script: on the lines that run it, and in
  // the StrCpy $1 lines that build its arguments just before.
  const flagsFor = (script: string) => {
    const lines = NSI.split("\n");
    const flags = new Set<string>();
    lines.forEach((line, i) => {
      if (!line.includes(`${script}"`) || !line.includes("ExecWait")) return;
      for (let j = i; j >= 0 && j > i - 25; j--) {
        if (/StrCpy \$1 /.test(lines[j]) || j === i) for (const m of lines[j].matchAll(/[\s'"]-([A-Z]\w+)/g)) flags.add(m[1]);
      }
    });
    return flags;
  };

  it("passes the installer and the uninstaller only options they have", () => {
    const install = flagsFor("Install-AyonixFRS.ps1");
    expect([...install].sort()).toEqual(["Address", "AdminEmail", "ExecutionPolicy", "File", "Folder", "HttpsPort", "Location", "Log", "NoProfile", "ResultFile", "Yes"]);
    for (const f of install) if (!["ExecutionPolicy", "File", "NoProfile"].includes(f)) expect(params(INSTALL).has(f), f).toBe(true);
    const uninstall = flagsFor("Uninstall-AyonixFRS.ps1");
    expect([...uninstall].sort()).toEqual(["Backup", "ExecutionPolicy", "File", "Folder", "Log", "NoProfile", "Yes"]);
    for (const f of uninstall) if (!["ExecutionPolicy", "File", "NoProfile"].includes(f)) expect(params(UNINSTALL).has(f), f).toBe(true);
    expect(NSI).toMatch(/Install-AyonixFRS\.ps1" -Probe "/);
    expect(params(INSTALL).has("Probe")).toBe(true);
  });

  it("reads the outcome the installer writes", () => {
    for (const key of ["status", "error", "url", "email"]) expect(NSI).toMatch(new RegExp(`result\\.ini" result ${key}\\b`));
    for (const key of ["wsl", "existing", "version", "address", "https_port"]) expect(NSI).toMatch(new RegExp(`probe\\.ini" probe ${key}\\b`));
    for (const key of ["status = 'ok'", "url =", "email =", "status = 'failed'", "error =", "status = 'restart'"]) expect(INSTALL).toContain(key);
    for (const key of ["wsl =", "existing =", "version =", "address =", "https_port ="]) expect(INSTALL).toContain(key);
    // WSL just installed: 3010 (restart, then run it again), which setup turns into its reboot page.
    expect(INSTALL).toMatch(/status = 'restart' \}\)\s+Stop-Log\s+exit 3010/);
    expect(NSI).toMatch(/\$\{If\} \$0 == 3010[\s\S]{0,120}SetRebootFlag true/);
  });

  it("gets every script it runs into the package", () => {
    const runs = new Set([...NSI.matchAll(/package\\windows\\([\w-]+\.ps1)/g)].map((m) => m[1]));
    const embeds = new Set([...NSI.matchAll(/\$\{PKG\}\\windows\\([\w-]+\.ps1)/g)].map((m) => m[1]));
    expect([...runs].sort()).toEqual(["Install-AyonixFRS.ps1", "Show-SignIn.ps1", "Uninstall-AyonixFRS.ps1"]);
    expect([...embeds].sort()).toEqual(["Install-AyonixFRS.ps1", "lock-folder.ps1"]);
    for (const f of [...runs, ...embeds]) {
      expect(existsSync(join("packaging/windows", f)), f).toBe(true);
      expect(BUILD.includes(f) || BUILD.includes(`cp "$HERE/windows/Install-AyonixFRS.ps1"`), f).toBe(true);
    }
    // The scripts the uninstaller runs from next to it.
    for (const f of ["keep-running.ps1", "open-port.ps1"]) expect(UNINSTALL).toContain(`'${f}'`);
    expect(BUILD).toMatch(/for f in keep-running\.ps1 machine-id\.ps1 open-port\.ps1 watch-port\.ps1/);
  });

  it("takes the images as the build now saves them, or as older packages did", () => {
    const linux = readFileSync("packaging/linux/install.sh", "utf8");
    expect(BUILD).toContain('tar -C "$WORK/images" -cf "$PKG/images.tar" .');
    expect(linux).toContain("for f in images.tar images.tar.gz; do");
    expect(INSTALL).toContain("'images.tar'");
    expect(INSTALL).toContain("'images.tar.gz'");
    // Stored as it is in the exe (it is compressed already), and dropped once loaded.
    expect(NSI).toMatch(/SetCompress off\s+File "\$\{PKG\}\\images\.tar"\s+SetCompress auto/);
    expect(NSI).toContain('Delete "$INSTDIR\\package\\images.tar"');
  });

  it("locks its folder before it puts anything in it", () => {
    const lock = NSI.indexOf("lock-folder.ps1\" -Path");
    const firstFile = NSI.indexOf('File "${PKG}\\images.tar"');
    expect(lock).toBeGreaterThan(0);
    expect(lock).toBeLessThan(firstFile);
    expect(readFileSync("packaging/windows/lock-folder.ps1", "utf8")).toContain("/inheritance:r");
  });
});

describe.skipIf(!HAS_NSIS)("makensis", () => {
  it("builds the setup program from a package", () => {
    const pkg = tmp("ayonix-pkg-");
    mkdirSync(join(pkg, "windows"));
    mkdirSync(join(pkg, "docs"));
    writeFileSync(join(pkg, "images.tar"), randomBytes(1000));
    for (const f of ["server.tar.gz", "VERSION", "SHA256SUMS", "README.txt"]) writeFileSync(join(pkg, f), "x\n");
    writeFileSync(join(pkg, "docs", "User-Manual.pdf"), "pdf");
    copyFileSync("packaging/linux/install.sh", join(pkg, "install.sh"));
    for (const f of readdirSync("packaging/windows").filter((f) => f.endsWith(".ps1"))) copyFileSync(join("packaging/windows", f), join(pkg, "windows", f));
    for (const f of ["keep-running.ps1", "machine-id.ps1", "open-port.ps1", "watch-port.ps1"]) copyFileSync(join("deploy/windows", f), join(pkg, "windows", f));
    const exe = join(tmp("ayonix-exe-"), "AyonixFRS-Setup-1.2.3.exe");
    const out = spawnSync(
      "makensis",
      ["-V2", "-DVERSION=1.2.3", "-DVIVERSION=1.2.3.0", `-DPKG=${pkg}`, `-DOUTFILE=${exe}`, `-DICON=${resolve("public/favicon.ico")}`, "packaging/windows/setup.nsi"],
      { encoding: "utf8" },
    );
    expect(out.stdout + out.stderr).not.toMatch(/warning|error/i);
    expect(out.status).toBe(0);
    // A 64-bit Windows program (PE32+, AMD64).
    const head = readFileSync(exe);
    const pe = head.readUInt32LE(0x3c);
    expect(head.subarray(pe, pe + 4).toString("latin1")).toBe("PE\0\0");
    expect(head.readUInt16LE(pe + 4)).toBe(0x8664);
  });
});
